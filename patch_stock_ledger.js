'use strict';
/**
 * Patch (Phase 2): stock_movements ledger + FEFO batch allocation for the POS.
 */

const fsx = require('fs');
const path = require('path');

function mustReplace(filePath, oldStr, newStr, label) {
  const full = path.resolve(__dirname, filePath);
  let content = fsx.readFileSync(full, 'utf8');

  if (content.includes(newStr)) {
    console.log('⏭️  SKIP (already applied): ' + label);
    return;
  }

  const count = content.split(oldStr).length - 1;
  if (count !== 1) {
    console.error('❌ ABORT: anchor for "' + label + '" found ' + count + ' times (expected 1) in ' + filePath);
    process.exit(1);
  }

  content = content.replace(oldStr, newStr);
  fsx.writeFileSync(full, content, 'utf8');
  console.log('✅ APPLIED: ' + label);
}

function mustCreate(filePath, content, label) {
  const full = path.resolve(__dirname, filePath);
  if (fsx.existsSync(full)) {
    console.log('⏭️  SKIP (already exists): ' + label);
    return;
  }
  fsx.mkdirSync(path.dirname(full), { recursive: true });
  fsx.writeFileSync(full, content, 'utf8');
  console.log('✅ CREATED: ' + label);
}

mustReplace(
  'backend/database/db.js',
  "    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_amount NUMERIC(12,2) NOT NULL DEFAULT 0`,\n    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_reason VARCHAR(255)`\n\n  ];",
  "    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_amount NUMERIC(12,2) NOT NULL DEFAULT 0`,\n    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_reason VARCHAR(255)`,\n\n    `CREATE TABLE IF NOT EXISTS stock_movements (\n      id                SERIAL PRIMARY KEY,\n      organisation_id   INTEGER REFERENCES organisations(id),\n      pharmacy_id       INTEGER NOT NULL REFERENCES pharmacies(id) ON DELETE CASCADE,\n      warehouse_id      INTEGER REFERENCES warehouses(id),\n      drug_id           INTEGER REFERENCES drugs(id),\n      batch_id          INTEGER REFERENCES drug_batches(id),\n      movement_type     VARCHAR(30) NOT NULL,\n      reference_type    VARCHAR(30),\n      reference_id      INTEGER,\n      quantity_in       INTEGER NOT NULL DEFAULT 0,\n      quantity_out      INTEGER NOT NULL DEFAULT 0,\n      balance_after     INTEGER,\n      unit_cost         NUMERIC(12,2),\n      user_id           INTEGER REFERENCES users(id),\n      device_id         VARCHAR(100),\n      reason            TEXT,\n      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()\n    )`,\n    `CREATE INDEX IF NOT EXISTS idx_stock_movements_pharmacy_drug ON stock_movements(pharmacy_id, drug_id, created_at)`,\n    `CREATE INDEX IF NOT EXISTS idx_stock_movements_batch ON stock_movements(batch_id)`,\n    `CREATE INDEX IF NOT EXISTS idx_stock_movements_reference ON stock_movements(reference_type, reference_id)`,\n\n    `CREATE TABLE IF NOT EXISTS sale_item_batch_allocations (\n      id            SERIAL PRIMARY KEY,\n      sale_item_id  INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,\n      batch_id      INTEGER REFERENCES drug_batches(id),\n      quantity      INTEGER NOT NULL,\n      unit_cost     NUMERIC(12,2) NOT NULL DEFAULT 0,\n      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()\n    )`,\n    `CREATE INDEX IF NOT EXISTS idx_batch_allocations_sale_item ON sale_item_batch_allocations(sale_item_id)`,\n\n    `ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS total_cost NUMERIC(12,2) NOT NULL DEFAULT 0`\n\n  ];",
  'db.js — stock_movements + sale_item_batch_allocations + sale_items.total_cost'
);

