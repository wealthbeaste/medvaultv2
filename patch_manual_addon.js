'use strict';
/**
 * Patch: manual flat price add-on (+reason) for the pharmacy POS.
 *
 * Adds:
 *  - sale_items.manual_addon_amount / manual_addon_reason columns
 *  - backend: accepts addon_amount + addon_reason per cart item,
 *    folds addon into unit_price/total_price, requires a reason
 *    whenever addon_amount > 0
 *  - frontend: "+ Add amount" control per cart line, prompts for
 *    reason, shows it in the cart line
 *
 * Run from repo root:  node patch_manual_addon.js
 * Safe to re-run — every edit is guarded and skipped if already applied.
 */

const fs = require('fs');
const path = require('path');

function mustReplace(filePath, oldStr, newStr, label) {
  const full = path.resolve(__dirname, filePath);
  let content = fs.readFileSync(full, 'utf8');

  if (content.includes(newStr)) {
    console.log(`⏭️  SKIP (already applied): ${label}`);
    return;
  }

  const count = content.split(oldStr).length - 1;
  if (count !== 1) {
    console.error(`❌ ABORT: anchor for "${label}" found ${count} times (expected 1) in ${filePath}`);
    process.exit(1);
  }

  content = content.replace(oldStr, newStr);
  fs.writeFileSync(full, content, 'utf8');
  console.log(`✅ APPLIED: ${label}`);
}

// ────────────────────────────────────────────────────────────
// 1. DB — add columns to sale_items
// ────────────────────────────────────────────────────────────
mustReplace(
  'backend/database/db.js',
  `    \`ALTER TABLE whatsapp_sends ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id)\`,
    \`CREATE INDEX IF NOT EXISTS idx_whatsapp_sends_customer ON whatsapp_sends(customer_id, type, sent_at)\`

  ];`,
  `    \`ALTER TABLE whatsapp_sends ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id)\`,
    \`CREATE INDEX IF NOT EXISTS idx_whatsapp_sends_customer ON whatsapp_sends(customer_id, type, sent_at)\`,

    // ── Manual price add-on (pharmacy POS) ──────────────────
    \`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_amount NUMERIC(12,2) NOT NULL DEFAULT 0\`,
    \`ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS manual_addon_reason VARCHAR(255)\`

  ];`,
  'db.js — sale_items.manual_addon_amount / manual_addon_reason columns'
);

// ────────────────────────────────────────────────────────────
// 2. Backend — fold addon into price, require reason, store it
// ────────────────────────────────────────────────────────────
mustReplace(
  'backend/routes/sales.js',
  `      let vatCollected = 0;
      for (const item of items) {
        const lineTotal = item.unit_price * item.quantity;`,
  `      let vatCollected = 0;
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
        const lineTotal = effectiveUnitPrice * item.quantity;`,
  'sales.js — compute addon amount + require reason'
);

mustReplace(
  'backend/routes/sales.js',
  `        await client.query(
          \`INSERT INTO sale_items (sale_id,drug_id,drug_name,quantity,unit_price,total_price,tax_type,tax_amount,unit_label)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)\`,
          [sale.id, item.drug_id || null, item.drug_name,
           item.quantity, item.unit_price, lineTotal, taxType, taxAmount, unitLabel]
        );`,
  `        await client.query(
          \`INSERT INTO sale_items (sale_id,drug_id,drug_name,quantity,unit_price,total_price,tax_type,tax_amount,unit_label,manual_addon_amount,manual_addon_reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)\`,
          [sale.id, item.drug_id || null, item.drug_name,
           item.quantity, effectiveUnitPrice, lineTotal, taxType, taxAmount, unitLabel,
           addonAmount, addonAmount > 0 ? addonReason : null]
        );`,
  'sales.js — store addon amount/reason, use effective unit price'
);

// tax calc below the insert referenced `lineTotal` off the old unit_price;
// it already recomputes from lineTotal so no further change needed there.

// ── GET /api/sales — surface the addon fields on receipts/history ──
mustReplace(
  'backend/routes/sales.js',
  `          \`SELECT s.*,json_agg(json_build_object('drug_name',si.drug_name,'quantity',si.quantity,'unit_price',si.unit_price,'total_price',si.total_price,'tax_type',si.tax_type,'tax_amount',si.tax_amount,'unit_label',si.unit_label)) as items`,
  `          \`SELECT s.*,json_agg(json_build_object('drug_name',si.drug_name,'quantity',si.quantity,'unit_price',si.unit_price,'total_price',si.total_price,'tax_type',si.tax_type,'tax_amount',si.tax_amount,'unit_label',si.unit_label,'manual_addon_amount',si.manual_addon_amount,'manual_addon_reason',si.manual_addon_reason)) as items`,
  'sales.js — include addon fields in GET /api/sales'
);

