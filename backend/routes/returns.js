'use strict';
// Customer returns. The original sale is never edited: each return is its own
// record, so sales, refunds and stock can always be reconciled.
const err = require('./_err');

const APPROVERS = ['owner', 'manager'];
const WINDOW_HOURS = 24;
const METHODS = ['cash', 'mtn_momo', 'airtel_money', 'card'];

// The delivery fee is for the trip, so it is not refunded.
const goodsPaid = sale => Number(sale.total_amount) - Number(sale.pos_delivery_fee || 0);
// What one unit is worth back to the client: the price paid, less any
// discount given on the whole sale.
function refundFactor(sale, items) {
  const gross = items.reduce((s, i) => s + Number(i.total_price), 0);
  return gross > 0 ? goodsPaid(sale) / gross : 0;
}
const canReturn = (sale, role) =>
  APPROVERS.includes(role) && !sale.voided_at && !['credit', 'partner'].includes(sale.payment_method) &&
  Date.now() - new Date(sale.created_at).getTime() <= WINDOW_HOURS * 3600 * 1000;

module.exports = function registerReturnRoutes(app, { query, pool, auth, audit }) {
  app.post('/api/sales/:id/returns', auth, async (req, res) => {
    const { pharmacyId, userId, role } = req.user;
    const { items, reason, refund_method } = req.body || {};
    const saleId = Number(req.params.id);
    if (!APPROVERS.includes(role)) return err(res, 403, 'PERMISSION_DENIED', 'Only the owner or a manager can approve a return.');
    if (!Number.isInteger(saleId) || saleId < 1 || saleId > 2147483647) return err(res, 404, 'NOT_FOUND', 'Sale not found');
    if (!String(reason || '').trim()) return err(res, 400, 'VALIDATION_REQUIRED', 'Say why the item is being returned', 'reason');
    if (!METHODS.includes(refund_method)) return err(res, 400, 'VALIDATION_INVALID', 'Choose how the money is given back', 'refund_method');
    const wanted = (Array.isArray(items) ? items : []).filter(i => Number(i.quantity) !== 0);
    if (!wanted.length || wanted.some(i => !Number.isInteger(Number(i.quantity)) || Number(i.quantity) < 0) ||
        new Set(wanted.map(i => Number(i.sale_item_id))).size !== wanted.length)
      return err(res, 400, 'VALIDATION_INVALID', 'Enter a whole quantity for at least one item', 'items');

    const client = await pool.connect();
    const fail = async (code, msg) => { await client.query('ROLLBACK'); return err(res, 400, code, msg); };
    try {
      await client.query('BEGIN');
      const sale = (await client.query(`SELECT * FROM sales WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`, [saleId, pharmacyId])).rows[0];
      if (!sale) { await client.query('ROLLBACK'); return err(res, 404, 'NOT_FOUND', 'Sale not found'); }
      if (sale.voided_at) return await fail('ALREADY_VOIDED', 'This sale was cancelled');
      if (sale.payment_method === 'credit') return await fail('CREDIT_SALE', 'This was a credit sale. Adjust it in the credit book.');
      if (sale.payment_method === 'partner') return await fail('PARTNER_SALE', 'This is a partner order. Settle it with the partner.');
      if (!canReturn(sale, role)) return await fail('TOO_LATE', `Returns are only allowed within ${WINDOW_HOURS} hours of the sale`);

      const saleItems = (await client.query(`SELECT * FROM sale_items WHERE sale_id=$1`, [saleId])).rows;
      const earlier = (await client.query(
        `SELECT i.sale_item_id, SUM(i.quantity)::int AS qty, SUM(CASE WHEN i.restocked THEN i.quantity ELSE 0 END)::int AS restocked
           FROM pos_return_items i JOIN pos_returns r ON r.id=i.return_id WHERE r.sale_id=$1 GROUP BY i.sale_item_id`, [saleId])).rows;
      const before = id => earlier.find(e => e.sale_item_id === id) || { qty: 0, restocked: 0 };
      const refunded = Number((await client.query(`SELECT COALESCE(SUM(refund_amount),0) AS t FROM pos_returns WHERE sale_id=$1`, [saleId])).rows[0].t);
      const factor = refundFactor(sale, saleItems);

      const lines = [];
      for (const w of wanted) {
        const item = saleItems.find(i => i.id === Number(w.sale_item_id));
        const qty = Number(w.quantity);
        if (!item) return await fail('VALIDATION_INVALID', 'That item is not on this sale');
        if (qty > item.quantity - before(item.id).qty) return await fail('VALIDATION_INVALID', `Only ${item.quantity - before(item.id).qty} of ${item.drug_name} can still be returned`);
        lines.push({ item, qty, restock: w.restock === true && !!item.drug_id, amount: Math.round(Number(item.total_price) / item.quantity * qty * factor) });
      }
      const everything = saleItems.every(i => before(i.id).qty + (lines.find(l => l.item.id === i.id)?.qty || 0) >= i.quantity);
      const left = Math.max(0, goodsPaid(sale) - refunded);
      const total = everything ? left : Math.min(left, lines.reduce((s, l) => s + l.amount, 0));

      const ret = (await client.query(
        `INSERT INTO pos_returns (pharmacy_id,sale_id,user_id,reason,refund_method,refund_amount)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [pharmacyId, saleId, userId, String(reason).trim().slice(0, 300), refund_method, total])).rows[0];

      for (const l of lines) {
        await client.query(
          `INSERT INTO pos_return_items (return_id,sale_item_id,drug_id,drug_name,quantity,amount,restocked)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [ret.id, l.item.id, l.item.drug_id, l.item.drug_name, l.qty, l.amount, l.restock]);
        if (!l.restock) continue;

        // Put the units back in the batches they came from, skipping any
        // already put back by an earlier return.
        let skip = before(l.item.id).restocked, remaining = l.qty;
        const allocs = (await client.query(
          `SELECT batch_id, quantity, unit_cost FROM sale_item_batch_allocations WHERE sale_item_id=$1 ORDER BY id DESC`, [l.item.id])).rows;
        const moves = [];
        for (const a of allocs) {
          const used = Math.min(skip, a.quantity); skip -= used;
          const put = Math.min(remaining, a.quantity - used);
          if (put <= 0) continue;
          await client.query(`UPDATE drug_batches SET quantity=quantity+$1 WHERE id=$2 AND pharmacy_id=$3`, [put, a.batch_id, pharmacyId]);
          moves.push({ batch: a.batch_id, qty: put, cost: a.unit_cost });
          remaining -= put;
        }
        if (remaining > 0) moves.push({ batch: null, qty: remaining, cost: null });
        for (const m of moves) {
          await client.query(
            `INSERT INTO stock_movements
               (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,quantity_in,unit_cost,user_id,reason)
             VALUES ($1,$2,$3,'SALE_RETURN','sale',$4,$5,$6,$7,$8)`,
            [pharmacyId, l.item.drug_id, m.batch, saleId, m.qty, m.cost, userId, `Return: ${String(reason).trim().slice(0, 200)}`]);
        }
        await client.query(`UPDATE drugs SET quantity=quantity+$1, updated_at=NOW() WHERE id=$2 AND pharmacy_id=$3`, [l.qty, l.item.drug_id, pharmacyId]);
      }
      await client.query('COMMIT');
      try { await audit(query, { req, action: 'sale.return', entity: 'sale', entityId: saleId, payload: { refund: total, refund_method, reason } }); }
      catch (e) { console.warn('return audit:', e.message); }
      res.json({ success: true, refund_amount: total });
    } catch (e) {
      await client.query('ROLLBACK');
      return err(res, 500, 'SERVER_ERROR', e.message);
    } finally {
      client.release();
    }
  });

  // Cash taken and refunded since a time (till opening), for reconciliation.
  app.get('/api/returns/summary', auth, async (req, res) => {
    const { pharmacyId } = req.user;
    const since = new Date(req.query?.since || '');
    const from = Number.isNaN(since.getTime())
      ? `(date_trunc('day', NOW() AT TIME ZONE 'Africa/Kampala') AT TIME ZONE 'Africa/Kampala')`
      : '$2::timestamptz';
    const params = Number.isNaN(since.getTime()) ? [pharmacyId] : [pharmacyId, since.toISOString()];
    try {
      const s = (await query(
        `SELECT COALESCE(SUM(total_amount),0) AS cash FROM sales
          WHERE pharmacy_id=$1 AND voided_at IS NULL AND payment_method='cash' AND created_at >= ${from}`, params)).rows[0];
      const r = (await query(
        `SELECT COUNT(*)::int AS count, COALESCE(SUM(refund_amount),0) AS refunded,
                COALESCE(SUM(refund_amount) FILTER (WHERE refund_method='cash'),0) AS cash
           FROM pos_returns WHERE pharmacy_id=$1 AND created_at >= ${from}`, params)).rows[0];
      res.json({ cash_sales: Number(s.cash), cash_refunds: Number(r.cash), returns: r.count, refunded: Number(r.refunded) });
    } catch (e) {
      return err(res, 500, 'SERVER_ERROR', e.message);
    }
  });
};
module.exports.canReturn = canReturn;
module.exports.refundFactor = refundFactor;
