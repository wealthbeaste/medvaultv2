// Partner sales (Glovo and the like), agreed prices and delivery fees.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ugx = v => 'UGX ' + Math.round(Number(v)).toLocaleString();
  const url = path => MedVaultOffline.API_BASE + path;
  const headers = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('mv_token') });
  const cacheKey = () => 'mv_pricing_' + MedVaultOffline.ownerId();
  let pricing = { partners: [], level_prices: {} };

  const partner = () => pricing.partners.find(p => String(p.id) === $('partnerSel')?.value) || null;
  window.currentPartner = partner;
  window.deliveryFee = () => Number(($('delFee')?.value || '').replace(/\D/g, '')) || 0;

  window.agreedPrice = (drugId, shelf) => {
    const p = partner();
    const level = p ? p.price_level_id : (typeof _activePriceLevelId !== 'undefined' ? _activePriceLevelId : null);
    return pricing.level_prices[level]?.[drugId] ?? shelf;
  };
  // Put the agreed price on each cart line, or go back to the shelf price.
  window.applyAgreedPrices = () => {
    const p = partner();
    const level = p ? p.price_level_id : (typeof _activePriceLevelId !== 'undefined' ? _activePriceLevelId : null);
    const prices = pricing.level_prices[level] || {};
    let missing = 0;
    cart.forEach(c => {
      if (c.shelf_price === undefined) c.shelf_price = c.unit_price;
      const agreed = prices[c.drug_id];
      if (p && agreed === undefined) missing++;
      c.unit_price = agreed === undefined ? c.shelf_price : agreed;
    });
    const note = $('partnerNote');
    if (note) note.textContent = !p ? '' : 'No money is collected. ' + p.name + ' pays later.'
      + (missing ? ` ${missing} item(s) have no agreed price, so the shelf price is used.` : '');
  };

  window.onPartnerChange = () => {
    const p = partner();
    $('partnerBox').style.display = p ? 'block' : 'none';
    const methods = document.querySelector('.pmethods');
    methods.style.display = methods.previousElementSibling.style.display = p ? 'none' : '';
    $('priceLevelRow').style.display = p || !(typeof _priceLevels !== 'undefined' && _priceLevels.length) ? 'none' : '';
    if (p) { $('discInp').value = ''; if (typeof hideLoyaltyWidget === 'function') hideLoyaltyWidget(); }
    renderCart(); updTotals();
  };
  window.setDeliveryFee = n => { $('delFee').value = n ? n.toLocaleString('en-US') : ''; updTotals(); };
  window.clearPartnerSale = () => {
    if (!$('partnerSel')) return;
    $('partnerSel').value = ''; $('partnerOrder').value = ''; $('delFee').value = '';
    onPartnerChange();
  };

  function fillPartnerList() {
    const sel = $('partnerSel');
    if (!sel) return;
    const chosen = sel.value, active = pricing.partners.filter(p => p.active);
    sel.innerHTML = '<option value="">Direct customer</option>' + active.map(p => `<option value="${Number(p.id)}">${esc(p.name)} clients</option>`).join('');
    sel.value = chosen;
    $('partnerRow').style.display = active.length ? '' : 'none';
  }
  window.loadPricing = async () => {
    try { pricing = JSON.parse(localStorage.getItem(cacheKey())) || pricing; } catch (e) {}
    fillPartnerList();
    if (!MedVaultOffline.isOnline() || !localStorage.getItem('mv_token')) return;
    try {
      const res = await fetch(url('/api/pos/pricing'), { headers: headers() });
      if (!res.ok) return;
      pricing = await res.json();
      try { localStorage.setItem(cacheKey(), JSON.stringify(pricing)); } catch (e) {}
      fillPartnerList();
    } catch (e) {}
  };

  // ── Partner Accounts page ─────────────────────────────────
  const call = async (path, method, body) => {
    const res = await fetch(url(path), { method: method || 'GET', headers: headers(), body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || data.error || 'Request failed');
    return data;
  };
  const field = 'width:100%;box-sizing:border-box;margin-top:8px;padding:10px;border-radius:8px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:14px';
  const button = 'margin-top:8px;padding:10px 14px;border-radius:8px;border:none;background:var(--accent);color:#000;font-weight:800;cursor:pointer';
  const warn = e => showToast('❌ ' + e.message, 'warn');

  window.loadPartnersPage = async () => {
    await window.loadPricing();
    $('ptRoot').innerHTML = `<div class="card" style="padding:16px;margin-bottom:12px">
        <div class="card-title">Add a partner</div>
        <input id="ptName" placeholder="Name, e.g. Glovo" style="${field}">
        <input id="ptPct" type="number" min="0" max="100" placeholder="Commission % (0 if none)" style="${field}">
        <button style="${button}" onclick="addPartner()">Add partner</button>
        <div style="margin-top:8px;font-size:12px;color:var(--muted)">Then set the agreed medicine prices on the Price Levels page, under the partner's name.</div>
      </div>` +
      pricing.partners.map(p => `<div class="card" style="padding:16px;margin-bottom:12px">
        <div class="card-title">${esc(p.name)} · ${Number(p.commission_pct)}% commission</div>
        <button style="${button}" onclick="openStatement(${Number(p.id)})">Statement &amp; payments</button>
        <div id="ptS${Number(p.id)}"></div>
      </div>`).join('');
  };
  window.addPartner = async () => {
    try { await call('/api/partners', 'POST', { name: $('ptName').value, commission_pct: Number($('ptPct').value || 0) }); showToast('✅ Partner added'); await window.loadPartnersPage(); }
    catch (e) { warn(e); }
  };
  window.openStatement = async (id, from, to) => {
    const box = $('ptS' + id);
    try {
      const d = await call(`/api/partners/${id}/statement?from=${from || ''}&to=${to || ''}`);
      box.innerHTML = `<div style="font-size:18px;font-weight:800;margin-top:12px">Owed to you now: ${ugx(d.owed_now)}</div>
        <div style="display:flex;gap:8px"><input id="ptF${id}" type="date" value="${esc(d.from)}" style="${field}"><input id="ptT${id}" type="date" value="${esc(d.to)}" style="${field}"></div>
        <button style="${button}" onclick="openStatement(${id}, ptF${id}.value, ptT${id}.value)">Show period</button>
        <button style="${button}" onclick="statementPdf(${id}, '${esc(d.from)}', '${esc(d.to)}')">⬇ PDF</button>
        <div style="margin-top:10px">Orders: ${d.orders.length} · Sales ${ugx(d.totals.sales)} · Commission ${ugx(d.totals.commission)} · Expected ${ugx(d.totals.expected)} · Received ${ugx(d.totals.received)}</div>
        ${d.orders.map(o => `<div style="border-top:1px solid var(--border);padding:8px 0;font-size:13px"><b>Order ${esc(o.order_no)}</b> · ${esc(o.branch)}<br>${esc(new Date(o.created_at).toLocaleString())} · ${esc(o.receipt_number)} · ${ugx(o.total_amount)}</div>`).join('')}
        ${d.payments.map(y => `<div style="border-top:1px solid var(--border);padding:8px 0;font-size:13px;color:var(--accent)">Received ${ugx(y.amount)} on ${esc(y.paid_on)} ${esc(y.reference)} · ${esc(y.recorded_by)}</div>`).join('')}
        <div class="card-title" style="margin-top:12px">Record a payment received</div>
        <input id="ptA${id}" type="number" min="1" placeholder="Amount (UGX)" style="${field}">
        <input id="ptR${id}" placeholder="Reference (bank or MoMo)" style="${field}">
        <button style="${button}" onclick="payPartner(${id})">Record payment</button>`;
    } catch (e) { warn(e); }
  };
  window.payPartner = async id => {
    const amount = Number($('ptA' + id).value);
    if (!(amount > 0)) return showToast('Enter the amount received', 'warn');
    if (!confirm('Record ' + ugx(amount) + ' as received?')) return;
    try { await call(`/api/partners/${id}/payments`, 'POST', { amount, reference: $('ptR' + id).value }); showToast('✅ Payment recorded'); await window.openStatement(id); }
    catch (e) { warn(e); }
  };
  window.statementPdf = async (id, from, to) => {
    try {
      const res = await fetch(url(`/api/partners/${id}/statement.pdf?from=${from}&to=${to}`), { headers: headers() });
      if (!res.ok) throw new Error('Could not get the statement');
      const href = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href, download: `partner-statement-${to}.pdf` });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch (e) { warn(e); }
  };
  window.loadPricing();
})();
