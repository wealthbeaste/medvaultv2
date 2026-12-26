'use strict';
const err = require('./_err');
const { allocateFefo, reverseAllocations } = require('../inventory/fefo');
const { canReturn, refundFactor } = require('./returns');

module.exports = function registerSalesRoutes(app, { query, pool, getNextReceiptNumber, auth, validate, schemas, audit }) {

  // GET /api/sales
  // By default only "live" (non-voided) sales are returned — pass
  // ?include_voided=1 for an audit view that also shows voided ones.
  app.get('/api/sales', auth, async (req, res) => {
    const { pharmacyId } = req.user;
    try {
      const page   = Math.max(1, parseInt(req.query.page)  || 1);
      const limit  = Math.min(500, parseInt(req.query.limit) || 50);
      const offset = (page - 1) * limit;
      const includeVoided = req.query.include_voided === '1';
      const voidClause = includeVoided ? '' : 'AND s.voided_at IS NULL';
      const [rows, countRes] = await Promise.all([
        query(
          `SELECT s.*, (SELECT COALESCE(json_agg(json_build_object('amount', r.refund_amount, 'at', r.created_at)), '[]'::json) FROM pos_returns r WHERE r.sale_id = s.id) AS refunds,json_agg(json_build_object('drug_name',si.drug_name,'quantity',si.quantity,'unit_price',si.unit_price,'total_price',si.total_price,'tax_type',si.tax_type,'tax_amount',si.tax_amount,'unit_label',si.unit_label,'manual_addon_amount',si.manual_addon_amount,'manual_addon_reason',si.manual_addon_reason)) as items
           FROM sales s LEFT JOIN sale_items si ON si.sale_id=s.id
           WHERE s.pharmacy_id=$1 ${voidClause} GROUP BY s.id ORDER BY s.created_at DESC LIMIT $2 OFFSET $3`,
          [pharmacyId, limit, offset]
        ),
        query(`SELECT COUNT(*) as total FROM sales s WHERE s.pharmacy_id=$1 ${voidClause}`, [pharmacyId]),
      ]);
      const total = parseInt(countRes.rows[0].total);
      res.json({ sales: rows.rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    } catch (e) {
      return err(res, 500, 'SERVER_ERROR', e.message);
    }
  });

  // POST /api/sales
  // Supports: price_level_id (wholesale/tier pricing), loyalty (earn points, redeem points)
  app.post('/api/sales', auth, validate(schemas.sale), async (req, res) => {
    const { pharmacyId, orgId, userId, role } = req.user;
    if (role === 'cashier')
      return err(res, 403, 'PERMISSION_CASHIER', 'Cashiers cannot record sales directly. Use the dispatch queue.');

    const {
      customer_name, customer_phone, customer_id,
      items, discount_pct, payment_method,
      subtotal, discount_amount, total_amount,
      price_level_id,          // Phase 2: wholesale / tiered pricing
      loyalty_redeem_points,   // Phase 2: points to redeem (reduces total)
      client_txn_id,           // Phase 4: idempotency key from the device (UUID)
      age_seconds,             // how long ago an offline sale was made
    } = req.body;
    // Date an offline sale when it happened, up to 30 days back. Anything
    // else is dated now.
    const age = Number(age_seconds);
    const saleAge = Number.isFinite(age) && age > 0 && age <= 30 * 86400 ? Math.round(age) : 0;

    if (!Array.isArray(items) || !items.length)
      return err(res, 400, 'VALIDATION_REQUIRED', 'items array is required', 'items');

    // ── IDEMPOTENCY GUARD ────────────────────────────────────
    // The offline sync queue retries any request whose response was lost,
    // even if the server already committed the sale. If this device has
    // already sent this exact client_txn_id for this pharmacy, return the
    // existing sale instead of creating (and double-deducting stock for)
    // a duplicate.
    if (client_txn_id) {
      const existing = await query(
        `SELECT * FROM sales WHERE pharmacy_id=$1 AND client_txn_id=$2`,
        [pharmacyId, client_txn_id]
      );
      if (existing.rows.length) {
        return res.json({
          message: '✅ Sale recorded!',
          sale: existing.rows[0],
          receipt_number: existing.rows[0].receipt_number,
          duplicate: true,
        });
      }
    }

    // Loyalty earn rate: 1 point per 1,000 UGX spent
    const EARN_RATE   = 1;
    const REDEEM_RATE = 10; // 1 point = 10 UGX

    const redeemPoints = parseInt(loyalty_redeem_points || 0);
    const redeemDiscount = redeemPoints * REDEEM_RATE; // UGX to discount
    const finalTotal = Math.max(0, parseFloat(total_amount || 0) - redeemDiscount);
    const pointsEarned = Math.floor(finalTotal / 1000) * EARN_RATE;

    // Delivery fee (already inside total_amount) and partner orders.
    const deliveryFee = Number(req.body.delivery_fee) || 0;
    if (deliveryFee < 0 || deliveryFee > 1e6 || deliveryFee > finalTotal)
      return err(res, 400, 'VALIDATION_INVALID', 'Delivery fee is not valid', 'delivery_fee');
    let partner = null;
    const orderNo = String(req.body.pos_order_no || '').trim().slice(0, 60);
    if (payment_method === 'partner') {
      partner = (await query(`SELECT id, commission_pct FROM pos_partners WHERE id=$1 AND org_id=$2`,
        [parseInt(req.body.pos_partner_id) || 0, orgId])).rows[0];
      if (!partner) return err(res, 400, 'VALIDATION_INVALID', 'Partner not found', 'pos_partner_id');
      if (!orderNo) return err(res, 400, 'VALIDATION_REQUIRED', 'Order number is required', 'pos_order_no');
    }
    const commission = partner ? Math.round((finalTotal - deliveryFee) * Number(partner.commission_pct) / 100) : 0;

    const client = await pool.connect();
    try {
      // Receipt counter is incremented on its own connection, OUTSIDE the
      // sale transaction below, and commits immediately (autocommit).
      // Previously this ran *inside* the sale's BEGIN…COMMIT block, so if
      // anything later in that transaction failed (bad stock data, a
      // loyalty check, a stale retry) the ROLLBACK undid the increment
      // too — "un-burning" that number. A concurrent or later sale could
      // then claim the same number, and when the original request was
      // retried it would collide with it: "duplicate key value violates
      // unique constraint sales_receipt_number_key", forever, on every
      // retry, since nothing about the retry ever changed. Numbering it
      // outside the transaction means a failed/retried sale can leave a
      // gap in the sequence (normal for receipt/invoice numbering — most
      // accounting systems have gaps from voided/failed transactions) but
      // can never collide with one that already committed.
      const rcptRes = await query(
        `UPDATE pharmacies SET receipt_counter = receipt_counter + 1 WHERE id = $1 RETURNING receipt_counter`,
        [pharmacyId]
      );
      let receiptNum = rcptRes.rows.length
        ? `RCP-${new Date().getFullYear()}-${String(rcptRes.rows[0].receipt_counter).padStart(4, '0')}`
        : `RCP-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}`;

      await client.query('BEGIN');

      let saleRes;
      let attempts = 0;
      while (true) {
        attempts++;
        try {
          saleRes = await client.query(
            `INSERT INTO sales (pharmacy_id,user_id,receipt_number,customer_name,customer_phone,
                subtotal,discount_pct,discount_amount,total_amount,payment_method,price_level_id,client_txn_id,created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW() - $13::int * INTERVAL '1 second') RETURNING *`,
            [pharmacyId, userId || null, receiptNum,
             customer_name || 'Walk-in', customer_phone || null,
             parseFloat(subtotal || 0), parseFloat(discount_pct || 0),
             parseFloat(discount_amount || 0) + redeemDiscount,
             finalTotal, payment_method || 'cash',
             price_level_id || null, client_txn_id || null, saleAge]
          );
          break;
        } catch (insertErr) {
          // Two different unique constraints can fire here, and they need
          // different handling:
          if (insertErr.code === '23505' && client_txn_id && String(insertErr.constraint || '').includes('client_txn')) {
            // A near-simultaneous retry of the same client_txn_id already
            // committed. Return the sale that first request created
            // instead of erroring out.
            await client.query('ROLLBACK');
            const dupe = await query(
              `SELECT * FROM sales WHERE pharmacy_id=$1 AND client_txn_id=$2`,
              [pharmacyId, client_txn_id]
            );
            if (dupe.rows.length) {
              return res.json({
                message: '✅ Sale recorded!',
                sale: dupe.rows[0],
                receipt_number: dupe.rows[0].receipt_number,
                duplicate: true,
              });
            }
            throw insertErr;
          }
          if (insertErr.code === '23505' && String(insertErr.constraint || '').includes('receipt_number') && attempts < 5) {
            // Belt-and-suspenders: even though the counter now increments
            // outside this transaction, grab a fresh number and retry
            // rather than failing the whole sale.
            //
            // IMPORTANT: once any statement inside a Postgres transaction
            // fails, that transaction is "aborted" and every subsequent
            // command on it errors with "current transaction is aborted,
            // commands ignored until end of transaction block" until it's
            // explicitly rolled back — you cannot just retry another
            // statement on the same BEGIN block. Must ROLLBACK and BEGIN
            // fresh before the retried INSERT.
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            const retryRcpt = await query(
              `UPDATE pharmacies SET receipt_counter = receipt_counter + 1 WHERE id = $1 RETURNING receipt_counter`,
              [pharmacyId]
            );
            receiptNum = retryRcpt.rows.length
              ? `RCP-${new Date().getFullYear()}-${String(retryRcpt.rows[0].receipt_counter).padStart(4, '0')}`
              : `RCP-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}-${attempts}`;
            continue;
          }
          throw insertErr;
        }
      }
      const sale = saleRes.rows[0];

      // ── VAT / tax type per item ────────────────────────────────
      // Snapshot tax_type + computed tax_amount onto each sale_item now,
      // using the pharmacy's current vat_rate and each drug's current
      // tax_type — so later changes to either don't retroactively alter
      // a receipt that's already been issued.
      const vatRateRes = await client.query(`SELECT vat_rate FROM pharmacies WHERE id=$1`, [pharmacyId]);
      const vatRate = parseFloat(vatRateRes.rows[0]?.vat_rate ?? 18);

      const drugIds = items.map(i => i.drug_id).filter(Boolean);
      let taxTypeByDrug = {};
      let unitLabelByDrug = {};
      if (drugIds.length) {
        const taxRes = await client.query(
          `SELECT id, tax_type, unit_label FROM drugs WHERE id = ANY($1::int[]) AND pharmacy_id=$2`,
          [drugIds, pharmacyId]
        );
        taxTypeByDrug   = Object.fromEntries(taxRes.rows.map(r => [r.id, r.tax_type]));
        unitLabelByDrug = Object.fromEntries(taxRes.rows.map(r => [r.id, r.unit_label]));
      }

      let vatCollected = 0;
      if (deliveryFee || partner) {
        const extra = await client.query(
          `UPDATE sales SET pos_delivery_fee=$1, pos_partner_id=$2, pos_order_no=$3, pos_commission=$4 WHERE id=$5 RETURNING *`,
          [deliveryFee, partner?.id || null, partner ? orderNo : null, commission, saleRes.rows[0].id]);
        saleRes = extra;
      }

      for (const item of items) {
        // Manual flat add-on: staff can add an extra flat amount on top
        // of the drug's existing unit price at sale time. A reason is
        // mandatory whenever an add-on is applied, for auditability.
        const addonAmount = parseFloat(item.addon_amount || 0) || 0;
        if (addonAmount < 0)
          return err(res, 400, 'VALIDATION_INVALID', 'addon_amount cannot be negative', 'items');
        const addonReason = (item.addon_reason || '').trim();
        if (addonAmount > 0 && !addonReason)
          return err(res, 400, 'VALIDATION_REQUIRED', 'A reason is required when adding a manual price add-on', 'addon_reason');

        const effectiveUnitPrice = item.unit_price + addonAmount;
        const lineTotal = effectiveUnitPrice * item.quantity;
        // Prices are VAT-inclusive: the customer-facing price doesn't
        // change based on tax_type, we just work out how much of it is
        // VAT for reporting/receipt purposes. tax_amount = 0 for
        // zero_rated/exempt items or items with no linked drug.
        const taxType = (item.drug_id && taxTypeByDrug[item.drug_id]) || 'zero_rated';
        const taxAmount = taxType === 'vatable'
          ? Math.round(lineTotal - lineTotal / (1 + vatRate / 100))
          : 0;
        vatCollected += taxAmount;
        const unitLabel = (item.drug_id && unitLabelByDrug[item.drug_id]) || item.unit_label || 'unit';

        const siRes = await client.query(
          `INSERT INTO sale_items (sale_id,drug_id,drug_name,quantity,unit_price,total_price,tax_type,tax_amount,unit_label,manual_addon_amount,manual_addon_reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [sale.id, item.drug_id || null, item.drug_name,
           item.quantity, effectiveUnitPrice, lineTotal, taxType, taxAmount, unitLabel,
           addonAmount, addonAmount > 0 ? addonReason : null]
        );
        const saleItemId = siRes.rows[0].id;

        if (item.drug_id) {
          const drugRes = await client.query(
            `SELECT cost_price FROM drugs WHERE id=$1 AND pharmacy_id=$2`,
            [item.drug_id, pharmacyId]
          );
          const fallbackCost = parseFloat(drugRes.rows[0]?.cost_price || 0);

          const { allocations, unallocatedQty } = await allocateFefo(client, {
            drugId: item.drug_id, pharmacyId, quantity: item.quantity,
          });

          let lineCost = 0;
          for (const alloc of allocations) {
            lineCost += alloc.quantity * alloc.unit_cost;
            await client.query(
              `INSERT INTO sale_item_batch_allocations (sale_item_id,batch_id,quantity,unit_cost)
               VALUES ($1,$2,$3,$4)`,
              [saleItemId, alloc.batch_id, alloc.quantity, alloc.unit_cost]
            );
            await client.query(
              `INSERT INTO stock_movements
                 (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,
                  quantity_out,unit_cost,user_id,reason)
               VALUES ($1,$2,$3,'SALE','sale',$4,$5,$6,$7,$8)`,
              [pharmacyId, item.drug_id, alloc.batch_id, sale.id,
               alloc.quantity, alloc.unit_cost, userId || null, `Sale ${receiptNum}`]
            );
          }
          if (unallocatedQty > 0) {
            lineCost += unallocatedQty * fallbackCost;
            await client.query(
              `INSERT INTO stock_movements
                 (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,
                  quantity_out,unit_cost,user_id,reason)
               VALUES ($1,$2,NULL,'SALE','sale',$3,$4,$5,$6,$7)`,
              [pharmacyId, item.drug_id, sale.id, unallocatedQty, fallbackCost,
               userId || null, `Sale ${receiptNum} (untracked stock — no batch on record)`]
            );
          }

          await client.query(`UPDATE sale_items SET total_cost=$1 WHERE id=$2`, [lineCost, saleItemId]);

          await client.query(
            `UPDATE drugs SET quantity=GREATEST(0,quantity-$1),updated_at=NOW()
             WHERE id=$2 AND pharmacy_id=$3`,
            [item.quantity, item.drug_id, pharmacyId]
          );
        }
      }

      // ── LOYALTY: redeem then earn ─────────────────────────────
      let loyaltyAccount = null;
      if (customer_id && (redeemPoints > 0 || pointsEarned > 0)) {
        // Get or create loyalty account
        let accRes = await client.query(
          `SELECT id, points_balance FROM loyalty_accounts
           WHERE customer_id=$1 AND org_id=$2 FOR UPDATE`,
          [customer_id, orgId]
        );

        if (!accRes.rows.length) {
          accRes = await client.query(
            `INSERT INTO loyalty_accounts (org_id, pharmacy_id, customer_id)
             VALUES ($1,$2,$3) RETURNING id, points_balance`,
            [orgId, pharmacyId, customer_id]
          );
        }

        loyaltyAccount = accRes.rows[0];
        let runningBalance = loyaltyAccount.points_balance;

        // Redeem first (validate they have enough)
        if (redeemPoints > 0) {
          if (redeemPoints > runningBalance)
            throw new Error(`Insufficient loyalty points. Balance: ${runningBalance}, requested: ${redeemPoints}`);

          runningBalance -= redeemPoints;
          await client.query(
            `UPDATE loyalty_accounts
             SET points_balance=$1, total_redeemed=total_redeemed+$2, updated_at=NOW()
             WHERE id=$3`,
            [runningBalance, redeemPoints, loyaltyAccount.id]
          );
          await client.query(
            `INSERT INTO loyalty_transactions
               (account_id, pharmacy_id, type, points, balance_after, sale_id, notes, created_by)
             VALUES ($1,$2,'redeem',$3,$4,$5,'Redeemed at POS',$6)`,
            [loyaltyAccount.id, pharmacyId, -redeemPoints, runningBalance, sale.id, userId]
          );
        }

        // Earn points
        if (pointsEarned > 0) {
          runningBalance += pointsEarned;
          await client.query(
            `UPDATE loyalty_accounts
             SET points_balance=$1, total_earned=total_earned+$2, updated_at=NOW()
             WHERE id=$3`,
            [runningBalance, pointsEarned, loyaltyAccount.id]
          );
          await client.query(
            `INSERT INTO loyalty_transactions
               (account_id, pharmacy_id, type, points, balance_after, sale_id, notes, created_by)
             VALUES ($1,$2,'earn',$3,$4,$5,$6,$7)`,
            [loyaltyAccount.id, pharmacyId, pointsEarned, runningBalance,
             sale.id, `Earned on receipt ${receiptNum}`, userId]
          );
          loyaltyAccount.points_balance = runningBalance;
        }
      }
      // ─────────────────────────────────────────────────────────

      await client.query('COMMIT');

      // Append-only trail, kept separate from the generic audit_log so
      // sales history/lifecycle can always be reconstructed on its own.
      try {
        await query(
          `INSERT INTO sale_audit_trail (sale_id, pharmacy_id, action, user_id, after_data)
           VALUES ($1,$2,'create',$3,$4)`,
          [sale.id, pharmacyId, userId || null, JSON.stringify({ ...sale, items })]
        );
      } catch (e) { console.error('sale_audit_trail write failed:', e.message); }

      await audit(query, {
        req, action: 'sale.create', entity: 'sale', entityId: sale.id,
        payload: {
          receipt_number: receiptNum, total_amount: finalTotal,
          payment_method, item_count: items.length,
          price_level_id: price_level_id || null,
          loyalty_earned: pointsEarned, loyalty_redeemed: redeemPoints,
        },
      });

      res.json({
        message: '✅ Sale recorded!',
        sale,
        receipt_number: receiptNum,
        vat: { rate: vatRate, collected: vatCollected },
        loyalty: customer_id ? {
          points_earned:  pointsEarned,
          points_redeemed: redeemPoints,
          redeem_discount: redeemDiscount,
          new_balance: loyaltyAccount?.points_balance ?? null,
        } : null,
      });
    } catch (e) {
      await client.query('ROLLBACK');
      console.error('Sale transaction failed:', e.message);
      return err(res, 500, 'SERVER_ERROR', 'Sale failed: ' + e.message);
    } finally {
      client.release();
    }
  });

  // POST /api/sales/:id/void
  // Sales are NEVER hard-deleted. Voiding flags the record and reverses
  // stock so history, reports, and audit trails stay intact and traceable.
  app.post('/api/sales/:id/void', auth, async (req, res) => {
    const { pharmacyId, userId, role } = req.user;
    const { reason } = req.body || {};
    if (!['admin', 'manager'].includes(role))
      return err(res, 403, 'PERMISSION_DENIED', 'Only an admin or manager can void a sale.');
    if (!reason || !reason.trim())
      return err(res, 400, 'VALIDATION_REQUIRED', 'A void reason is required', 'reason');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const saleRes = await client.query(
        `SELECT * FROM sales WHERE id=$1 AND pharmacy_id=$2 FOR UPDATE`,
        [req.params.id, pharmacyId]
      );
      if (!saleRes.rows.length) { await client.query('ROLLBACK'); return err(res, 404, 'NOT_FOUND', 'Sale not found'); }
      const before = saleRes.rows[0];
      if (before.voided_at) { await client.query('ROLLBACK'); return err(res, 400, 'ALREADY_VOIDED', 'Sale already voided'); }
      // Voiding after a return would put the returned stock back twice.
      const returned = await client.query(`SELECT 1 FROM pos_returns WHERE sale_id=$1 LIMIT 1`, [before.id]);
      if (returned.rows.length) { await client.query('ROLLBACK'); return err(res, 400, 'HAS_RETURNS', 'This sale has returns, so it cannot be voided'); }

      const updRes = await client.query(
        `UPDATE sales SET voided_at=NOW(), voided_by=$1, void_reason=$2 WHERE id=$3 RETURNING *`,
        [userId, reason.trim(), before.id]
      );

      // Restore stock for every item on the voided sale
      const itemsRes = await client.query(`SELECT * FROM sale_items WHERE sale_id=$1`, [before.id]);
      for (const item of itemsRes.rows) {
        if (item.drug_id) {
          const allocRes = await client.query(
            `SELECT batch_id, quantity, unit_cost FROM sale_item_batch_allocations WHERE sale_item_id=$1`,
            [item.id]
          );
          if (allocRes.rows.length) {
            await reverseAllocations(client, allocRes.rows);
            for (const alloc of allocRes.rows) {
              await client.query(
                `INSERT INTO stock_movements
                   (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,
                    quantity_in,unit_cost,user_id,reason)
                 VALUES ($1,$2,$3,'SALE_VOID','sale',$4,$5,$6,$7,$8)`,
                [pharmacyId, item.drug_id, alloc.batch_id, before.id,
                 alloc.quantity, alloc.unit_cost, userId || null, `Void: ${reason.trim()}`]
              );
            }
          }

          await client.query(
            `UPDATE drugs SET quantity=quantity+$1, updated_at=NOW() WHERE id=$2 AND pharmacy_id=$3`,
            [item.quantity, item.drug_id, pharmacyId]
          );
        }
      }

      await client.query('COMMIT');

      await query(
        `INSERT INTO sale_audit_trail (sale_id, pharmacy_id, action, user_id, before_data, after_data)
         VALUES ($1,$2,'void',$3,$4,$5)`,
        [before.id, pharmacyId, userId, JSON.stringify(before), JSON.stringify({ ...updRes.rows[0], reason })]
      );
      await audit(query, { req, action: 'sale.void', entity: 'sale', entityId: before.id, payload: { reason } });

      res.json({ message: 'Sale voided and stock restored', sale: updRes.rows[0] });
    } catch (e) {
      await client.query('ROLLBACK');
      return err(res, 500, 'SERVER_ERROR', e.message);
    } finally {
      client.release();
    }
  });

  // GET /api/sales/:id/details: who sold, who took payment, and which
  // batches left the shelf. Cashier and batch lookups are best-effort, so a
  // difference in an older table can't break the rest of the receipt.
  app.get('/api/sales/:id/details', auth, async (req, res) => {
    const { pharmacyId } = req.user;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return err(res, 404, 'NOT_FOUND', 'Sale not found');
    const optional = async (sql, params) => {
      try { return (await query(sql, params)).rows; }
      catch (e) { console.warn('sale details:', e.message); return null; }
    };
    try {
      const s = (await query(
        `SELECT s.*, u.name AS user_name FROM sales s LEFT JOIN users u ON u.id = s.user_id
          WHERE s.id = $1 AND s.pharmacy_id = $2`, [id, pharmacyId])).rows[0];
      if (!s) return err(res, 404, 'NOT_FOUND', 'Sale not found');
      const items = (await query(
        `SELECT id, drug_id, drug_name, quantity, unit_label, total_price FROM sale_items WHERE sale_id = $1 ORDER BY id`,
        [id])).rows;
      const batches = await optional(
        `SELECT a.sale_item_id, b.batch_number, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, a.quantity
           FROM sale_item_batch_allocations a
           JOIN sale_items i ON i.id = a.sale_item_id
           JOIN drug_batches b ON b.id = a.batch_id AND b.pharmacy_id = $2
          WHERE i.sale_id = $1 ORDER BY a.id`, [id, pharmacyId]) || [];
      const dispatch = (await optional(
        `SELECT u.name AS dispensor_name FROM pending_sales p JOIN users u ON u.id = p.dispensor_id
          WHERE p.sale_id = $1 AND p.pharmacy_id = $2`, [id, pharmacyId]) || [])[0];
      const returns = await optional(
        `SELECT r.refund_amount, r.refund_method, r.reason, r.created_at, u.name AS approved_by
           FROM pos_returns r LEFT JOIN users u ON u.id = r.user_id WHERE r.sale_id = $1 AND r.pharmacy_id = $2 ORDER BY r.id`, [id, pharmacyId]) || [];
      const back = await optional(
        `SELECT i.sale_item_id, SUM(i.quantity)::int AS qty FROM pos_return_items i
           JOIN pos_returns r ON r.id = i.return_id WHERE r.sale_id = $1 GROUP BY i.sale_item_id`, [id]) || [];
      const factor = refundFactor(s, items);
      res.json({
        returns,
        can_return: canReturn(s, req.user.role),
        receipt_number: s.receipt_number,
        created_at: s.created_at,
        sold_by: dispatch ? dispatch.dispensor_name : s.user_name,
        cashier: dispatch ? s.user_name : null,
        amount_tendered: s.amount_tendered ?? null,
        change_given: s.change_given ?? null,
        payment_reference: s.payment_reference ?? null,
        delivery_fee: s.pos_delivery_fee ?? 0,
        order_no: s.pos_order_no ?? null,
        items: items.map(i => ({ ...i,
          returned: back.find(x => x.sale_item_id === i.id)?.qty || 0,
          refund_each: i.quantity ? Number(i.total_price) / i.quantity * factor : 0,
          batches: batches.filter(b => b.sale_item_id === i.id) })),
      });
    } catch (e) {
      return err(res, 500, 'SERVER_ERROR', e.message);
    }
  });

  // GET /api/sales/export — full, unpaginated backup of every sale for this
  // pharmacy, straight from Postgres. Used by the frontend's "Backup now"
  // button and by the nightly scheduler snapshot.
  app.get('/api/sales/export', auth, async (req, res) => {
    const { pharmacyId } = req.user;
    try {
      const result = await query(
        `SELECT s.*, json_agg(json_build_object('drug_id',si.drug_id,'drug_name',si.drug_name,'quantity',si.quantity,'unit_price',si.unit_price,'total_price',si.total_price,'tax_type',si.tax_type,'tax_amount',si.tax_amount,'unit_label',si.unit_label)) as items
         FROM sales s LEFT JOIN sale_items si ON si.sale_id=s.id
         WHERE s.pharmacy_id=$1 GROUP BY s.id ORDER BY s.created_at ASC`,
        [pharmacyId]
      );
      res.json({ sales: result.rows, count: result.rows.length, exported_at: new Date().toISOString() });
    } catch (e) {
      return err(res, 500, 'SERVER_ERROR', e.message);
    }
  });

  // GET /api/activity
  app.get('/api/activity', auth, async (req, res) => {
    const { pharmacyId } = req.user;
    const { from, to, limit = 500 } = req.query;
    try {
      let whereExtra = ' AND s.voided_at IS NULL';
      const params = [pharmacyId];
      if (from) { params.push(from); whereExtra += ` AND DATE(s.created_at) >= $${params.length}`; }
      if (to)   { params.push(to);   whereExtra += ` AND DATE(s.created_at) <= $${params.length}`; }
      const page_num    = Math.max(1, parseInt(req.query.page) || 1);
      const page_limit  = Math.min(100, parseInt(limit) || 50);
      const page_offset = (page_num - 1) * page_limit;

      const countSql = `SELECT COUNT(*) as total FROM sales s WHERE s.pharmacy_id=$1${whereExtra}`;
      const [result, countRes] = await Promise.all([
        query(
          `SELECT s.id,s.receipt_number,s.total_amount,s.customer_name,s.created_at,s.payment_method,u.name as staff_name,COUNT(si.id) as item_count
           FROM sales s LEFT JOIN users u ON u.id=s.user_id LEFT JOIN sale_items si ON si.sale_id=s.id
           WHERE s.pharmacy_id=$1${whereExtra} GROUP BY s.id,u.name ORDER BY s.created_at DESC LIMIT ${page_limit} OFFSET ${page_offset}`,
          params
        ),
        query(countSql, params),
      ]);
      const total = parseInt(countRes.rows[0].total);
      res.json({
        activity: result.rows,
        pagination: { page: page_num, limit: page_limit, total, pages: Math.ceil(total / page_limit) },
      });
    } catch (e) {
      return err(res, 500, 'SERVER_ERROR', e.message);
    }
  });
};