// ────────────────────────────────────────────────────────────
// 3. Frontend — cart UI: "+ Add amount" control per line
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  else cart.push({
    drug_id: id, drug_name: d.name, unit_price: d.unit_price, quantity: 1,
    batch_number: d.batch_number || null, expiry_date: d.expiry_date || null,
    tax_type: d.tax_type || 'zero_rated', unit_label: d.unit_label || 'unit',
  });`,
  `  else cart.push({
    drug_id: id, drug_name: d.name, unit_price: d.unit_price, quantity: 1,
    batch_number: d.batch_number || null, expiry_date: d.expiry_date || null,
    tax_type: d.tax_type || 'zero_rated', unit_label: d.unit_label || 'unit',
    addon_amount: 0, addon_reason: '',
  });`,
  'app.html — cart items carry addon_amount/addon_reason'
);

mustReplace(
  'frontend/app.html',
  `function renderCart() {
  const el = document.getElementById('cartEl');
  document.getElementById('cartCount').textContent = cart.reduce((s,c)=>s+c.quantity,0);
  if (!cart.length) { el.innerHTML='<div class="cempty">💊 No items. Search above to add drugs.</div>'; document.getElementById('chargeBtn').disabled=true; const db=document.getElementById('dispatchBtn'); if(db) db.disabled=true; return; }
  el.innerHTML = cart.map((c,i) => {
    const meta = [];
    if (c.batch_number) meta.push(\`Batch \${c.batch_number}\`);
    if (c.expiry_date) {
      const days = Math.ceil((new Date(c.expiry_date) - new Date()) / 86400000);
      const soon = days <= 30;
      meta.push(\`<span style="\${soon ? 'color:var(--danger);font-weight:600' : ''}">Exp \${new Date(c.expiry_date).toLocaleDateString('en-UG',{month:'short',year:'numeric'})}</span>\`);
    }
    const taxLabel = { vatable: 'VATABLE', zero_rated: 'ZERO-RATED', exempt: 'EXEMPT' }[c.tax_type] || 'ZERO-RATED';
    meta.push(\`<span style="opacity:0.7">\${taxLabel}</span>\`);
    return \`<div class="citem">
    <div><div class="cinm">\${c.drug_name}</div><div class="ciup">UGX \${parseInt(c.unit_price).toLocaleString()} per \${c.unit_label||'unit'}\${meta.length ? ' · ' + meta.join(' · ') : ''}</div></div>
    <div class="qctrl"><button class="qbtn" onclick="cq(\${i},-1)">−</button><div class="qnum">\${c.quantity}</div><button class="qbtn" onclick="cq(\${i},1)">+</button></div>
    <div class="citot">UGX \${(c.unit_price*c.quantity).toLocaleString()}</div>
    <div class="cirm" onclick="cr(\${i})">✕</div>
  </div>\`;
  }).join('');
  document.getElementById('chargeBtn').disabled = false;
  const _db=document.getElementById('dispatchBtn'); if(_db) _db.disabled=false;
}`,
  `function renderCart() {
  const el = document.getElementById('cartEl');
  document.getElementById('cartCount').textContent = cart.reduce((s,c)=>s+c.quantity,0);
  if (!cart.length) { el.innerHTML='<div class="cempty">💊 No items. Search above to add drugs.</div>'; document.getElementById('chargeBtn').disabled=true; const db=document.getElementById('dispatchBtn'); if(db) db.disabled=true; return; }
  el.innerHTML = cart.map((c,i) => {
    const meta = [];
    if (c.batch_number) meta.push(\`Batch \${c.batch_number}\`);
    if (c.expiry_date) {
      const days = Math.ceil((new Date(c.expiry_date) - new Date()) / 86400000);
      const soon = days <= 30;
      meta.push(\`<span style="\${soon ? 'color:var(--danger);font-weight:600' : ''}">Exp \${new Date(c.expiry_date).toLocaleDateString('en-UG',{month:'short',year:'numeric'})}</span>\`);
    }
    const taxLabel = { vatable: 'VATABLE', zero_rated: 'ZERO-RATED', exempt: 'EXEMPT' }[c.tax_type] || 'ZERO-RATED';
    meta.push(\`<span style="opacity:0.7">\${taxLabel}</span>\`);
    const addonAmt = c.addon_amount || 0;
    const effPrice = c.unit_price + addonAmt;
    const addonLine = addonAmt > 0
      ? \`<div class="ciup" style="color:var(--accent)">+ UGX \${addonAmt.toLocaleString()} add-on\${c.addon_reason ? ' · ' + c.addon_reason : ''} <span onclick="editAddon(\${i})" style="text-decoration:underline;cursor:pointer">edit</span></div>\`
      : \`<div class="ciup" style="opacity:0.7;cursor:pointer" onclick="editAddon(\${i})">+ Add amount</div>\`;
    return \`<div class="citem">
    <div><div class="cinm">\${c.drug_name}</div><div class="ciup">UGX \${parseInt(c.unit_price).toLocaleString()} per \${c.unit_label||'unit'}\${meta.length ? ' · ' + meta.join(' · ') : ''}</div>\${addonLine}</div>
    <div class="qctrl"><button class="qbtn" onclick="cq(\${i},-1)">−</button><div class="qnum">\${c.quantity}</div><button class="qbtn" onclick="cq(\${i},1)">+</button></div>
    <div class="citot">UGX \${(effPrice*c.quantity).toLocaleString()}</div>
    <div class="cirm" onclick="cr(\${i})">✕</div>
  </div>\`;
  }).join('');
  document.getElementById('chargeBtn').disabled = false;
  const _db=document.getElementById('dispatchBtn'); if(_db) _db.disabled=false;
}
function editAddon(i) {
  const c = cart[i];
  const amtStr = prompt('Add-on amount (UGX), flat, added on top of UGX ' + parseInt(c.unit_price).toLocaleString() + ':', c.addon_amount || '');
  if (amtStr === null) return;
  const amt = parseFloat(amtStr) || 0;
  if (amt < 0) { showToast('Amount cannot be negative','warn'); return; }
  if (amt === 0) { c.addon_amount = 0; c.addon_reason = ''; renderCart(); updTotals(); return; }
  const reason = prompt('Reason for this add-on (required):', c.addon_reason || '');
  if (!reason || !reason.trim()) { showToast('A reason is required for a price add-on','warn'); return; }
  c.addon_amount = amt;
  c.addon_reason = reason.trim();
  renderCart(); updTotals();
}`,
  'app.html — render addon control on cart line + editAddon()'
);

mustReplace(
  'frontend/app.html',
  `function updTotals(){
  const sub=cart.reduce((s,c)=>s+c.unit_price*c.quantity,0);
  const disc=parseFloat(document.getElementById('discInp')?.value)||0;
  const da=Math.round(sub*disc/100);const tot=sub-da;
  document.getElementById('tSub').textContent='UGX '+sub.toLocaleString();
  document.getElementById('tDisc').textContent='- UGX '+da.toLocaleString();
  document.getElementById('tTot').textContent='UGX '+tot.toLocaleString();
}`,
  `function updTotals(){
  const sub=cart.reduce((s,c)=>s+(c.unit_price+(c.addon_amount||0))*c.quantity,0);
  const disc=parseFloat(document.getElementById('discInp')?.value)||0;
  const da=Math.round(sub*disc/100);const tot=sub-da;
  document.getElementById('tSub').textContent='UGX '+sub.toLocaleString();
  document.getElementById('tDisc').textContent='- UGX '+da.toLocaleString();
  document.getElementById('tTot').textContent='UGX '+tot.toLocaleString();
}`,
  'app.html — updTotals() includes addon amounts'
);

mustReplace(
  'frontend/app.html',
  `function completeSale() {
  if (!canRecordSale()) { showToast('⛔ Not allowed', 'warn'); return; }
  if (!cart.length) return;
  const sub  = cart.reduce((s,c)=>s+c.unit_price*c.quantity,0);`,
  `function completeSale() {
  if (!canRecordSale()) { showToast('⛔ Not allowed', 'warn'); return; }
  if (!cart.length) return;
  const sub  = cart.reduce((s,c)=>s+(c.unit_price+(c.addon_amount||0))*c.quantity,0);`,
  'app.html — completeSale() subtotal includes addon amounts'
);

mustReplace(
  'frontend/app.html',
  `  document.getElementById('rItems').innerHTML  = cart.map(c=>\`<div class="ri"><span>\${c.drug_name}</span><span style="text-align:center">\${fmtQty(c.quantity,c.unit_label)}</span><span style="text-align:right">UGX \${(c.unit_price*c.quantity).toLocaleString()}</span></div>\`).join('');
  document.getElementById('overlay').classList.add('open');`,
  `  document.getElementById('rItems').innerHTML  = cart.map(c=>\`<div class="ri"><span>\${c.drug_name}</span><span style="text-align:center">\${fmtQty(c.quantity,c.unit_label)}</span><span style="text-align:right">UGX \${((c.unit_price+(c.addon_amount||0))*c.quantity).toLocaleString()}</span></div>\`).join('');
  document.getElementById('overlay').classList.add('open');`,
  'app.html — receipt line total includes addon amount'
);

console.log('\n🎉 Manual price add-on patch complete.');
console.log('Next: restart the backend (Railway redeploy or local restart) so the new columns get created on boot.');
