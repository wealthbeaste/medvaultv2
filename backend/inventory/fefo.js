'use strict';

async function allocateFefo(client, { drugId, pharmacyId, quantity }) {
  let remaining = quantity;
  const allocations = [];

  if (!drugId || !quantity || quantity <= 0) {
    return { allocations, allocatedQty: 0, unallocatedQty: quantity || 0 };
  }

  const { rows: batches } = await client.query(
    `SELECT id, batch_number, quantity, cost_price
       FROM drug_batches
      WHERE drug_id = $1 AND pharmacy_id = $2 AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
      ORDER BY expiry_date ASC NULLS LAST, id ASC
      FOR UPDATE`,
    [drugId, pharmacyId]
  );

  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, batch.quantity);
    if (take <= 0) continue;

    await client.query(
      `UPDATE drug_batches SET quantity = quantity - $1 WHERE id = $2`,
      [take, batch.id]
    );

    allocations.push({
      batch_id: batch.id,
      batch_number: batch.batch_number,
      quantity: take,
      unit_cost: parseFloat(batch.cost_price) || 0,
    });
    remaining -= take;
  }

  return {
    allocations,
    allocatedQty: quantity - remaining,
    unallocatedQty: remaining,
  };
}

async function reverseAllocations(client, allocations) {
  for (const alloc of allocations) {
    if (!alloc.batch_id) continue;
    await client.query(
      `UPDATE drug_batches SET quantity = quantity + $1 WHERE id = $2`,
      [alloc.quantity, alloc.batch_id]
    );
  }
}

module.exports = { allocateFefo, reverseAllocations };