mustCreate(
  'backend/inventory/fefo.js',
  "'use strict';\n\nasync function allocateFefo(client, { drugId, pharmacyId, quantity }) {\n  let remaining = quantity;\n  const allocations = [];\n\n  if (!drugId || !quantity || quantity <= 0) {\n    return { allocations, allocatedQty: 0, unallocatedQty: quantity || 0 };\n  }\n\n  const { rows: batches } = await client.query(\n    `SELECT id, batch_number, quantity, cost_price\n       FROM drug_batches\n      WHERE drug_id = $1 AND pharmacy_id = $2 AND quantity > 0\n        AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)\n      ORDER BY expiry_date ASC NULLS LAST, id ASC\n      FOR UPDATE`,\n    [drugId, pharmacyId]\n  );\n\n  for (const batch of batches) {\n    if (remaining <= 0) break;\n    const take = Math.min(remaining, batch.quantity);\n    if (take <= 0) continue;\n\n    await client.query(\n      `UPDATE drug_batches SET quantity = quantity - $1 WHERE id = $2`,\n      [take, batch.id]\n    );\n\n    allocations.push({\n      batch_id: batch.id,\n      batch_number: batch.batch_number,\n      quantity: take,\n      unit_cost: parseFloat(batch.cost_price) || 0,\n    });\n    remaining -= take;\n  }\n\n  return {\n    allocations,\n    allocatedQty: quantity - remaining,\n    unallocatedQty: remaining,\n  };\n}\n\nasync function reverseAllocations(client, allocations) {\n  for (const alloc of allocations) {\n    if (!alloc.batch_id) continue;\n    await client.query(\n      `UPDATE drug_batches SET quantity = quantity + $1 WHERE id = $2`,\n      [alloc.quantity, alloc.batch_id]\n    );\n  }\n}\n\nmodule.exports = { allocateFefo, reverseAllocations };\n",
  'backend/inventory/fefo.js'
);

mustReplace(
  'backend/routes/sales.js',
  "'use strict';\nconst err = require('./_err');",
  "'use strict';\nconst err = require('./_err');\nconst { allocateFefo, reverseAllocations } = require('../inventory/fefo');",
  'sales.js — require fefo allocator'
);

