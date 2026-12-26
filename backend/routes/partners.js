'use strict';
// Partner accounts (Glovo and the like): sales are collected from the partner
// later, at agreed prices. Partners and prices are shared by all branches.
const PDFDocument = require('pdfkit');
const err = require('./_err');
const { ymd } = require('../core/localdate');

const MANAGERS = ['owner', 'manager'];
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));

module.exports = function registerPartnerRoutes(app, { query, auth, audit }) {
  const managersOnly = (req, res) => MANAGERS.includes(req.user.role)
    || (err(res, 403, 'PERMISSION_DENIED', 'Only the owner or a manager can do this.'), false);
  const partnerOf = async (id, orgId) => (await query(
    `SELECT * FROM pos_partners WHERE id=$1 AND org_id=$2`, [parseInt(id) || 0, orgId])).rows[0];

  // Everything the sales screen needs: partners and the agreed price lists.
  app.get('/api/pos/pricing', auth, async (req, res) => {
    const { orgId } = req.user;
    try {
      const partners = (await query(
        `SELECT id, name, price_level_id, commission_pct, active FROM pos_partners WHERE org_id=$1 ORDER BY name`, [orgId])).rows;
      const rows = (await query(
        `SELECT dp.price_level_id, dp.drug_id, dp.price FROM drug_prices dp
           JOIN price_levels l ON l.id = dp.price_level_id WHERE l.org_id=$1`, [orgId])).rows;
      const level_prices = {};
      for (const r of rows) (level_prices[r.price_level_id] ||= {})[r.drug_id] = Number(r.price);
      res.json({ partners, level_prices });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.post('/api/partners', auth, async (req, res) => {
    if (!managersOnly(req, res)) return;
    const { orgId } = req.user;
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const pct = Number(req.body?.commission_pct || 0);
    if (!name) return err(res, 400, 'VALIDATION_REQUIRED', 'Partner name is required', 'name');
    if (!(pct >= 0 && pct <= 100)) return err(res, 400, 'VALIDATION_INVALID', 'Commission must be 0 to 100', 'commission_pct');
    try {
      const same = await query(`SELECT id FROM pos_partners WHERE org_id=$1 AND LOWER(name)=LOWER($2)`, [orgId, name]);
      if (same.rows.length) return err(res, 409, 'CONFLICT', 'That partner already exists');
      // Each partner gets a price level of its own for the agreed prices.
      // A level with this name may already exist; keep its prices.
      const level = (await query(
        `SELECT id FROM price_levels WHERE org_id=$1 AND LOWER(name)=LOWER($2) LIMIT 1`, [orgId, name])).rows[0] || (await query(
        `INSERT INTO price_levels (org_id, name, description, discount_pct, is_default)
         VALUES ($1,$2,'Agreed partner prices',0,false) RETURNING id`, [orgId, name])).rows[0];
      const p = (await query(
        `INSERT INTO pos_partners (org_id, name, price_level_id, commission_pct) VALUES ($1,$2,$3,$4) RETURNING *`,
        [orgId, name, level.id, pct])).rows[0];
      res.json({ partner: p });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.put('/api/partners/:id', auth, async (req, res) => {
    if (!managersOnly(req, res)) return;
    const pct = req.body?.commission_pct === undefined ? null : Number(req.body.commission_pct);
    if (pct !== null && !(pct >= 0 && pct <= 100)) return err(res, 400, 'VALIDATION_INVALID', 'Commission must be 0 to 100', 'commission_pct');
    try {
      const p = await partnerOf(req.params.id, req.user.orgId);
      if (!p) return err(res, 404, 'NOT_FOUND', 'Partner not found');
      await query(`UPDATE pos_partners SET commission_pct=COALESCE($1,commission_pct), active=COALESCE($2,active) WHERE id=$3`,
        [pct, typeof req.body?.active === 'boolean' ? req.body.active : null, p.id]);
      res.json({ success: true });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  // Orders in a period, payments received, and what is still owed overall.
  async function statement(req, partner) {
    const from = isDate(req.query?.from) ? req.query.from : ymd().slice(0, 8) + '01';
    const to = isDate(req.query?.to) ? req.query.to : ymd();
    const orders = (await query(
      `SELECT s.receipt_number, s.pos_order_no AS order_no, s.created_at, p.name AS branch,
              s.total_amount, s.pos_delivery_fee AS delivery_fee, s.pos_commission AS commission,
              s.total_amount - s.pos_commission AS expected
         FROM sales s JOIN pharmacies p ON p.id = s.pharmacy_id
        WHERE s.pos_partner_id=$1 AND s.voided_at IS NULL AND DATE(s.created_at) BETWEEN $2 AND $3
        ORDER BY s.created_at`, [partner.id, from, to])).rows;
    const payments = (await query(
      `SELECT y.amount, y.reference, to_char(y.paid_on,'YYYY-MM-DD') AS paid_on, u.name AS recorded_by
         FROM pos_partner_payments y LEFT JOIN users u ON u.id = y.recorded_by
        WHERE y.partner_id=$1 AND y.paid_on BETWEEN $2 AND $3 ORDER BY y.paid_on, y.id`, [partner.id, from, to])).rows;
    const balance = (await query(
      `SELECT COALESCE((SELECT SUM(total_amount - pos_commission) FROM sales WHERE pos_partner_id=$1 AND voided_at IS NULL),0)
            - COALESCE((SELECT SUM(amount) FROM pos_partner_payments WHERE partner_id=$1),0) AS owed`, [partner.id])).rows[0];
    const sum = (rows, key) => rows.reduce((t, r) => t + Number(r[key]), 0);
    return {
      partner: partner.name, from, to, orders, payments,
      totals: { sales: sum(orders, 'total_amount'), commission: sum(orders, 'commission'),
                expected: sum(orders, 'expected'), received: sum(payments, 'amount') },
      owed_now: Number(balance.owed),
    };
  }

  app.get('/api/partners/:id/statement', auth, async (req, res) => {
    if (!managersOnly(req, res)) return;
    try {
      const p = await partnerOf(req.params.id, req.user.orgId);
      if (!p) return err(res, 404, 'NOT_FOUND', 'Partner not found');
      res.json(await statement(req, p));
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.get('/api/partners/:id/statement.pdf', auth, async (req, res) => {
    if (!managersOnly(req, res)) return;
    try {
      const p = await partnerOf(req.params.id, req.user.orgId);
      if (!p) return err(res, 404, 'NOT_FOUND', 'Partner not found');
      const d = await statement(req, p);
      const ugx = v => 'UGX ' + Math.round(Number(v)).toLocaleString('en-US');
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="partner-statement-${p.id}-${d.to}.pdf"`);
      doc.pipe(res);
      doc.font('Helvetica-Bold').fontSize(15).text(`${d.partner} statement`);
      doc.font('Helvetica').fontSize(10).text(`${d.from} to ${d.to}`).moveDown();
      for (const o of d.orders) {
        doc.font('Helvetica-Bold').fontSize(9).text(`Order ${o.order_no}  |  ${o.receipt_number}  |  ${o.branch}`);
        doc.font('Helvetica').text(`${ymd(new Date(o.created_at).getTime())}   Sale ${ugx(o.total_amount)}   Commission ${ugx(o.commission)}   Expected ${ugx(o.expected)}`).moveDown(0.4);
      }
      if (!d.orders.length) doc.text('No orders in this period.');
      doc.moveDown().font('Helvetica-Bold').text('Payments received');
      doc.font('Helvetica');
      for (const y of d.payments) doc.text(`${y.paid_on}   ${ugx(y.amount)}   ${y.reference || ''}`);
      if (!d.payments.length) doc.text('None in this period.');
      doc.moveDown().font('Helvetica-Bold').fontSize(11);
      doc.text(`Sales: ${ugx(d.totals.sales)}`).text(`Commission: ${ugx(d.totals.commission)}`)
        .text(`Expected for period: ${ugx(d.totals.expected)}`).text(`Received in period: ${ugx(d.totals.received)}`)
        .text(`Total owed to date: ${ugx(d.owed_now)}`);
      doc.end();
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.post('/api/partners/:id/payments', auth, async (req, res) => {
    if (!managersOnly(req, res)) return;
    const amount = Number(req.body?.amount);
    const paidOn = isDate(req.body?.paid_on) ? req.body.paid_on : ymd();
    if (!(amount > 0 && amount <= 1e11)) return err(res, 400, 'VALIDATION_INVALID', 'Enter the amount received', 'amount');
    try {
      const p = await partnerOf(req.params.id, req.user.orgId);
      if (!p) return err(res, 404, 'NOT_FOUND', 'Partner not found');
      await query(`INSERT INTO pos_partner_payments (partner_id, amount, reference, paid_on, recorded_by) VALUES ($1,$2,$3,$4,$5)`,
        [p.id, amount, String(req.body?.reference || '').trim().slice(0, 100), paidOn, req.user.userId]);
      try { await audit(query, { req, action: 'partner.payment', entity: 'partner', entityId: p.id, payload: { amount, paidOn } }); }
      catch (e) { console.warn('partner audit:', e.message); }
      res.json({ success: true });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });
};
