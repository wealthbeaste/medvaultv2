'use strict';
// Purchase records: what was bought, from whom, for how much, and what is still
// owed. Uses the existing grn / grn_items tables so earlier receipts show too.
// A purchase is never edited or deleted here; payments are added beside it.
const err = require('./_err');
const { ymd } = require('../core/localdate');

const ROLES = 'inventory:write';
const METHODS = ['cash', 'mtn_momo', 'airtel_money', 'bank', 'cheque', 'card'];
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_FILE = 1_500_000; // characters of base64, about 1 MB

const money = v => Math.round(Number(v) * 100) / 100;
const text = (v, max) => String(v ?? '').trim().slice(0, max) || null;
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const bad = (message, field) => Object.assign(new Error(message), { status: 400, field });

function readItems(items) {
  if (!Array.isArray(items) || !items.length) throw bad('Add at least one product', 'items');
  if (items.length > 300) throw bad('At most 300 products in one purchase', 'items');
  return items.map((it, i) => {
    const name = text(it.name, 255);
    const quantity = Number(it.quantity), unitCost = Number(it.unit_cost), unitPrice = Number(it.unit_price || 0);
    const line = `Line ${i + 1}${name ? ` (${name})` : ''}`;
    if (!name) throw bad(`${line}: choose a product`, 'name');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1e7) throw bad(`${line}: quantity must be a whole number`, 'quantity');
    if (it.unit_cost === '' || it.unit_cost == null || !(unitCost >= 0 && unitCost < 1e9)) throw bad(`${line}: enter the buying price`, 'unit_cost');
    if (!(unitPrice >= 0 && unitPrice < 1e9)) throw bad(`${line}: check the selling price`, 'unit_price');
    if (it.expiry_date && !isDate(it.expiry_date)) throw bad(`${line}: check the expiry date`, 'expiry_date');
    if (money(quantity * unitCost) >= 1e10) throw bad(`${line}: the total is too large`, 'unit_cost');
    return { drugId: Number.isInteger(it.drug_id) ? it.drug_id : null, name, quantity, unitCost: money(unitCost), unitPrice: money(unitPrice),
      batch: text(it.batch_number, 100), expiry: it.expiry_date || null };
  });
}

function readFile(file) {
  if (!file) return null;
  if (!FILE_TYPES.includes(file.mime) || typeof file.data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(file.data)) throw bad('Attach a photo or a PDF', 'attachment');
  if (file.data.length > MAX_FILE) throw bad('That file is too large (1 MB at most)', 'attachment');
  return { name: text(file.name, 120) || 'document', mime: file.mime, data: file.data };
}

