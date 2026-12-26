'use strict';
// Staff performance: what each person sold, what it cost and the profit.
const err = require('./_err');
const { ymd } = require('../core/localdate');

const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(v));

module.exports = function registerStaffReportRoutes(app, { query, auth }) {
  app.get('/api/reports/staff-performance', auth, async (req, res) => {
    const { orgId, pharmacyId, role } = req.user;
    if (!['owner', 'manager'].includes(role))
      return err(res, 403, 'PERMISSION_DENIED', 'Only the owner or a manager can see this.');
    const to = isDate(req.query?.to) ? req.query.to : ymd();
    const from = isDate(req.query?.from) ? req.query.from : ymd(Date.now() - 30 * 86400000);
    try {
      // The owner sees every branch; a manager sees their own.
      const branches = role === 'owner'
        ? (await query(`SELECT id, name FROM pharmacies WHERE organisation_id=$1 ORDER BY id`, [orgId])).rows
        : (await query(`SELECT id, name FROM pharmacies WHERE id=$1`, [pharmacyId])).rows;
      const chosen = branches.filter(b => !req.query?.branch || String(b.id) === String(req.query.branch)).map(b => b.id);

      // Dispatch sales belong to the dispenser, not the cashier who was paid.
      let dispatch = true;
      try { await query(`SELECT sale_id, dispensor_id FROM pending_sales LIMIT 0`); }
      catch (e) { dispatch = false; }
      const seller = dispatch
        ? `COALESCE((SELECT p.dispensor_id FROM pending_sales p WHERE p.sale_id = s.id LIMIT 1), s.user_id)`
        : `s.user_id`;
      // Cost of a sale line: the batches it came from, else the product's cost price.
      const lineCost = `COALESCE((SELECT SUM(a.quantity * COALESCE(NULLIF(a.unit_cost,0), d.cost_price, 0)) FROM sale_item_batch_allocations a WHERE a.sale_item_id = i.id),0)
        + GREATEST(i.quantity - COALESCE((SELECT SUM(a.quantity) FROM sale_item_batch_allocations a WHERE a.sale_item_id = i.id),0),0) * COALESCE(d.cost_price,0)`;

      const sold = (await query(
        `WITH x AS (
           SELECT s.id, ${seller} AS seller, s.total_amount - COALESCE(s.pos_delivery_fee,0) AS selling
             FROM sales s
            WHERE s.pharmacy_id = ANY($1::int[]) AND s.voided_at IS NULL AND DATE(s.created_at) BETWEEN $2 AND $3),
         c AS (
           SELECT i.sale_id, COUNT(*) AS lines, SUM(${lineCost}) AS cost
             FROM sale_items i JOIN x ON x.id = i.sale_id LEFT JOIN drugs d ON d.id = i.drug_id
            GROUP BY i.sale_id)
         SELECT x.seller, COUNT(*) AS customers, SUM(x.selling) AS selling,
                COALESCE(SUM(c.cost),0) AS purchase, COALESCE(SUM(c.lines),0) AS lines
           FROM x LEFT JOIN c ON c.sale_id = x.id GROUP BY x.seller`, [chosen, from, to])).rows;

      // Money given back, counted against whoever made the sale.
      const back = (await query(
        `SELECT ${seller} AS seller, SUM(r.refund_amount) AS refunded,
                SUM(COALESCE((SELECT SUM(ri.quantity * (${lineCost}) / NULLIF(i.quantity,0))
                      FROM pos_return_items ri JOIN sale_items i ON i.id = ri.sale_item_id
                      LEFT JOIN drugs d ON d.id = i.drug_id
                     WHERE ri.return_id = r.id AND ri.restocked),0)) AS cost_back
           FROM pos_returns r JOIN sales s ON s.id = r.sale_id
          WHERE r.pharmacy_id = ANY($1::int[]) AND DATE(r.created_at) BETWEEN $2 AND $3
          GROUP BY 1`, [chosen, from, to])).rows;

      const ids = [...new Set([...sold, ...back].map(r => r.seller).filter(Boolean))];
      const names = ids.length
        ? (await query(`SELECT id, name FROM users WHERE id = ANY($1::int[])`, [ids])).rows : [];
      const figures = (selling, purchase, customers, lines) => ({
        selling, purchase, profit: selling - purchase, customers,
        markup: purchase > 0 ? (selling - purchase) / purchase * 100 : null,
        margin: selling > 0 ? (selling - purchase) / selling * 100 : null,
        basket_items: customers ? lines / customers : 0,
        basket_value: customers ? selling / customers : 0,
      });
      const raw = [...new Set([...sold, ...back].map(r => r.seller))].map(id => {
        const s = sold.find(r => r.seller === id), b = back.find(r => r.seller === id);
        return { employee: names.find(u => u.id === id)?.name || 'Not recorded',
          selling: Number(s?.selling || 0) - Number(b?.refunded || 0),
          purchase: Number(s?.purchase || 0) - Number(b?.cost_back || 0),
          customers: Number(s?.customers || 0), lines: Number(s?.lines || 0) };
      });
      const sum = key => raw.reduce((t, r) => t + r[key], 0);
      res.json({
        from, to, branches,
        rows: raw.map(r => ({ employee: r.employee, ...figures(r.selling, r.purchase, r.customers, r.lines) }))
          .sort((a, b) => b.selling - a.selling),
        totals: figures(sum('selling'), sum('purchase'), sum('customers'), sum('lines')),
      });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });
};
