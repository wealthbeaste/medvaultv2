'use strict';
// Stock count sessions: staff count and submit, a manager accepts.
// Stock changes only on accept. diff = counted - system qty at the moment of counting,
// and that difference is applied to current stock, so later sales are not undone.
const err = require('./_err');
const { hasPermission } = require('../middleware/permissions');
const { generateCountReport } = require('../stockcount/reportPdf');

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

  async function loadLines(s, reveal, pharmacyId) {
    const rows = (await query(
      `SELECT l.drug_id, d.name, d.unit_label, d.pack_size, l.counted_qty, l.system_qty, l.unit_cost, u.name AS counted_by_name
         FROM stock_count_lines l JOIN drugs d ON d.id=l.drug_id
         LEFT JOIN users u ON u.id=l.counted_by
        WHERE l.session_id=$1 ORDER BY d.name`, [s.id])).rows;
    const ids = rows.map(r => r.drug_id);
    // Batches the system says are on the shelf, plus whatever has been counted.
    const stocked = (await query(
      `SELECT id AS batch_id, drug_id, batch_number, to_char(expiry_date,'YYYY-MM-DD') AS expiry_date
         FROM drug_batches WHERE pharmacy_id=$1 AND drug_id = ANY($2::int[]) AND quantity > 0
        ORDER BY expiry_date, id`, [pharmacyId, ids])).rows;
    const counted = (await query(
      `SELECT drug_id, batch_id, batch_number, to_char(expiry_date,'YYYY-MM-DD') AS expiry_date, system_qty, counted_qty
         FROM stock_count_batch_lines WHERE session_id=$1 ORDER BY expiry_date, id`, [s.id])).rows;
    const batchesFor = drugId => {
      const done = counted.filter(b => b.drug_id === drugId);
      const todo = s.status === 'open'
        ? stocked.filter(b => b.drug_id === drugId && !done.some(x => x.batch_id === b.batch_id))
        : [];
      return [...done, ...todo].map(({ system_qty, drug_id, ...b }) =>
        reveal && system_qty !== undefined ? { ...b, system_qty } : b);
    };
    const lines = rows.map(({ system_qty, unit_cost, ...row }) => {
      const l = { ...row, batches: batchesFor(row.drug_id) };
      if (!reveal || l.counted_qty === null) return l;
      const diff = l.counted_qty - system_qty;
      return { ...l, system_qty, diff, value_diff: diff * (parseFloat(unit_cost) || 0) };
    });
    return lines;
  }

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
      const lines = await loadLines(s, canManage(req) && s.status !== 'open', req.user.pharmacyId);
      res.json({ count: s, lines, can_manage: canManage(req) });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  app.get('/api/stock-counts/:id/report.pdf', auth, can('stockcount:manage'), async (req, res) => {
    try {
      const s = (await query(
        `SELECT s.*, p.name AS pharmacy_name, c.name AS created_by_name, b.name AS submitted_by_name, a.name AS accepted_by_name
           FROM stock_count_sessions s
           JOIN pharmacies p ON p.id=s.pharmacy_id
           LEFT JOIN users c ON c.id=s.created_by
           LEFT JOIN users b ON b.id=s.submitted_by
           LEFT JOIN users a ON a.id=s.accepted_by
          WHERE s.id=$1 AND s.pharmacy_id=$2`, [parseInt(req.params.id) || 0, req.user.pharmacyId])).rows[0];
      if (!s) return err(res, 404, 'NOT_FOUND', 'Count not found');
      if (!['submitted', 'accepted'].includes(s.status)) return err(res, ...wrongState);
      const doc = generateCountReport(s, await loadLines(s, true, req.user.pharmacyId));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="stock-count-${s.id}.pdf"`);
      doc.pipe(res);
      doc.end();
    } catch (e) {
      if (!res.headersSent) return err(res, 500, 'SERVER_ERROR', e.message);
      res.end();
    }
  });

  const isQty = n => Number.isInteger(n) && n >= 0;
  const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

  // An item with batches: every stocked batch must be counted, and the item total is their sum.
  async function saveBatches(client, req, session, line) {
    const { drug_id, batches } = line;
    const { pharmacyId, userId } = req.user;
    const drug = (await client.query(
      `SELECT d.quantity, d.cost_price FROM stock_count_lines l JOIN drugs d ON d.id=l.drug_id
        WHERE l.session_id=$1 AND l.drug_id=$2 AND d.pharmacy_id=$3`, [session.id, drug_id, pharmacyId])).rows[0];
    if (!drug) return [404, 'NOT_FOUND', 'Item is not part of this count'];
    const known = (await client.query(
      `SELECT id, batch_number, quantity, to_char(expiry_date,'YYYY-MM-DD') AS expiry_date
         FROM drug_batches WHERE drug_id=$1 AND pharmacy_id=$2`, [drug_id, pharmacyId])).rows;

    const rows = [];
    for (const b of batches) {
      if (!isQty(b.counted_qty)) return [400, 'VALIDATION_INVALID', 'Counts must be whole numbers, 0 or more'];
      const number = String(b.batch_number || '').trim();
      let found = b.batch_id ? known.find(k => k.id === b.batch_id)
                             : known.find(k => k.batch_number.toLowerCase() === number.toLowerCase());
      if (b.batch_id && !found) return [409, 'CONFLICT_BATCHES_CHANGED', 'Batches changed. Reopen the count.'];
      if (!found && (!number || number.length > 100 || !isDate(b.expiry_date)))
        return [400, 'VALIDATION_INVALID', 'A new batch needs its number and expiry date'];
      if (found && !b.batch_id && found.expiry_date && b.expiry_date !== found.expiry_date)
        return [409, 'CONFLICT_BATCH_EXPIRY', `Batch ${found.batch_number} is recorded with expiry ${found.expiry_date}`];
      const row = found
        ? { batch_id: found.id, batch_number: found.batch_number, expiry_date: found.expiry_date, system_qty: found.quantity }
        : { batch_id: null, batch_number: number, expiry_date: b.expiry_date, system_qty: 0 };
      if (rows.some(r => r.batch_number.toLowerCase() === row.batch_number.toLowerCase()))
        return [400, 'VALIDATION_INVALID', `Batch ${row.batch_number} is listed twice`];
      rows.push({ ...row, counted_qty: b.counted_qty });
    }
    if (known.some(k => k.quantity > 0 && !rows.some(r => r.batch_id === k.id)))
      return [409, 'CONFLICT_BATCHES_CHANGED', 'Batches changed. Reopen the count.'];

    // Unchanged numbers keep their original snapshot.
    const before = (await client.query(
      `SELECT batch_number, counted_qty FROM stock_count_batch_lines WHERE session_id=$1 AND drug_id=$2`, [session.id, drug_id])).rows;
    const key = list => list.map(r => `${r.batch_number.toLowerCase()}=${r.counted_qty}`).sort().join('|');
    if (before.length && key(before) === key(rows)) return null;

    await client.query(`DELETE FROM stock_count_batch_lines WHERE session_id=$1 AND drug_id=$2`, [session.id, drug_id]);
    for (const r of rows) {
      await client.query(
        `INSERT INTO stock_count_batch_lines (session_id,drug_id,batch_id,batch_number,expiry_date,system_qty,counted_qty)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [session.id, drug_id, r.batch_id, r.batch_number, r.expiry_date, r.system_qty, r.counted_qty]);
    }
    await client.query(
      `UPDATE stock_count_lines SET counted_qty=$3, system_qty=$4, unit_cost=$5, counted_by=$6, counted_at=NOW()
        WHERE session_id=$1 AND drug_id=$2`,
      [session.id, drug_id, rows.reduce((t, r) => t + r.counted_qty, 0), drug.quantity, drug.cost_price, userId]);
    return null;
  }

  app.put('/api/stock-counts/:id/lines', auth, can('stockcount:count'), async (req, res) => {
    const lines = req.body.lines;
    const valid = l => l && Number.isInteger(l.drug_id) && (Array.isArray(l.batches)
      ? l.batches.length > 0 && l.batches.every(b => b && typeof b === 'object')
      : l.counted_qty === null || isQty(l.counted_qty));
    if (!Array.isArray(lines) || !lines.length || !lines.every(valid))
      return err(res, 400, 'VALIDATION_INVALID', 'Counts must be whole numbers, 0 or more');
    const out = await inTransaction(res, async client => {
      const s = await lockSession(client, req);
      if (!s || s.status !== 'open') return { fail: wrongState };
      for (const l of lines) {
        if (l.batches) {
          const fail = await saveBatches(client, req, s, l);
          if (fail) return { fail };
          continue;
        }
        if (l.counted_qty !== null) {
          const stocked = await client.query(
            `SELECT 1 FROM drug_batches WHERE drug_id=$1 AND pharmacy_id=$2 AND quantity>0 LIMIT 1`, [l.drug_id, req.user.pharmacyId]);
          if (stocked.rowCount) return { fail: [409, 'CONFLICT_BATCHES_CHANGED', 'Count this item by batch. Reopen the count.'] };
        }
        await client.query(`DELETE FROM stock_count_batch_lines WHERE session_id=$1 AND drug_id=$2`, [s.id, l.drug_id]);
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
      // Batches: apply each counted difference, so sales made since counting are kept.
      const batchLines = (await client.query(
        `SELECT drug_id, b.batch_id, b.batch_number, b.expiry_date, b.system_qty, b.counted_qty, l.unit_cost
           FROM stock_count_batch_lines b JOIN stock_count_lines l USING (session_id, drug_id)
          WHERE b.session_id=$1 ORDER BY drug_id, b.batch_id`, [s.id])).rows;
      let batchesChanged = 0;
      for (const b of batchLines) {
        const delta = b.counted_qty - b.system_qty;
        if (!delta) continue;
        if (b.batch_id) {
          const r = await client.query(
            `UPDATE drug_batches SET quantity=GREATEST(0, quantity + $1::int) WHERE id=$2 AND pharmacy_id=$3`,
            [delta, b.batch_id, pharmacyId]);
          batchesChanged += r.rowCount;
        } else {
          const existing = await client.query(
            `UPDATE drug_batches SET quantity=quantity + $1::int WHERE drug_id=$2 AND pharmacy_id=$3 AND LOWER(batch_number)=LOWER($4)`,
            [delta, b.drug_id, pharmacyId, b.batch_number]);
          if (!existing.rowCount) await client.query(
            `INSERT INTO drug_batches (drug_id,pharmacy_id,batch_number,expiry_date,quantity,cost_price) VALUES ($1,$2,$3,$4,$5,$6)`,
            [b.drug_id, pharmacyId, b.batch_number, b.expiry_date, b.counted_qty, b.unit_cost || 0]);
          batchesChanged++;
        }
      }
      await client.query(`UPDATE stock_count_sessions SET status='accepted', accepted_by=$2, closed_at=NOW(), value_change=$3 WHERE id=$1`, [s.id, userId, value]);
      return { status: 'accepted', changed, batches_changed: batchesChanged, value_change: value };
    });
    if (out.fail) return err(res, ...out.fail);
    await audit(query, { req, action: 'stock.count.accept', entity: 'stock_count', entityId: req.params.id, payload: { changed: out.changed, value_change: out.value_change } });
    res.json(out);
  });
};
