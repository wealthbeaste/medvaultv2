// Purchases: record what was bought, see history, pay what is owed.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = v => 'UGX ' + Math.round(Number(v)).toLocaleString('en-US');
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Kampala' });
  const field = 'box-sizing:border-box;width:100%;padding:11px;border-radius:9px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:15px';
  const button = 'padding:11px 14px;border-radius:9px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-weight:800;font-size:14px;cursor:pointer';
  const primary = button + ';width:100%;background:var(--accent);color:#000;border:none';
  const STATUS = { paid: ['Paid', 'var(--success)'], partial: ['Part paid', 'var(--warn)'], unpaid: ['Not paid', 'var(--danger)'], not_recorded: ['Payment not recorded', 'var(--muted)'] };
  const METHODS = [['cash', 'Cash'], ['mtn_momo', 'MTN MoMo'], ['airtel_money', 'Airtel Money'], ['bank', 'Bank'], ['cheque', 'Cheque'], ['card', 'Card']];
  const methods = () => METHODS.map(m => `<option value="${m[0]}">${m[1]}</option>`).join('');
  const label = (name, html) => `<label style="display:block;margin-top:8px;font-size:12px;color:var(--muted);min-width:0;flex:1">${name}${html}</label>`;
  let sheet, products = [], suppliers = [], draft = null, filters = { from: '', to: '', supplier: '', product: '', status: '' };

  async function api(path, body) {
    const res = await fetch(MedVaultOffline.API_BASE + path, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('mv_token') }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.message || data.error || 'Could not load'); e.refused = res.status >= 400 && res.status < 500; throw e; }
    return data;
  }

  function show(title, html, back) {
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'puSheet';
      sheet.style.cssText = 'position:fixed;inset:0;z-index:95;background:var(--bg);color:var(--text);display:none;flex-direction:column';
      sheet.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border)">
        <button type="button" id="puBack" style="${button};padding:6px 12px">‹ Back</button><b id="puTitle"></b><button type="button" id="puClose" style="${button};padding:6px 12px">✕</button></div>
        <div id="puBody" style="flex:1;overflow-y:auto;padding:12px 16px 40px;max-width:640px;width:100%;margin:0 auto;box-sizing:border-box"></div>`;
      document.body.appendChild(sheet);
      $('puClose').onclick = () => { if (!draft || !draft.items.length || confirm('Close? The purchase is not saved yet.')) { draft = null; sheet.style.display = 'none'; } };
    }
    sheet.style.display = 'flex';
    $('puTitle').textContent = title;
    $('puBack').style.visibility = back ? 'visible' : 'hidden';
    $('puBack').onclick = back || null;
    $('puBody').innerHTML = html;
    $('puBody').scrollTop = 0;
  }

  window.openPurchases = function () {
    document.querySelector('.sidebar.open')?.classList.remove('open');
    draft = null;
    history();
  };

  // ── History ────────────────────────────────────────────────
  async function history() {
    show('Purchases', `<button type="button" id="puNew" style="${primary}">+ New purchase</button>
      <details style="margin-top:10px" ${Object.values(filters).some(Boolean) ? 'open' : ''}><summary style="cursor:pointer;font-weight:800">🔍 Filter</summary>
        <div style="display:flex;gap:8px">${label('From', `<input type="date" data-f="from" style="${field}">`)}${label('To', `<input type="date" data-f="to" style="${field}">`)}</div>
        ${label('Product', `<input data-f="product" style="${field}" placeholder="Product name">`)}
        ${label('Supplier', `<input data-f="supplier" style="${field}" placeholder="Supplier name">`)}
        ${label('Payment', `<select data-f="status" style="${field}"><option value="">All</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>`)}
      </details><div id="puList" style="margin-top:12px"></div>`);
    $('puNew').onclick = start;
    sheet.querySelectorAll('[data-f]').forEach(el => { el.value = filters[el.dataset.f]; el.onchange = () => { filters[el.dataset.f] = el.value.trim(); list(); }; });
    list();
  }

  async function list() {
    const box = $('puList');
    box.textContent = 'Loading…';
    try {
      const data = await api('/api/purchases?' + new URLSearchParams(Object.entries(filters).filter(e => e[1])));
      box.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:8px 0"><span>${data.totals.count} purchase(s) · <b>${ugx(data.totals.total)}</b></span>
        <span>You owe <b style="color:var(--danger)">${ugx(data.totals.owed)}</b></span></div>` + (data.purchases.map(p => `
        <div data-open="${Number(p.id)}" style="border-top:1px solid var(--border);padding:10px 0;cursor:pointer">
          <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.supplier)}</b><b style="white-space:nowrap">${ugx(p.total)}</b></div>
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--muted)"><span>${esc(p.date)} · ${esc(p.invoice_ref || p.number)}${p.has_file ? ' · 📎' : ''}</span>
            <span style="color:${STATUS[p.status][1]}">${STATUS[p.status][0]}</span></div>
          ${(p.lines || []).map(l => `<div style="font-size:12px">${esc(l.drug_name)}: ${Number(l.quantity)} × ${ugx(l.unit_cost)}</div>`).join('')}
        </div>`).join('') || '<div style="color:var(--muted)">No purchases found.</div>');
      box.onclick = e => { const row = e.target.closest('[data-open]'); if (row) detail(row.dataset.open); };
    } catch (e) { box.textContent = '❌ ' + e.message + '. History needs internet. You can still record a new purchase.'; }
  }

  // ── One purchase ───────────────────────────────────────────
  async function detail(id) {
    show('Purchase', 'Loading…', history);
    try {
      const { purchase: p, items, payments } = await api('/api/purchases/' + id);
      const owed = p.paid === null ? 0 : Number(p.total) - Number(p.paid);
      $('puBody').innerHTML = `<b style="font-size:17px">${esc(p.supplier)}</b>
        <div style="font-size:13px;color:var(--muted)">${esc(p.date)} · ${esc(p.number)}${p.invoice_ref ? ' · Invoice ' + esc(p.invoice_ref) : ''}<br>Recorded by ${esc(p.recorded_by || '—')}</div>
        ${items.map(i => `<div style="border-top:1px solid var(--border);padding:9px 0;margin-top:6px">
          <div style="display:flex;justify-content:space-between;gap:8px"><a href="#" data-history="${Number(i.drug_id) || ''}" data-name="${esc(i.drug_name)}" style="color:var(--accent);font-weight:800">${esc(i.drug_name)}</a><b style="white-space:nowrap">${ugx(i.total_cost)}</b></div>
          <div style="font-size:12px;color:var(--muted)">${Number(i.quantity)} × ${ugx(i.unit_cost)}${i.batch_number ? ' · Batch ' + esc(i.batch_number) : ''}${i.expiry_date ? ' · Expires ' + esc(i.expiry_date) : ''}</div></div>`).join('')}
        <div style="border-top:2px solid var(--border);padding-top:8px;display:flex;justify-content:space-between"><b>Total</b><b>${ugx(p.total)}</b></div>
        <div style="color:${STATUS[p.status][1]};font-weight:800;margin-top:4px">${STATUS[p.status][0]}${owed > 0 ? ' · ' + ugx(owed) + ' owed' : ''}</div>
        ${payments.map(x => `<div style="font-size:12px;color:var(--muted)">${esc(x.date)}: ${ugx(x.amount)} by ${esc((METHODS.find(m => m[0] === x.method) || [0, x.method])[1])} · ${esc(x.reference || '')} · ${esc(x.paid_by || '')}</div>`).join('')}
        ${p.notes ? `<div style="margin-top:8px">📝 ${esc(p.notes)}</div>` : ''}
        ${p.has_file ? `<button type="button" id="puFile" style="${button};margin-top:10px">📎 View document</button>` : ''}
        ${owed > 0 ? `<div style="margin-top:14px"><b>Record a payment</b>${label('Amount', `<input id="puPay" type="number" inputmode="decimal" style="${field}" value="${owed}">`)}
          ${label('Method', `<select id="puPayBy" style="${field}">${methods()}</select>`)}${label('Reference', `<input id="puPayRef" style="${field}">`)}
          <button type="button" id="puPayGo" style="${primary};margin-top:8px">Save payment</button></div>` : ''}`;
      $('puBody').onclick = async e => {
        const link = e.target.closest('[data-history]');
        if (link) { e.preventDefault(); filters = { from: '', to: '', supplier: '', product: link.dataset.name, status: '' }; return history(); }
        if (e.target.id === 'puFile') openFile(id);
        if (e.target.id === 'puPayGo') {
          e.target.disabled = true;
          try { await api(`/api/purchases/${id}/payments`, { amount: Number($('puPay').value), method: $('puPayBy').value, reference: $('puPayRef').value }); showToast('Payment saved'); detail(id); }
          catch (x) { showToast(x.message, 'error'); e.target.disabled = false; }
        }
      };
    } catch (e) { $('puBody').textContent = '❌ ' + e.message; }
  }

  async function openFile(id) {
    try {
      const f = await api(`/api/purchases/${id}/file`);
      const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bytes], { type: f.mime }));
      link.download = f.name;
      link.click();
    } catch (e) { showToast(e.message, 'error'); }
  }

  // ── New purchase ───────────────────────────────────────────
  async function start() {
    draft = { ref: (crypto.randomUUID ? crypto.randomUUID() : 'pu-' + Date.now() + '-' + Math.random().toString(36).slice(2)), items: [], file: null };
    products = MedVaultOffline.getTable('drugs') || [];
    form();
    try { suppliers = (await api('/api/suppliers')).suppliers || []; } catch (_) { suppliers = []; }
    const box = $('puSupplierList');
    if (box) box.innerHTML = suppliers.map(s => `<option value="${esc(s.name)}">`).join('');
    try { const live = (await api('/api/inventory?limit=5000')).drugs; if (live) products = live; } catch (_) {}
    const list = $('puProductList');
    if (list) list.innerHTML = products.map(p => `<option value="${esc(p.name)}">`).join('');
  }

  function form() {
    show('New purchase', `<div style="display:flex;gap:8px">${label('Date', `<input type="date" id="puDate" max="${today()}" value="${today()}" style="${field}">`)}
        ${label('Invoice / receipt no.', `<input id="puInvoice" style="${field}">`)}</div>
      ${label('Supplier (optional)', `<input id="puSupplier" list="puSupplierList" autocomplete="off" style="${field}" placeholder="Type any name, or leave empty">`)}
      <datalist id="puSupplierList"></datalist><datalist id="puProductList">${products.map(p => `<option value="${esc(p.name)}">`).join('')}</datalist>
      <div style="border:1px solid var(--border);border-radius:10px;padding:10px;margin-top:12px"><b>Add a product</b>
        ${label('Product', `<input id="puName" list="puProductList" autocomplete="off" style="${field}" placeholder="Search or type a new name">`)}
        <div style="display:flex;gap:8px">${label('Quantity (units)', `<input id="puQty" type="number" inputmode="numeric" min="1" style="${field}">`)}
          ${label('Buying price per unit', `<input id="puCost" type="number" inputmode="decimal" min="0" style="${field}">`)}</div>
        <div style="display:flex;gap:8px">${label('Batch (if any)', `<input id="puBatch" style="${field}">`)}${label('Expiry (if any)', `<input id="puExpiry" type="date" style="${field}">`)}</div>
        ${label('Selling price per unit (needed for a new product)', `<input id="puPrice" type="number" inputmode="decimal" min="0" style="${field}">`)}
        <div id="puHint" style="font-size:12px;color:var(--muted);margin-top:6px"></div>
        <button type="button" id="puAdd" style="${button};width:100%;margin-top:8px">Add to purchase</button></div>
      <div id="puItems" style="margin-top:10px"></div>
      <div style="display:flex;gap:8px">${label('Amount paid now', `<input id="puPaid" type="number" inputmode="decimal" min="0" value="0" style="${field}">`)}
        ${label('Paid by', `<select id="puMethod" style="${field}">${methods()}</select>`)}</div>
      <button type="button" id="puFull" style="${button};margin-top:6px">Paid in full</button>
      ${label('Notes', `<textarea id="puNotes" rows="2" style="${field}"></textarea>`)}
      ${label('Photo or PDF of the invoice', `<input id="puDoc" type="file" accept="image/*,application/pdf" style="${field}">`)}
      <button type="button" id="puSave" style="${primary};margin-top:14px">Confirm purchase</button>`,
    () => { if (!draft.items.length || confirm('Discard this purchase?')) { draft = null; history(); } });
    const find = () => products.find(p => p.name.toLowerCase() === $('puName').value.trim().toLowerCase());
    $('puName').onchange = () => {
      const p = find();
      $('puHint').textContent = !$('puName').value.trim() ? '' : p ? `In stock now: ${p.quantity} · last buying price ${ugx(p.cost_price || 0)} · selling ${ugx(p.unit_price || 0)}` : 'New product. It will be added to your inventory.';
      if (p && !$('puCost').value && Number(p.cost_price)) $('puCost').value = Number(p.cost_price);
    };
    $('puAdd').onclick = () => {
      const p = find(), name = p ? p.name : $('puName').value.trim();
      const quantity = Number($('puQty').value), cost = $('puCost').value, price = Number($('puPrice').value || 0);
      if (!name) return showToast('Enter the product', 'warn');
      if (!Number.isInteger(quantity) || quantity < 1) return showToast('Enter a whole quantity', 'warn');
      if (cost === '' || Number(cost) < 0) return showToast('Enter the buying price', 'warn');
      if (!p && !price) return showToast('Enter the selling price for this new product', 'warn');
      draft.items.push({ drug_id: p && Number(p.id) < 2147483647 ? Number(p.id) : null, name, quantity, unit_cost: Number(cost), unit_price: price,
        batch_number: $('puBatch').value.trim(), expiry_date: $('puExpiry').value });
      ['puName', 'puQty', 'puCost', 'puBatch', 'puExpiry', 'puPrice'].forEach(i => { $(i).value = ''; });
      $('puHint').textContent = '';
      drawItems();
    };
    $('puItems').onclick = e => { const b = e.target.closest('[data-remove]'); if (b) { draft.items.splice(Number(b.dataset.remove), 1); drawItems(); } };
    $('puFull').onclick = () => { $('puPaid').value = total(); };
    $('puDoc').onchange = async () => {
      try { draft.file = await readDocument($('puDoc').files[0]); }
      catch (e) { draft.file = null; $('puDoc').value = ''; showToast(e.message, 'error'); }
    };
    $('puSave').onclick = save;
    drawItems();
  }

  const total = () => Math.round(draft.items.reduce((s, i) => s + i.quantity * i.unit_cost, 0) * 100) / 100;

  function drawItems() {
    $('puItems').innerHTML = draft.items.map((i, n) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid var(--border)">
        <span>${esc(i.name)}<br><small style="color:var(--muted)">${i.quantity} × ${ugx(i.unit_cost)}</small></span>
        <span style="white-space:nowrap">${ugx(i.quantity * i.unit_cost)} <button type="button" data-remove="${n}" style="border:none;background:none;color:var(--danger);font-size:16px;cursor:pointer">✕</button></span></div>`).join('')
      + `<div style="display:flex;justify-content:space-between;padding:10px 0;font-size:17px"><b>Total</b><b>${ugx(total())}</b></div>`;
  }

  // Photos are shrunk so they upload on a slow connection.
  async function readDocument(file) {
    if (!file) return null;
    let blob = file, mime = file.type;
    if (/^image\//.test(mime)) {
      const image = await createImageBitmap(file);
      const scale = Math.min(1, 1400 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.75));
      mime = 'image/jpeg';
    }
    if (blob.size > 1_100_000) throw new Error('That file is too large (1 MB at most)');
    const data = await new Promise((done, failed) => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.onerror = () => failed(new Error('Could not read the file')); r.readAsDataURL(blob); });
    return { name: file.name, mime, data };
  }

  async function save() {
    if (!draft.items.length) return showToast('Add at least one product', 'warn');
    const supplier = $('puSupplier').value.trim();
    const known = suppliers.find(s => s.name.toLowerCase() === supplier.toLowerCase());
    const body = { client_ref: draft.ref, purchase_date: $('puDate').value, invoice_ref: $('puInvoice').value, notes: $('puNotes').value,
      supplier_id: known ? known.id : null, supplier_name: supplier, amount_paid: Number($('puPaid').value || 0), payment_method: $('puMethod').value,
      items: draft.items, attachment: draft.file };
    if (body.amount_paid < 0 || body.amount_paid > total()) return showToast('Amount paid cannot be more than the total', 'warn');
    const btn = $('puSave');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      if (!navigator.onLine) throw new Error('offline');
      await api('/api/purchases', body);
      draft = null;
      showToast('Purchase saved and stock updated');
      try { if (typeof loadInventory === 'function') loadInventory(true); } catch (_) {}
      history();
    } catch (e) {
      if (e.refused) { showToast(e.message, 'error'); btn.disabled = false; btn.textContent = 'Confirm purchase'; return; }
      // No connection: keep it and send it later. The reference stops a double entry.
      MedVaultOffline.queueAction({ type: 'purchase', method: 'POST', url: '/api/purchases', body: { ...body, attachment: null } });
      draft = null;
      show('Purchases', `<p><b>Saved on this phone.</b></p><p>It will be sent when you are back online, and stock updates then.${body.attachment ? ' Attach the invoice photo again later: it was not kept.' : ''}</p>
        <button type="button" id="puDone" style="${primary}">OK</button>`);
      $('puDone').onclick = () => { sheet.style.display = 'none'; };
    }
  }
})();
