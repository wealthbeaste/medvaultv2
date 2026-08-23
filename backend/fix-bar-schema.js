const fs = require('fs');
const path = './database/db.js';

let src = fs.readFileSync(path, 'utf8');
let changed = 0;

// seat_label — needed for the split-by-seat feature
const seatAnchor = "`ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS menu_item_id INTEGER REFERENCES bar_menu_items(id) ON DELETE SET NULL`,";
if (src.includes(seatAnchor) && !src.includes('seat_label')) {
  src = src.replace(seatAnchor, seatAnchor + "\n    `ALTER TABLE bar_order_items ADD COLUMN IF NOT EXISTS seat_label VARCHAR(50)`,");
  changed++;
  console.log('Added seat_label column');
} else {
  console.log('seat_label: anchor not found or already present - skipped, check manually');
}

// tip_amount — needed for the tip support on payments
const tipAnchor = "`ALTER TABLE bar_orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30)`,";
if (src.includes(tipAnchor) && !src.includes('tip_amount')) {
  src = src.replace(tipAnchor, tipAnchor + "\n    `ALTER TABLE bar_payments ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(14,2) NOT NULL DEFAULT 0`,");
  changed++;
  console.log('Added tip_amount column');
} else {
  console.log('tip_amount: anchor not found or already present - skipped, check manually');
}

if (changed > 0) {
  fs.writeFileSync(path, src);
  console.log(`Done - ${changed} column(s) added.`);
} else {
  console.log('No changes made.');
}
