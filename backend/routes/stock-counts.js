'use strict';
// Stock count sessions: staff count and submit, a manager accepts.
// Stock changes only on accept. diff = counted - system qty at the moment of counting,
// and that difference is applied to current stock, so later sales are not undone.
const err = require('./_err');
const { hasPermission } = require('../middleware/permissions');

module.exports = function registerStockCountRoutes(app, { query, pool, auth, can, audit }) {
  const canManage = req => hasPermission(req.user.role, 'stockcount:manage');

  async function inTransaction(res, fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query(out.fail ? 'ROLLBACK' : 'COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23505') return { fail: [409, 'CONFLICT_COUNT_ACTIVE', 'Another count is already in progress'] };
      return { fail: [500, 'SERVER_ERROR', e.message] };
    } finally {
      client.release();
    }
  }

  const lockSession = async (client, req) => (await client.query(
    `SELECT * FROM stock_count_sessions WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`,
    [parseInt(req.params.id) || 0, req.user.pharmacyId]
  )).rows[0];

  const wrongState = [409, 'CONFLICT_COUNT_STATE', 'This count has already moved on. Refresh and try again.'];

  app.get('/api/stock-counts', auth, can('stockcount:count'), async (req, res) => {
    try {
      const r = await query(
        `SELECT s.id, s.title, s.status, s.created_at, s.submitted_at, s.closed_at,
                ${canManage(req) ? 's.value_change,' : ''}
                c.name AS created_by_name, b.name AS submitted_by_name, a.name AS accepted_by_name
           FROM stock_count_sessions s
           LEFT JOIN users c ON c.id=s.created_by
           LEFT JOIN users b ON b.id=s.submitted_by
           LEFT JOIN users a ON a.id=s.accepted_by
          WHERE s.pharmacy_id=$1 ORDER BY s.id DESC LIMIT 30`, [req.user.pharmacyId]);
      res.json({ counts: r.rows, can_manage: canManage(req) });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.post('/api/stock-counts', auth, can('stockcount:manage'), async (req, res) => {
    const { pharmacyId, userId } = req.user;
    const category = String(req.body.category || '').trim();
    const out = await inTransaction(res, async client => {
      const s = (await client.query(
        `INSERT INTO stock_count_sessions (pharmacy_id,title,created_by) VALUES ($1,$2,$3) RETURNING id`,
        [pharmacyId, category || 'All items', userId])).rows[0];
      const lines = await client.query(
        `INSERT INTO stock_count_lines (session_id,drug_id)
         SELECT $1, id FROM drugs WHERE pharmacy_id=$2 AND ($3='' OR category=$3)`,
        [s.id, pharmacyId, category]);
      if (!lines.rowCount) return { fail: [400, 'VALIDATION_REQUIRED', 'No items found to count'] };
      return { id: s.id, items: lines.rowCount };
    });
    if (out.fail) return err(res, ...out.fail);
    res.status(201).json(out);
  });

  app.get('/api/stock-counts/:id', auth, can('stockcount:count'), async (req, res) => {
    try {
      const s = (await query(`SELECT id,title,status FROM stock_count_sessions WHERE id=$1 AND pharmacy_id=$2`,
        [parseInt(req.params.id) || 0, req.user.pharmacyId])).rows[0];
      if (!s) return err(res, 404, 'NOT_FOUND', 'Count not found');
      // Blind count: nobody sees system quantities while counting, and only managers afterwards.
      const reveal = canManage(req) && s.status !== 'open';
      const rows = (await query(
        `SELECT l.drug_id, d.name, d.unit_label, d.pack_size, l.counted_qty, l.system_qty, l.unit_cost, u.name AS counted_by_name
           FROM stock_count_lines l JOIN drugs d ON d.id=l.drug_id
           LEFT JOIN users u ON u.id=l.counted_by
          WHERE l.session_id=$1 ORDER BY d.name`, [s.id])).rows;
      const lines = rows.map(({ system_qty, unit_cost, ...l }) => {
        if (!reveal || l.counted_qty === null) return l;
        const diff = l.counted_qty - system_qty;
        return { ...l, system_qty, diff, value_diff: diff * (parseFloat(unit_cost) || 0) };
      });
      res.json({ count: s, lines, can_manage: canManage(req) });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.put('/api/stock-counts/:id/lines', auth, can('stockcount:count'), async (req, res) => {
    const lines = req.body.lines;
    const valid = l => Number.isInteger(l.drug_id) && (l.counted_qty === null || (Number.isInteger(l.counted_qty) && l.counted_qty >= 0));
    if (!Array.isArray(lines) || !lines.length || !lines.every(valid))
      return err(res, 400, 'VALIDATION_INVALID', 'Counts must be whole numbers, 0 or more');
    const out = await inTransaction(res, async client => {
      const s = await lockSession(client, req);
      if (!s || s.status !== 'open') return { fail: wrongState };
      for (const l of lines) {
        // An unchanged number keeps its original snapshot.
        await client.query(
          `UPDATE stock_count_lines l SET counted_qty=$3::int,
                  system_qty=CASE WHEN $3::int IS NULL THEN NULL ELSE d.quantity END,
                  unit_cost=d.cost_price, counted_by=$4, counted_at=NOW()
             FROM drugs d
            WHERE l.session_id=$1 AND l.drug_id=$2 AND d.id=l.drug_id AND l.counted_qty IS DISTINCT FROM $3::int`,
          [s.id, l.drug_id, l.counted_qty, req.user.userId]);
      }
      return { saved: lines.length };
    });
    if (out.fail) return err(res, ...out.fail);
    res.json(out);
  });

  // submit: open -> submitted. recount: submitted -> open. cancel: either -> cancelled.
  const moves = {
    submit:  { from: ['open'], to: 'submitted', perm: 'stockcount:count' },
    recount: { from: ['submitted'], to: 'open', perm: 'stockcount:manage' },
    cancel:  { from: ['open', 'submitted'], to: 'cancelled', perm: 'stockcount:manage' },
  };
  for (const [action, move] of Object.entries(moves)) {
    app.post(`/api/stock-counts/:id/${action}`, auth, can(move.perm), async (req, res) => {
      const out = await inTransaction(res, async client => {
        const s = await lockSession(client, req);
        if (!s || !move.from.includes(s.status)) return { fail: wrongState };
        if (action === 'submit') {
          const n = await client.query(`SELECT 1 FROM stock_count_lines WHERE session_id=$1 AND counted_qty IS NOT NULL LIMIT 1`, [s.id]);
          if (!n.rowCount) return { fail: [400, 'VALIDATION_REQUIRED', 'Count at least one item first'] };
          await client.query(`UPDATE stock_count_sessions SET status='submitted', submitted_by=$2, submitted_at=NOW() WHERE id=$1`, [s.id, req.user.userId]);
        } else {
          await client.query(`UPDATE stock_count_sessions SET status=$2::varchar, closed_at=CASE WHEN $2::varchar='cancelled' THEN NOW() END WHERE id=$1`, [s.id, move.to]);
        }
        return { status: move.to };
      });
      if (out.fail) return err(res, ...out.fail);
      res.json(out);
    });
  }

  app.post('/api/stock-counts/:id/accept', auth, can('stockcount:manage'), async (req, res) => {
    const { pharmacyId, userId } = req.user;
    const out = await inTransaction(res, async client => {
      const s = await lockSession(client, req);
      if (!s || s.status !== 'submitted') return { fail: wrongState };
      const lines = (await client.query(
        `SELECT drug_id, counted_qty, system_qty, unit_cost FROM stock_count_lines
          WHERE session_id=$1 AND counted_qty IS NOT NULL AND counted_qty <> system_qty ORDER BY drug_id`, [s.id])).rows;
      let changed = 0, value = 0;
      for (const l of lines) {
        const d = (await client.query(`SELECT quantity FROM drugs WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`, [l.drug_id, pharmacyId])).rows[0];
        if (!d) continue;
        const after = Math.max(0, d.quantity + l.counted_qty - l.system_qty);
        const diff = after - d.quantity;
        if (!diff) continue;
        const reason = `Stock count #${s.id}`;
        await client.query(`UPDATE drugs SET quantity=$1, updated_at=NOW() WHERE id=$2`, [after, l.drug_id]);
        const adj = await client.query(
          `INSERT INTO stock_adjustments (pharmacy_id,drug_id,user_id,type,quantity_before,quantity_after,variance,quantity_change,reason)
           VALUES ($1,$2,$3,'stock_count',$4,$5,$6,$6,$7) RETURNING id`,
          [pharmacyId, l.drug_id, userId, d.quantity, after, diff, reason]);
        await client.query(
          `INSERT INTO stock_movements (pharmacy_id,drug_id,movement_type,reference_type,reference_id,quantity_in,quantity_out,balance_after,unit_cost,user_id,reason)
           VALUES ($1,$2,'STOCK_COUNT','stock_adjustment',$3,$4,$5,$6,$7,$8,$9)`,
          [pharmacyId, l.drug_id, adj.rows[0].id, Math.max(diff, 0), Math.max(-diff, 0), after, l.unit_cost, userId, reason]);
        changed++;
        value += diff * (parseFloat(l.unit_cost) || 0);
      }
      await client.query(`UPDATE stock_count_sessions SET status='accepted', accepted_by=$2, closed_at=NOW(), value_change=$3 WHERE id=$1`, [s.id, userId, value]);
      return { status: 'accepted', changed, value_change: value };
    });
    if (out.fail) return err(res, ...out.fail);
    await audit(query, { req, action: 'stock.count.accept', entity: 'stock_count', entityId: req.params.id, payload: { changed: out.changed, value_change: out.value_change } });
    res.json(out);
  });
};
