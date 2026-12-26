// Order from supplier listings: search a product, compare suppliers, add, place.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = v => 'UGX ' + Math.round(Number(v)).toLocaleString();
  const url = path => MedVaultOffline.API_BASE + path;
  const headers = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('mv_token') });
  const field = 'box-sizing:border-box;padding:11px;border-radius:9px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:15px';
  let products = [], basket = new Map(), sheet, placing = false;

  function build() {
    sheet = document.createElement('div');
    sheet.id = 'mkSheet';
    sheet.style.cssText = 'position:fixed;inset:0;z-index:95;background:var(--bg);color:var(--text);display:none;flex-direction:column';
    sheet.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border)">
        <b>Order from suppliers</b><button type="button" id="mkClose" style="${field};padding:6px 12px">✕</button></div>
      <div style="padding:10px 16px 0;max-width:640px;width:100%;margin:0 auto;box-sizing:border-box">
        <input id="mkQ" placeholder="Search product or generic name" autocomplete="off" style="${field};width:100%">
        <select id="mkSup" style="${field};width:100%;margin-top:8px"></select></div>
      <div id="mkList" style="flex:1;overflow-y:auto;padding:4px 16px;max-width:640px;width:100%;margin:0 auto;box-sizing:border-box"></div>
      <div style="border-top:1px solid var(--border);padding:10px 16px;max-width:640px;width:100%;margin:0 auto;box-sizing:border-box">
        <div id="mkBasket" style="max-height:120px;overflow-y:auto;font-size:13px"></div>
        <div style="display:flex;gap:8px;margin-top:8px">
          <label style="flex:1;min-width:0;font-size:11px;color:var(--muted)">Deliver by<input id="mkDate" type="date" style="${field};width:100%"></label>
          <label style="flex:1;min-width:0;font-size:11px;color:var(--muted)">Payment<select id="mkPay" style="${field};width:100%"><option>MTN MoMo</option><option>Airtel Money</option><option>Bank transfer</option><option>Cash on delivery</option></select></label></div>
        <button type="button" id="mkPlace" style="width:100%;margin-top:8px;padding:13px;border-radius:10px;border:none;background:var(--accent);color:#000;font-weight:800;font-size:15px;cursor:pointer"></button></div>`;
    document.body.appendChild(sheet);
    $('mkClose').onclick = () => { sheet.style.display = 'none'; };
    $('mkQ').oninput = list;
    $('mkSup').onchange = list;
    $('mkPlace').onclick = place;
    $('mkList').onclick = e => {
      const button = e.target.closest('[data-add]');
      if (!button) return;
      const p = products.find(x => String(x.id) === button.dataset.add);
      const box = $('mkList').querySelector(`[data-qty="${p.id}"]`);
      const min = Number(p.min_order_qty) || 1;
      const qty = parseInt(box.value) || 0;
      if (qty < min) return showToast(`Minimum order is ${min}`, 'warn');
      basket.set(p.id, { p, qty }); drawBasket(); list();
    };
    $('mkBasket').onclick = e => {
      const button = e.target.closest('[data-remove]');
      if (button) { basket.delete(Number(button.dataset.remove)); drawBasket(); list(); }
    };
  }

  function list() {
    const q = $('mkQ').value.trim().toLowerCase(), supplier = $('mkSup').value;
    const found = products.filter(p => (!supplier || String(p.supplier_id) === supplier)
      && (!q || (p.name + ' ' + (p.generic_name || '')).toLowerCase().includes(q)));
    $('mkList').innerHTML = found.slice(0, 60).map(p => {
      const added = basket.get(p.id), min = Number(p.min_order_qty) || 1;
      return `<div style="border-bottom:1px solid var(--border);padding:10px 0">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.name)}</b><b style="white-space:nowrap">${ugx(p.wholesale_price)}</b></div>
        <div style="font-size:12px;color:var(--muted)">${esc(p.supplier_name)} · ${esc(p.unit)} of ${Number(p.pack_size)} · ${Number(p.stock_qty)} available · min ${min}</div>
        <div style="display:flex;gap:8px;margin-top:6px"><input type="number" inputmode="numeric" min="${min}" data-qty="${Number(p.id)}" value="${added ? added.qty : ''}" placeholder="Qty" style="${field};width:100px;padding:8px">
          <button type="button" data-add="${Number(p.id)}" style="${field};padding:8px 16px;font-weight:800">${added ? 'Update' : 'Add'}</button></div></div>`;
    }).join('') || `<div style="padding:18px 0;color:var(--muted)">${products.length ? 'No matching products.' : 'No supplier has listed products yet.'}</div>`;
  }

  function drawBasket() {
    const lines = [...basket.values()];
    const total = lines.reduce((t, l) => t + l.qty * Number(l.p.wholesale_price), 0);
    $('mkBasket').innerHTML = lines.map(l => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0">
      <span>${l.qty} × ${esc(l.p.name)} <span style="color:var(--muted)">(${esc(l.p.supplier_name)})</span></span>
      <span style="white-space:nowrap">${ugx(l.qty * Number(l.p.wholesale_price))} <button type="button" data-remove="${Number(l.p.id)}" style="background:none;border:none;color:var(--danger);cursor:pointer">✕</button></span></div>`).join('');
    const count = new Set(lines.map(l => l.p.supplier_id)).size;
    $('mkPlace').disabled = !lines.length || placing;
    $('mkPlace').textContent = !lines.length ? 'Add products to order'
      : `Place ${count > 1 ? count + ' orders' : 'order'} · ${ugx(total)}`;
  }

  // One order goes to each supplier.
  async function place() {
    if (placing) return;
    placing = true; drawBasket();
    const groups = new Map();
    for (const l of basket.values()) groups.set(l.p.supplier_id, [...(groups.get(l.p.supplier_id) || []), l]);
    const done = [];
    try {
      for (const [supplierId, lines] of groups) {
        const res = await fetch(url('/api/marketplace/orders'), { method: 'POST', headers: headers(), body: JSON.stringify({
          supplier_id: supplierId, payment_method: $('mkPay').value, delivery_address: '',
          notes: $('mkDate').value ? 'Deliver by ' + $('mkDate').value : '',
          items: lines.map(l => ({ product_id: l.p.id, name: l.p.name, quantity: l.qty })) }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Order failed');
        lines.forEach(l => basket.delete(l.p.id));
        done.push(data.order_number);
      }
      sheet.style.display = 'none';
      showToast('✅ Placed: ' + done.join(', '));
      if (typeof loadMktOrders === 'function') loadMktOrders();
    } catch (e) {
      showToast('❌ ' + (done.length ? done.join(', ') + ' placed. ' : '') + e.message, 'warn');
    } finally { placing = false; drawBasket(); }
  }

  async function open(supplierName, search, qty) {
    if (!sheet) build();
    if (!MedVaultOffline.isOnline()) return showToast('Ordering needs internet', 'warn');
    try {
      const res = await fetch(url('/api/marketplace/catalog'), { headers: headers() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load products');
      products = data.products;
    } catch (e) { return showToast('❌ ' + e.message, 'warn'); }
    // Drop anything no longer listed, and use today's prices.
    for (const [id, line] of basket) {
      const p = products.find(x => x.id === id);
      if (p) line.p = p; else basket.delete(id);
    }
    const suppliers = new Map(products.map(p => [p.supplier_id, p.supplier_name]));
    $('mkSup').innerHTML = '<option value="">All suppliers</option>' + [...suppliers].map(([id, name]) =>
      `<option value="${Number(id)}" ${name === supplierName ? 'selected' : ''}>${esc(name)}</option>`).join('');
    $('mkQ').value = search || '';
    list();
    // A suggested reorder fills in the quantity; the user still taps Add.
    if (search && qty) $('mkList').querySelectorAll('[data-qty]').forEach(box => { if (!box.value) box.value = Math.max(qty, Number(box.min)); });
    drawBasket();
    sheet.style.display = 'flex';
  }

  window.openSupplierOrderModal = name => open(name);
  window.quickReorderFromSuggestion = (supplierId, supplierName, drugName, qty) => open(supplierName, drugName, qty);
})();