module.exports = function registerPurchaseRoutes(app, { query, pool, getNextGrnNumber, auth, can, audit }) {
  const fail = (res, e) => e.status ? err(res, e.status, 'VALIDATION_INVALID', e.message, e.field) : (console.error('Purchase:', e.message), err(res, 500, 'SERVER_ERROR', 'Could not save the purchase.'));

  const SELECT = `SELECT g.id, g.grn_number AS number, g.invoice_ref, g.total_cost AS total, g.pos_amount_paid AS paid, g.notes,
      to_char(COALESCE(g.pos_purchase_date, g.received_at::date), 'YYYY-MM-DD') AS date, g.supplier_id,
      COALESCE(s.name, g.pos_supplier_name, 'No supplier named') AS supplier, u.name AS recorded_by,
      CASE WHEN g.pos_amount_paid IS NULL THEN 'not_recorded' WHEN g.pos_amount_paid >= g.total_cost THEN 'paid'
           WHEN g.pos_amount_paid > 0 THEN 'partial' ELSE 'unpaid' END AS status,
      EXISTS (SELECT 1 FROM pos_purchase_files f WHERE f.grn_id = g.id) AS has_file
    FROM grn g LEFT JOIN suppliers s ON s.id = g.supplier_id LEFT JOIN users u ON u.id = g.received_by`;

  const findByRef = (pharmacyId, ref) => query(`SELECT id, grn_number AS number, total_cost AS total FROM grn WHERE pharmacy_id=$1 AND pos_client_ref=$2`, [pharmacyId, ref]);

  app.post('/api/purchases', auth, can(ROLES), async (req, res) => {
    const { pharmacyId, orgId, userId } = req.user;
    const body = req.body || {};
    let client, ref;
    try {
      ref = text(body.client_ref, 80);
      if (!ref) throw bad('Missing purchase reference, reload the app', 'client_ref');
      const done = await findByRef(pharmacyId, ref);
      if (done.rows.length) return res.json({ duplicate: true, purchase: done.rows[0] });

      const items = readItems(body.items);
      const file = readFile(body.attachment);
      const date = body.purchase_date || ymd();
      if (!isDate(date) || date > ymd()) throw bad('The purchase date cannot be in the future', 'purchase_date');
      const total = money(items.reduce((s, i) => s + money(i.quantity * i.unitCost), 0));
      if (total >= 1e12) throw bad('The total is too large', 'items');
      const paid = money(body.amount_paid || 0);
      if (!(paid >= 0 && paid <= total)) throw bad('Amount paid must be between 0 and the total', 'amount_paid');
      const method = METHODS.includes(body.payment_method) ? body.payment_method : 'cash';

      let supplierId = null, supplierName = text(body.supplier_name, 200);
      if (body.supplier_id) {
        const s = await query(`SELECT id, name FROM suppliers WHERE id=$1 AND org_id=$2 AND (pharmacy_id=$3 OR pharmacy_id IS NULL)`, [Number(body.supplier_id) || 0, orgId, pharmacyId]);
        if (!s.rows.length) throw bad('That supplier was not found', 'supplier_id');
        supplierId = s.rows[0].id; supplierName = s.rows[0].name;
      }

      const base = await getNextGrnNumber(pharmacyId);
      const number = `${base}-${pharmacyId}`; // grn numbers are unique across all businesses

      client = await pool.connect();
      await client.query('BEGIN');
      const grn = (await client.query(
        `INSERT INTO grn (org_id, pharmacy_id, supplier_id, grn_number, received_by, invoice_ref, total_cost, notes,
                          pos_purchase_date, pos_supplier_name, pos_amount_paid, pos_client_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [orgId, pharmacyId, supplierId, number, userId, text(body.invoice_ref, 100), total, text(body.notes, 1000), date, supplierName, paid, ref])).rows[0];

      // Lock products in one order so two purchases cannot block each other.
      for (const it of [...items].sort((a, b) => a.name.localeCompare(b.name))) {
        let drug = null;
        if (it.drugId) drug = (await client.query(`SELECT id, quantity FROM drugs WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`, [it.drugId, pharmacyId])).rows[0];
        if (!drug) drug = (await client.query(`SELECT id, quantity FROM drugs WHERE pharmacy_id=$1 AND LOWER(name)=LOWER($2) ORDER BY id LIMIT 1 FOR UPDATE`, [pharmacyId, it.name])).rows[0];
        if (!drug) {
          drug = (await client.query(`INSERT INTO drugs (pharmacy_id, name, quantity, unit_price, cost_price, supplier) VALUES ($1,$2,0,$3,$4,$5) RETURNING id, quantity`,
            [pharmacyId, it.name, it.unitPrice, it.unitCost, supplierName])).rows[0];
        }
        const balance = Number(drug.quantity) + it.quantity;
        await client.query(
          `UPDATE drugs SET quantity=$1,
             cost_price=CASE WHEN $2::numeric > 0 THEN $2::numeric ELSE cost_price END,
             unit_price=CASE WHEN $3::numeric > 0 THEN $3::numeric ELSE unit_price END,
             expiry_date=CASE WHEN $4::date IS NOT NULL AND (quantity <= 0 OR expiry_date IS NULL OR expiry_date > $4::date) THEN $4::date ELSE expiry_date END,
             updated_at=NOW() WHERE id=$5`,
          [balance, it.unitCost, it.unitPrice, it.expiry, drug.id]);
        const batchNumber = it.batch || number;
        const batch = (await client.query(
          `INSERT INTO drug_batches (drug_id, pharmacy_id, batch_number, expiry_date, quantity, cost_price) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (drug_id, batch_number) DO UPDATE SET quantity = drug_batches.quantity + EXCLUDED.quantity,
             cost_price = CASE WHEN EXCLUDED.cost_price > 0 THEN EXCLUDED.cost_price ELSE drug_batches.cost_price END,
             expiry_date = COALESCE(drug_batches.expiry_date, EXCLUDED.expiry_date)
           RETURNING id`,
          [drug.id, pharmacyId, batchNumber, it.expiry, it.quantity, it.unitCost])).rows[0];
        await client.query(
          `INSERT INTO grn_items (grn_id, drug_id, drug_name, batch_number, expiry_date, quantity, unit_cost, total_cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [grn.id, drug.id, it.name, batchNumber, it.expiry, it.quantity, it.unitCost, money(it.quantity * it.unitCost)]);
        await client.query(
          `INSERT INTO stock_movements (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,quantity_in,balance_after,unit_cost,user_id,reason)
           VALUES ($1,$2,$3,'purchase','grn',$4,$5,$6,$7,$8,$9)`,
          [pharmacyId, drug.id, batch.id, grn.id, it.quantity, balance, it.unitCost, userId, `Purchase ${number}`]);
      }

      if (supplierId && total > 0) await ledger(client, { orgId, pharmacyId, userId, supplierId, grnId: grn.id, type: 'invoice', reference: text(body.invoice_ref, 100) || number, amount: total });
      if (paid > 0) await pay(client, { orgId, pharmacyId, userId, supplierId, grnId: grn.id, amount: paid, method, reference: text(body.invoice_ref, 100) || number });
      if (file) await client.query(`INSERT INTO pos_purchase_files (grn_id, pharmacy_id, name, mime, data, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [grn.id, pharmacyId, file.name, file.mime, file.data, userId]);
      await client.query('COMMIT');
      await audit(query, { req, action: 'purchase.create', entity: 'grn', entityId: grn.id, payload: { number, total, paid, lines: items.length } });
      res.status(201).json({ purchase: { id: grn.id, number, total } });
    } catch (e) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      // The same purchase sent twice at once: hand back the one that was saved.
      if (e.code === '23505' && ref) {
        const done = await findByRef(pharmacyId, ref);
        if (done.rows.length) return res.json({ duplicate: true, purchase: done.rows[0] });
      }
      fail(res, e);
    } finally { if (client) client.release(); }
  });

  async function ledger(client, e) {
    await client.query('SELECT pg_advisory_xact_lock(7301, $1)', [e.supplierId]);
    const before = Number((await client.query(`SELECT COALESCE(SUM(CASE WHEN type='invoice' THEN amount ELSE -amount END),0) AS b FROM ap_ledger WHERE supplier_id=$1 AND pharmacy_id=$2`, [e.supplierId, e.pharmacyId])).rows[0].b);
    await client.query(
      `INSERT INTO ap_ledger (org_id, pharmacy_id, supplier_id, grn_id, type, reference, amount, balance_after, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [e.orgId, e.pharmacyId, e.supplierId, e.grnId, e.type, e.reference, e.amount, money(before + (e.type === 'invoice' ? e.amount : -e.amount)), e.userId]);
  }

  async function pay(client, p) {
    await client.query(`INSERT INTO pos_purchase_payments (grn_id, pharmacy_id, amount, method, reference, paid_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [p.grnId, p.pharmacyId, p.amount, p.method, p.reference, p.userId]);
    if (p.supplierId) await ledger(client, { ...p, type: 'payment' });
  }

  app.post('/api/purchases/:id/payments', auth, can(ROLES), async (req, res) => {
    const { pharmacyId, orgId, userId } = req.user;
    const body = req.body || {};
    const amount = money(body.amount || 0);
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const g = (await client.query(`SELECT id, supplier_id, total_cost, pos_amount_paid FROM grn WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`, [Number(req.params.id) || 0, pharmacyId])).rows[0];
      if (!g) throw bad('Purchase not found');
      if (g.pos_amount_paid === null) throw bad('This older receipt has no payment record. Use AP Ledger for it.');
      const owed = money(g.total_cost - g.pos_amount_paid);
      if (!(amount > 0 && amount <= owed)) throw bad(`Enter an amount up to ${owed.toLocaleString('en-US')}`, 'amount');
      await client.query(`UPDATE grn SET pos_amount_paid = pos_amount_paid + $1 WHERE id=$2`, [amount, g.id]);
      await pay(client, { orgId, pharmacyId, userId, supplierId: g.supplier_id, grnId: g.id, amount,
        method: METHODS.includes(body.method) ? body.method : 'cash', reference: text(body.reference, 100) || 'Payment' });
      await client.query('COMMIT');
      await audit(query, { req, action: 'purchase.payment', entity: 'grn', entityId: g.id, payload: { amount } });
      res.status(201).json({ owed: money(owed - amount) });
    } catch (e) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      fail(res, e);
    } finally { if (client) client.release(); }
  });

  app.get('/api/purchases', auth, can(ROLES), async (req, res) => {
    const { from, to, supplier, product, status, drug_id } = req.query || {};
    const params = [req.user.pharmacyId];
    const where = ['g.pharmacy_id=$1'];
    const add = (sql, value) => { params.push(value); where.push(sql.replace(/\?/g, `$${params.length}`)); };
    const day = 'COALESCE(g.pos_purchase_date, g.received_at::date)';
    if (isDate(from)) add(`${day} >= ?`, from);
    if (isDate(to)) add(`${day} <= ?`, to);
    if (text(supplier, 100)) add(`COALESCE(s.name, g.pos_supplier_name, '') ILIKE ?`, `%${text(supplier, 100)}%`);
    const byDrug = Number(drug_id) || 0;
    const byName = text(product, 100);
    const match = [];
    if (byDrug) { params.push(byDrug); match.push(`i.drug_id = $${params.length}`); }
    if (byName) { params.push(`%${byName}%`); match.push(`i.drug_name ILIKE $${params.length}`); }
    const itemMatch = match.join(' AND ');
    if (itemMatch) where.push(`EXISTS (SELECT 1 FROM grn_items i WHERE i.grn_id=g.id AND ${itemMatch})`);
    try {
      let rows = (await query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY date DESC, g.id DESC LIMIT 500`, params)).rows;
      if (['paid', 'partial', 'unpaid', 'not_recorded'].includes(status)) rows = rows.filter(r => r.status === status);
      if (itemMatch && rows.length) {
        // Same placeholders as above, so the lines shown are the ones matched.
        const lines = (await query(
          `SELECT i.grn_id, i.drug_id, i.drug_name, i.quantity, i.unit_cost, i.total_cost FROM grn_items i JOIN grn g ON g.id=i.grn_id LEFT JOIN suppliers s ON s.id=g.supplier_id
           WHERE ${where.join(' AND ')} AND ${itemMatch}`, params)).rows;
        rows.forEach(r => { r.lines = lines.filter(l => l.grn_id === r.id); });
      }
      const sum = f => money(rows.reduce((s, r) => s + f(r), 0));
      res.json({ purchases: rows, totals: { count: rows.length, total: sum(r => Number(r.total)), owed: sum(r => r.paid === null ? 0 : r.total - r.paid) } });
    } catch (e) { fail(res, e); }
  });

  const one = async req => (await query(`${SELECT} WHERE g.id=$1 AND g.pharmacy_id=$2`, [Number(req.params.id) || 0, req.user.pharmacyId])).rows[0];

  app.get('/api/purchases/:id', auth, can(ROLES), async (req, res) => {
    try {
      const purchase = await one(req);
      if (!purchase) return err(res, 404, 'NOT_FOUND', 'Purchase not found');
      const items = (await query(`SELECT drug_id, drug_name, batch_number, to_char(expiry_date,'YYYY-MM-DD') AS expiry_date, quantity, unit_cost, total_cost FROM grn_items WHERE grn_id=$1 ORDER BY id`, [purchase.id])).rows;
      const payments = (await query(`SELECT p.amount, p.method, p.reference, to_char(p.paid_at,'YYYY-MM-DD') AS date, u.name AS paid_by FROM pos_purchase_payments p LEFT JOIN users u ON u.id=p.paid_by WHERE p.grn_id=$1 ORDER BY p.id`, [purchase.id])).rows;
      res.json({ purchase, items, payments });
    } catch (e) { fail(res, e); }
  });

  app.get('/api/purchases/:id/file', auth, can(ROLES), async (req, res) => {
    try {
      const f = (await query(`SELECT name, mime, data FROM pos_purchase_files WHERE grn_id=$1 AND pharmacy_id=$2`, [Number(req.params.id) || 0, req.user.pharmacyId])).rows[0];
      if (!f) return err(res, 404, 'NOT_FOUND', 'No document attached');
      res.json(f);
    } catch (e) { fail(res, e); }
  });
};