mustReplace(
  'backend/routes/sales.js',
  "        await client.query(\n          `INSERT INTO sale_items (sale_id,drug_id,drug_name,quantity,unit_price,total_price,tax_type,tax_amount,unit_label,manual_addon_amount,manual_addon_reason)\n           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,\n          [sale.id, item.drug_id || null, item.drug_name,\n           item.quantity, effectiveUnitPrice, lineTotal, taxType, taxAmount, unitLabel,\n           addonAmount, addonAmount > 0 ? addonReason : null]\n        );\n        if (item.drug_id) {\n          await client.query(\n            `UPDATE drugs SET quantity=GREATEST(0,quantity-$1),updated_at=NOW()\n             WHERE id=$2 AND pharmacy_id=$3`,\n            [item.quantity, item.drug_id, pharmacyId]\n          );\n        }\n      }",
  "        const siRes = await client.query(\n          `INSERT INTO sale_items (sale_id,drug_id,drug_name,quantity,unit_price,total_price,tax_type,tax_amount,unit_label,manual_addon_amount,manual_addon_reason)\n           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,\n          [sale.id, item.drug_id || null, item.drug_name,\n           item.quantity, effectiveUnitPrice, lineTotal, taxType, taxAmount, unitLabel,\n           addonAmount, addonAmount > 0 ? addonReason : null]\n        );\n        const saleItemId = siRes.rows[0].id;\n\n        if (item.drug_id) {\n          const drugRes = await client.query(\n            `SELECT cost_price FROM drugs WHERE id=$1 AND pharmacy_id=$2`,\n            [item.drug_id, pharmacyId]\n          );\n          const fallbackCost = parseFloat(drugRes.rows[0]?.cost_price || 0);\n\n          const { allocations, unallocatedQty } = await allocateFefo(client, {\n            drugId: item.drug_id, pharmacyId, quantity: item.quantity,\n          });\n\n          let lineCost = 0;\n          for (const alloc of allocations) {\n            lineCost += alloc.quantity * alloc.unit_cost;\n            await client.query(\n              `INSERT INTO sale_item_batch_allocations (sale_item_id,batch_id,quantity,unit_cost)\n               VALUES ($1,$2,$3,$4)`,\n              [saleItemId, alloc.batch_id, alloc.quantity, alloc.unit_cost]\n            );\n            await client.query(\n              `INSERT INTO stock_movements\n                 (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,\n                  quantity_out,unit_cost,user_id,reason)\n               VALUES ($1,$2,$3,'SALE','sale',$4,$5,$6,$7,$8)`,\n              [pharmacyId, item.drug_id, alloc.batch_id, sale.id,\n               alloc.quantity, alloc.unit_cost, userId || null, `Sale ${receiptNum}`]\n            );\n          }\n          if (unallocatedQty > 0) {\n            lineCost += unallocatedQty * fallbackCost;\n            await client.query(\n              `INSERT INTO stock_movements\n                 (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,\n                  quantity_out,unit_cost,user_id,reason)\n               VALUES ($1,$2,NULL,'SALE','sale',$3,$4,$5,$6,$7)`,\n              [pharmacyId, item.drug_id, sale.id, unallocatedQty, fallbackCost,\n               userId || null, `Sale ${receiptNum} (untracked stock — no batch on record)`]\n            );\n          }\n\n          await client.query(`UPDATE sale_items SET total_cost=$1 WHERE id=$2`, [lineCost, saleItemId]);\n\n          await client.query(\n            `UPDATE drugs SET quantity=GREATEST(0,quantity-$1),updated_at=NOW()\n             WHERE id=$2 AND pharmacy_id=$3`,\n            [item.quantity, item.drug_id, pharmacyId]\n          );\n        }\n      }",
  'sales.js — FEFO allocation on sale creation'
);

mustReplace(
  'backend/routes/sales.js',
  "      // Restore stock for every item on the voided sale\n      const itemsRes = await client.query(`SELECT * FROM sale_items WHERE sale_id=$1`, [before.id]);\n      for (const item of itemsRes.rows) {\n        if (item.drug_id) {\n          await client.query(\n            `UPDATE drugs SET quantity=quantity+$1, updated_at=NOW() WHERE id=$2 AND pharmacy_id=$3`,\n            [item.quantity, item.drug_id, pharmacyId]\n          );\n        }\n      }",
  "      // Restore stock for every item on the voided sale\n      const itemsRes = await client.query(`SELECT * FROM sale_items WHERE sale_id=$1`, [before.id]);\n      for (const item of itemsRes.rows) {\n        if (item.drug_id) {\n          const allocRes = await client.query(\n            `SELECT batch_id, quantity, unit_cost FROM sale_item_batch_allocations WHERE sale_item_id=$1`,\n            [item.id]\n          );\n          if (allocRes.rows.length) {\n            await reverseAllocations(client, allocRes.rows);\n            for (const alloc of allocRes.rows) {\n              await client.query(\n                `INSERT INTO stock_movements\n                   (pharmacy_id,drug_id,batch_id,movement_type,reference_type,reference_id,\n                    quantity_in,unit_cost,user_id,reason)\n                 VALUES ($1,$2,$3,'SALE_VOID','sale',$4,$5,$6,$7,$8)`,\n                [pharmacyId, item.drug_id, alloc.batch_id, before.id,\n                 alloc.quantity, alloc.unit_cost, userId || null, `Void: ${reason.trim()}`]\n              );\n            }\n          }\n\n          await client.query(\n            `UPDATE drugs SET quantity=quantity+$1, updated_at=NOW() WHERE id=$2 AND pharmacy_id=$3`,\n            [item.quantity, item.drug_id, pharmacyId]\n          );\n        }\n      }",
  'sales.js — reverse batch allocations on void'
);

console.log('\n🎉 Patch complete. Review with: git diff --stat');
