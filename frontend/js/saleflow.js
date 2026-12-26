// Step-by-step sale screen: customer, then products (packs and pieces), then payment.
// It rearranges the existing sale form, so the saving and receipt code is unchanged.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = v => 'UGX ' + Math.round(Number(v)).toLocaleString();
  const drugs = () => (allDrugs && allDrugs.length ? allDrugs : MedVaultOffline.getDrugs()) || [];
  const drugById = id => drugs().find(d => String(d.id) === String(id));
  const priceOf = d => window.agreedPrice ? agreedPrice(d.id, Number(d.unit_price) || 0) : Number(d.unit_price) || 0;
  const expired = d => d.expiry_date && String(d.expiry_date).slice(0, 10) < new Date().toLocaleDateString('en-CA');

  const scroll = document.querySelector('#page-sales .sale-scroll');
  const footer = document.querySelector('#page-sales .sale-footer');
  if (!scroll || !footer) return;

  document.head.insertAdjacentHTML('beforeend', `<style>
    .sf-back{position:fixed;inset:0;z-index:95;background:var(--bg);display:none;flex-direction:column}
    .sf-back.open{display:flex}
    .sf-head{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid var(--border);font-weight:800;color:var(--text)}
    .sf-x{background:none;border:1px solid var(--border);border-radius:8px;color:var(--text);padding:6px 12px;font-size:16px;cursor:pointer}
    .sf-body{flex:1;overflow-y:auto;padding:14px 16px;max-width:560px;width:100%;box-sizing:border-box;margin:0 auto;color:var(--text)}
    .sf-input{width:100%;box-sizing:border-box;padding:12px;border-radius:9px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:16px}
    .sf-row{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:12px 4px;border-bottom:1px solid var(--border);cursor:pointer}
    .sf-sub{font-size:12px;color:var(--muted);margin-top:2px}
    .sf-btn{padding:13px;border-radius:10px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-weight:800;font-size:14px;cursor:pointer}
    .sf-main{width:100%;background:var(--accent);border-color:var(--accent);color:#000;margin-top:10px}
    .sf-lbl{display:block;font-size:12px;color:var(--muted);margin:12px 0 4px}
    .sf-read{padding:12px;border-radius:9px;background:var(--s2);font-weight:800;text-align:right}
    #page-sales .citem .cinm,#page-sales .citem .qnum{cursor:pointer}
  </style>`);

  // ── Layout ───────────────────────────────────────────────
  const top = document.createElement('div');
  top.innerHTML = `
    <div style="display:flex;gap:8px;margin-bottom:8px">
      <button type="button" class="sf-btn" style="flex:1" id="sfCustBtn">🔍 Customer</button>
      <button type="button" class="sf-btn" id="sfNewBtn">+ New</button>
      <button type="button" class="sf-btn" id="sfEditBtn" style="display:none">✏️ Edit</button>
    </div>
    <div id="sfChip" style="display:none;justify-content:space-between;align-items:center;background:var(--s2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:8px">
      <div><div id="sfName" style="font-weight:800"></div><div id="sfMeta" class="sf-sub"></div></div>
      <button type="button" class="sf-x" id="sfClear">✕</button>
    </div>`;
  const add = document.createElement('button');
  add.type = 'button'; add.id = 'sfAdd'; add.className = 'sf-btn'; add.textContent = '➕ Add Product';
  add.style.cssText = 'width:100%;background:#2f7cf6;border-color:#2f7cf6;color:#fff;margin:8px 0 12px';
  const pay = document.createElement('button');
  pay.type = 'button'; pay.id = 'sfPay'; pay.className = 'sf-btn sf-main'; pay.disabled = true;

  // Hide the old inline fields; they still hold the values that get saved.
  const hide = el => { if (el) el.style.display = 'none'; };
  hide($('custFind').closest('.dsrch').parentElement);
  hide($('custNm').closest('.two-inp'));
  hide($('drugSrch').closest('.dsrch'));
  const partnerRow = $('partnerRow'), box = $('partnerBox');
  partnerRow.style.position = 'absolute'; partnerRow.style.left = '-9999px';
  scroll.prepend(top);
  top.after(box, $('custClassTag'), $('loyaltyWidget'), $('creditWidget'), add);
  scroll.querySelectorAll('.clbl').forEach(el => el.after($('cartEl')));
  scroll.after(pay);

  // Keep the day's figures, but below the sale.
  const stats = document.querySelector('#page-sales .stats-grid');
  if (stats && window.innerWidth < 800) $('page-sales').appendChild(stats);

  // ── Sheets ───────────────────────────────────────────────
  function sheet(id, title) {
    const el = document.createElement('div');
    el.id = id; el.className = 'sf-back';
    el.innerHTML = `<div class="sf-head"><span class="sf-title">${title}</span><button type="button" class="sf-x">✕</button></div><div class="sf-body"></div>`;
    document.body.appendChild(el);
    el.querySelector('.sf-x').onclick = () => el.classList.remove('open');
    return { el, body: el.querySelector('.sf-body'), title: t => el.querySelector('.sf-title').textContent = t,
             open: () => el.classList.add('open'), close: () => el.classList.remove('open') };
  }
  const custSheet = sheet('sfCustSheet', 'Select a customer');
  const prodSheet = sheet('sfProdSheet', 'Products');
  const qtySheet = sheet('sfQtySheet', 'Quantity');
  const paySheet = sheet('sfPaySheet', 'Payment');
  paySheet.body.appendChild(footer);

  // ── Customer ─────────────────────────────────────────────
  let picked = null;   // the saved customer chosen for this sale

  function clearBalances() {
    if (typeof hideLoyaltyWidget === 'function') hideLoyaltyWidget();
    if (typeof hideCreditWidget === 'function') hideCreditWidget();
  }
  function clearCustomer() {
    picked = null;
    $('custNm').value = ''; $('custPh').value = ''; resetCustomerPick(); clearBalances();
    if ($('partnerSel').value) { $('partnerSel').value = ''; $('partnerOrder').value = ''; onPartnerChange(); }
    refreshChip();
  }
  async function refreshChip() {
    const partner = window.currentPartner && currentPartner();
    const name = $('custNm').value.trim(), phone = $('custPh').value.trim();
    if (picked && picked.name !== name) picked = null;
    $('sfChip').style.display = partner || name ? 'flex' : 'none';
    $('sfEditBtn').style.display = !partner && picked && picked.id ? '' : 'none';
    $('sfName').textContent = partner ? partner.name + ' clients' : name;
    $('sfMeta').textContent = partner ? 'Partner pays later' : phone;
    if (!partner) return;
    // Owner and manager can see what the partner owes.
    try {
      const res = await fetch(MedVaultOffline.API_BASE + `/api/partners/${partner.id}/statement`,
        { headers: { Authorization: 'Bearer ' + localStorage.getItem('mv_token') } });
      const data = res.ok ? await res.json() : null;
      if (data && window.currentPartner()?.id === partner.id) $('sfMeta').textContent = 'Outstanding balance: ' + ugx(data.owed_now);
    } catch (e) {}
  }
  function choose(c) {
    clearCustomer(); picked = c; custSheet.close();
    pickSaleCustomer(c);
    refreshChip();
  }
  function choosePartner(id) {
    clearCustomer(); custSheet.close();
    $('partnerSel').value = id; onPartnerChange(); refreshChip();
  }
  function openCustomers() {
    custSheet.title('Select a customer');
    custSheet.body.innerHTML = `<input class="sf-input" id="sfCustQ" autocomplete="off" placeholder="Search name or phone"><div id="sfCustList"></div>`;
    const draw = () => {
      const q = $('sfCustQ').value.trim().toLowerCase();
      const partners = [...$('partnerSel').options].filter(o => o.value && o.text.toLowerCase().includes(q));
      const found = MedVaultOffline.getCustomers()
        .filter(c => !q || (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q)).slice(0, 50);
      $('sfCustList').innerHTML =
        partners.map(o => `<div class="sf-row" data-partner="${esc(o.value)}"><b>🤝 ${esc(o.text)}</b><span class="sf-sub">Pays later</span></div>`).join('') +
        found.map((c, i) => `<div class="sf-row" data-i="${i}"><div><b>${esc(c.name)}</b><div class="sf-sub">${esc(c.phone || '')}</div></div><span class="sf-sub">${esc(CUSTOMER_CLASSES[c.customer_class] || 'Retail')}</span></div>`).join('') +
        (q ? `<div class="sf-row" data-typed="1">Use “${esc($('sfCustQ').value.trim())}” without saving</div>` : '');
      $('sfCustList').onclick = e => {
        const row = e.target.closest('.sf-row');
        if (!row) return;
        if (row.dataset.partner) choosePartner(row.dataset.partner);
        else if (row.dataset.typed) { const typed = $('sfCustQ').value.trim(); clearCustomer(); $('custNm').value = typed; custSheet.close(); refreshChip(); }
        else choose(found[Number(row.dataset.i)]);
      };
    };
    $('sfCustQ').oninput = draw;
    draw(); custSheet.open(); $('sfCustQ').focus();
  }
  function editCustomer() {
    const c = picked;
    custSheet.title('Edit customer');
    custSheet.body.innerHTML = `<label class="sf-lbl">Name</label><input class="sf-input" id="sfEName" value="${esc(c.name)}">
      <label class="sf-lbl">Phone</label><input class="sf-input" id="sfEPhone" value="${esc(c.phone || '')}">
      <label class="sf-lbl">Class</label><select class="sf-input" id="sfEClass">${Object.entries(CUSTOMER_CLASSES).map(([k, v]) => `<option value="${k}" ${k === (c.customer_class || 'retail') ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <button type="button" class="sf-btn sf-main" id="sfESave">Save</button>`;
    $('sfESave').onclick = async () => {
      const body = { name: $('sfEName').value.trim(), phone: $('sfEPhone').value.trim(), email: c.email, notes: c.notes, customer_class: $('sfEClass').value };
      if (!body.name) return showToast('Name is required', 'warn');
      try {
        const res = await fetch(MedVaultOffline.API_BASE + '/api/customers/' + c.id, { method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('mv_token') }, body: JSON.stringify(body) });
        if (!res.ok) throw new Error();
        await MedVaultOffline.pullFromServer(localStorage.getItem('mv_token'));
        showToast('✅ Customer saved'); choose({ ...c, ...body });
      } catch (e) { showToast('❌ Not saved. Editing needs internet.', 'warn'); }
    };
    custSheet.open();
  }

  // ── Products ─────────────────────────────────────────────
  function openProducts() {
    prodSheet.body.innerHTML = `<input class="sf-input" id="sfProdQ" autocomplete="off" placeholder="Search name, generic or barcode"><div id="sfProdList"></div>`;
    const draw = () => {
      const q = $('sfProdQ').value.trim().toLowerCase();
      const found = drugs().filter(d => !q || [d.name, d.generic_name, d.barcode].some(v => String(v || '').toLowerCase().includes(q)))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      $('sfProdList').innerHTML = found.slice(0, 60).map(d => `<div class="sf-row" data-id="${esc(d.id)}">
          <div><b>${esc(d.name)}</b><div class="sf-sub">${d.generic_name ? esc(d.generic_name) + ' · ' : ''}${Number(d.quantity) || 0} in stock${expired(d) ? ' · <span style="color:var(--danger)">EXPIRED</span>' : ''}</div></div>
          <b style="white-space:nowrap">${ugx(priceOf(d))}</b></div>`).join('') || '<div class="sf-sub" style="padding:16px">No matching products.</div>';
      if (found.length > 60) $('sfProdList').insertAdjacentHTML('beforeend', '<div class="sf-sub" style="padding:12px">Type more to narrow the list.</div>');
    };
    $('sfProdQ').oninput = draw;
    $('sfProdList').onclick = e => { const row = e.target.closest('[data-id]'); if (row) openQuantity(row.dataset.id); };
    draw(); prodSheet.open(); $('sfProdQ').focus();
  }

  // Adding from the product list adds to the line; tapping a cart line changes it.
  function openQuantity(id, editing) {
    const d = drugById(id);
    const line = cart.find(c => String(c.drug_id) === String(id));
    if (!d) return showToast('Product not found on this phone', 'warn');
    const size = Math.max(1, parseInt(d.pack_size) || 1), now = editing && line ? line.quantity : 0;
    const price = priceOf(d), extra = Number(line?.addon_amount) || 0;
    qtySheet.title(d.name);
    qtySheet.body.innerHTML = `
      <div class="sf-sub">${[d.generic_name, d.batch_number && 'Batch ' + d.batch_number, d.expiry_date && 'Expires ' + String(d.expiry_date).slice(0, 10), (Number(d.quantity) || 0) + ' in stock'].filter(Boolean).map(esc).join(' · ')}</div>
      ${expired(d) ? '<div style="color:var(--danger);font-weight:800;margin-top:6px">⚠️ This stock shows as expired. Check the pack.</div>' : ''}
      <div style="${size > 1 ? '' : 'display:none'}"><label class="sf-lbl">Packs (${size} in a pack)</label>
        <input class="sf-input" id="sfPacks" type="number" inputmode="numeric" min="0" value="${size > 1 && now ? Math.floor(now / size) : ''}" placeholder="0"></div>
      <label class="sf-lbl">Pieces (${esc(d.unit_label || 'unit')})</label>
      <input class="sf-input" id="sfPieces" type="number" inputmode="numeric" min="0" value="${now ? (size > 1 ? now % size : now) : ''}" placeholder="0">
      <label class="sf-lbl">Total pieces</label><div class="sf-read" id="sfTotal">0</div>
      <label class="sf-lbl">Price per piece</label><div class="sf-read">${ugx(price + extra)}</div>
      <label class="sf-lbl">Value</label><div class="sf-read" id="sfValue" style="font-size:20px">UGX 0</div>
      <div id="sfWarn" style="color:var(--warn,#ffb020);font-size:13px;margin-top:8px"></div>
      <button type="button" class="sf-btn sf-main" id="sfQtyAdd">${editing ? 'Update' : 'ADD'}</button>`;
    const count = v => Math.max(0, parseInt(v) || 0);
    const total = () => (size > 1 ? count($('sfPacks').value) * size : 0) + count($('sfPieces').value);
    const draw = () => {
      const n = total(), all = n + (editing ? 0 : line?.quantity || 0);
      $('sfTotal').textContent = n;
      $('sfValue').textContent = ugx(n * (price + extra));
      $('sfWarn').textContent = all > (Number(d.quantity) || 0) ? `Only ${Number(d.quantity) || 0} recorded in stock.` : '';
      $('sfQtyAdd').disabled = !n;
    };
    qtySheet.body.oninput = draw;
    $('sfQtyAdd').onclick = () => {
      const n = total();
      if (!n) return;
      if (!line) addToCart(d.id);
      const target = cart.find(c => String(c.drug_id) === String(d.id));
      if (!target) return;
      target.quantity = !line || editing ? n : target.quantity + n;
      renderCart(); updTotals(); qtySheet.close(); prodSheet.close();
      showToast(`✅ ${editing ? 'Updated to' : 'Added'} ${n} ${n === 1 ? 'piece' : 'pieces'}`);
    };
    draw(); qtySheet.open(); $(size > 1 ? 'sfPacks' : 'sfPieces').focus();
  }
  window.editCartLine = i => openQuantity(cart[i].drug_id, true);

  // ── Payment ──────────────────────────────────────────────
  function refreshPay() {
    const empty = !cart.length;
    pay.disabled = empty;
    pay.textContent = empty ? 'Payment' : 'Payment · ' + $('tTot').textContent.trim();
    if (empty) paySheet.close();
  }
  pay.onclick = () => {
    if (window.currentPartner && currentPartner() && !$('partnerOrder').value.trim()) {
      showToast('⚠️ Enter the partner order number', 'warn'); $('partnerOrder').focus(); return;
    }
    updTotals(); paySheet.open();
  };
  new MutationObserver(refreshPay).observe($('tTot'), { childList: true, characterData: true, subtree: true });
  new MutationObserver(() => { refreshPay(); setTimeout(refreshChip, 0); })
    .observe($('cartCount'), { childList: true, characterData: true, subtree: true });

  $('sfCustBtn').onclick = openCustomers;
  $('sfNewBtn').onclick = () => { clearCustomer(); newSaleCustomer(); };
  $('sfEditBtn').onclick = editCustomer;
  $('sfClear').onclick = clearCustomer;
  add.onclick = openProducts;

  // A customer saved through "+ New" is picked by the existing code.
  new MutationObserver(() => {
    const name = $('custNm').value.trim();
    picked = MedVaultOffline.getCustomers().find(c => c.name === name && (c.phone || '') === $('custPh').value.trim()) || picked;
    refreshChip();
  }).observe($('custClassTag'), { childList: true, attributes: true, attributeFilter: ['style'] });
  refreshPay();
})();
