// Stock count sessions. Uses API(), H(), showToast() from app.html.
(function () {
  const root = () => document.getElementById('scRoot');
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const money = v => (v > 0 ? '+' : v < 0 ? '−' : '') + 'UGX ' + Math.abs(Math.round(v)).toLocaleString();
  const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
  const colour = n => n < 0 ? 'var(--danger)' : n > 0 ? 'var(--warn)' : 'var(--accent)';
  const STATUS = { open: 'Counting', submitted: 'Waiting for manager', accepted: 'Accepted', cancelled: 'Cancelled' };
  let current = null;
  const unsaved = new Map(); // drug_id -> line to send
  let items = new Map();    // drug_id -> line from the server
  let chain = Promise.resolve();

  async function call(path, method = 'GET', body) {
    const res = await fetch(API() + '/api/stock-counts' + path, { method, headers: H(), body: body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.offline) throw new Error(data.error || data.message || 'Could not reach the server');
    return data;
  }
  const warn = e => showToast('⚠️ ' + e.message, 'warn');
  const btn = (label, action, primary) => `<button class="btn ${primary ? 'btn-primary' : 'btn-ghost'}" onclick="${action}">${label}</button>`;

  async function list() {
    current = null; unsaved.clear();
    root().innerHTML = '<p style="color:var(--muted)">Loading…</p>';
    try {
      const { counts, can_manage } = await call('');
      const active = counts.some(c => c.status === 'open' || c.status === 'submitted');
      let html = '';
      if (can_manage && !active) html += `<div class="card" style="margin-bottom:14px;padding:16px">
        <label style="display:block;margin-bottom:8px">Category (leave empty to count everything)</label>
        <input id="scCategory" class="chat-input" style="min-height:auto;padding:10px;border-radius:8px;width:100%;margin-bottom:10px" placeholder="e.g. Antibiotics">
        ${btn('▶ Start new count', 'scCreate()', true)}</div>`;
      html += counts.map(c => `<div class="card" style="margin-bottom:10px;padding:14px;cursor:pointer" onclick="scOpen(${c.id})">
        <div style="display:flex;justify-content:space-between;gap:10px"><strong>#${c.id} ${esc(c.title)}</strong><span>${STATUS[c.status]}</span></div>
        <div style="font-size:12px;color:var(--muted);margin-top:4px">${new Date(c.created_at).toLocaleDateString()} · Created: ${esc(c.created_by_name || '—')}
        ${c.submitted_by_name ? ' · Submitted: ' + esc(c.submitted_by_name) : ''}${c.accepted_by_name ? ' · Accepted: ' + esc(c.accepted_by_name) : ''}</div>
        ${c.status === 'accepted' && c.value_change != null ? `<div style="margin-top:4px;color:${colour(+c.value_change)}">${money(+c.value_change)}</div>` : ''}</div>`).join('')
        || '<p style="color:var(--muted)">No counts yet. A manager starts one.</p>';
      root().innerHTML = html;
    } catch (e) { root().innerHTML = btn('Try again', 'loadStockCountPage()'); warn(e); }
  }

  const expiryText = d => !d || d >= '2099-01-01' ? 'No expiry recorded'
    : (d < new Date().toISOString().slice(0, 10) ? 'EXPIRED ' : 'Expires ') + d;

  // Packs + loose inputs for one quantity. key is the id suffix.
  function qtyInputs(l, key, value) {
    const pack = l.pack_size > 1 ? l.pack_size : 1;
    const unit = esc(l.unit_label || 'unit');
    const has = value !== null && value !== undefined;
    const input = (id, v, label) => `<label style="flex:1;font-size:12px;color:var(--muted)">${label}
      <input id="${id}" type="number" inputmode="numeric" min="0" step="1" value="${v}" onchange="scChange(${l.drug_id})"
        class="chat-input" style="min-height:auto;width:100%;padding:10px;border-radius:8px;font-size:16px;margin-top:4px"></label>`;
    return `<div style="display:flex;gap:10px;margin-top:6px">` + (pack > 1
      ? input('scP' + key, has ? Math.floor(value / pack) : '', `Packs (of ${pack})`) + input('scU' + key, has ? value % pack : '', `Loose ${unit}s`)
      : input('scU' + key, has ? value : '', `Count (${unit}s)`)) + `</div>`;
  }

  const batchHead = b => `<div style="margin-top:10px;font-size:13px">Batch <strong>${esc(b.batch_number)}</strong>
    <span style="color:${expiryText(b.expiry_date).startsWith('EXPIRED') ? 'var(--danger)' : 'var(--muted)'}">· ${expiryText(b.expiry_date)}</span></div>`;

  const batchInput = (l, b, i) => `<div class="sc-batch" data-i="${i}">${batchHead(b)}${qtyInputs(l, l.drug_id + '_' + i, b.counted_qty)}</div>`;

  function lineCard(l, editable) {
    const has = l.counted_qty !== null;
    let body = '';
    if (editable) {
      body = (l.batches.length
          ? `<div style="font-size:12px;color:var(--muted);margin-top:4px">Fill every batch. Enter 0 if none.</div>` + l.batches.map((b, i) => batchInput(l, b, i)).join('')
          : qtyInputs(l, l.drug_id, l.counted_qty))
        + `<div id="scN${l.drug_id}"></div><div id="scS${l.drug_id}" style="font-size:12px;margin-top:4px"></div>
           <button class="btn btn-ghost" style="margin-top:8px;font-size:12px" onclick="scAddBatch(${l.drug_id})">+ Batch not listed</button>`;
    } else {
      if (l.diff !== undefined) {
        body = `<div style="display:flex;justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:6px">
          <span>System ${l.system_qty}</span><span>Counted ${l.counted_qty}</span>
          <strong style="color:${colour(l.diff)}">${signed(l.diff)}</strong><span style="color:${colour(l.diff)}">${money(l.value_diff)}</span></div>`;
      } else {
        body = `<div style="margin-top:6px">${has ? 'Counted ' + l.counted_qty : 'Not counted'}</div>`;
      }
      body += l.batches.map(b => batchHead(b) + `<div style="font-size:13px">${b.system_qty !== undefined ? `System ${b.system_qty} · ` : ''}Counted ${b.counted_qty}
        ${b.system_qty !== undefined && b.counted_qty !== b.system_qty ? `<strong style="color:${colour(b.counted_qty - b.system_qty)}">${signed(b.counted_qty - b.system_qty)}</strong>` : ''}</div>`).join('');
    }
    const sign = l.diff === undefined ? '' : l.diff < 0 ? 'short' : l.diff > 0 ? 'over' : 'same';
    return `<div class="card sc-line" data-sign="${sign}" data-name="${esc(l.name.toLowerCase())}" style="margin-bottom:10px;padding:14px">
      <strong>${esc(l.name)}</strong>${!editable && l.counted_by_name ? `<span style="font-size:12px;color:var(--muted)"> · ${esc(l.counted_by_name)}</span>` : ''}${body}</div>`;
  }

  async function open(id) {
    try {
      const { count, lines, can_manage } = await call('/' + id);
      current = count; unsaved.clear(); search = ''; only = '';
      items = new Map(lines.map(l => [l.drug_id, l]));
      const editable = count.status === 'open';
      const review = lines.filter(l => l.diff !== undefined);
      if (review.length) lines.sort((a, b) => (a.value_diff ?? Infinity) - (b.value_diff ?? Infinity));
      const sum = f => review.filter(f).reduce((t, l) => t + l.value_diff, 0);
      let actions = '';
      if (editable) actions += btn('Submit to manager', "scMove('submit')", true);
      if (can_manage && count.status === 'submitted') actions += btn('✅ Accept', "scMove('accept')", true) + btn('Recount', "scMove('recount')");
      if (can_manage && (editable || count.status === 'submitted')) actions += btn('Cancel count', "scMove('cancel')");
      root().innerHTML = `<div style="margin-bottom:10px">${btn('← All counts', 'loadStockCountPage()')}</div>
        <h3>#${count.id} ${esc(count.title)} · ${STATUS[count.status]}</h3>
        <p style="color:var(--muted);margin:6px 0">${lines.filter(l => l.counted_qty !== null).length} of ${lines.length} items counted${editable ? '. Numbers save as you go.' : ''}</p>
        ${review.length ? `<p style="margin-bottom:8px"><span style="color:var(--danger)">Shortage ${money(sum(l => l.diff < 0))}</span> · <span style="color:var(--warn)">Surplus ${money(sum(l => l.diff > 0))}</span></p>` : ''}
        ${review.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          ${btn('All', "scShow('')")}${btn(`Shortages (${review.filter(l => l.diff < 0).length})`, "scShow('short')")}${btn(`Surplus (${review.filter(l => l.diff > 0).length})`, "scShow('over')")}
          ${btn('⬇ PDF report', 'scReport()', true)}</div>` : ''}
        <input class="chat-input" placeholder="Search item…" oninput="scFilter(this.value)" style="min-height:auto;padding:10px;border-radius:8px;width:100%;margin-bottom:10px">
        ${lines.map(l => lineCard(l, editable)).join('')}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 80px">${actions}</div>`;
    } catch (e) { warn(e); }
  }

  const note = (id, text, c) => { const el = document.getElementById('scS' + id); if (el) { el.textContent = text; el.style.color = c; } };

  // Saves run one at a time, so an older number can't overwrite a newer one.
  function flush() {
    chain = chain.catch(() => {}).then(async () => {
      for (const [drugId, line] of [...unsaved]) {
        await call('/' + current.id + '/lines', 'PUT', { lines: [line] });
        if (unsaved.get(drugId) === line) { unsaved.delete(drugId); note(drugId, 'Saved ✓', 'var(--accent)'); }
      }
    });
    return chain;
  }

  // null = nothing typed yet, NaN = not a whole number
  function readQty(l, key) {
    const p = document.getElementById('scP' + key), u = document.getElementById('scU' + key);
    if (u.value === '' && (!p || p.value === '')) return null;
    const qty = Number(u.value || 0) + (p ? Number(p.value || 0) * l.pack_size : 0);
    return Number.isInteger(qty) && qty >= 0 ? qty : NaN;
  }

  window.scChange = drugId => {
    const l = items.get(drugId);
    const hold = (text, c) => { unsaved.delete(drugId); note(drugId, text, c); };
    let line;
    const added = [...document.querySelectorAll(`#scN${drugId} .sc-new`)];
    if (l.batches.length || added.length) {
      const batches = l.batches.map((b, i) => ({ batch_id: b.batch_id || undefined, batch_number: b.batch_number, expiry_date: b.expiry_date, counted_qty: readQty(l, drugId + '_' + i) }));
      // A plain total typed before adding a batch cannot be split, so it is ignored.
      for (const el of added) batches.push({
        batch_number: el.querySelector('.sc-num').value.trim(), expiry_date: el.querySelector('.sc-exp').value,
        counted_qty: readQty(l, el.dataset.key) });
      if (batches.some(b => Number.isNaN(b.counted_qty))) return hold('Use whole numbers, 0 or more', 'var(--danger)');
      const missing = batches.some(b => b.counted_qty === null || !b.batch_number || (!b.batch_id && !b.expiry_date));
      if (missing) return hold('Not saved yet: fill every batch', 'var(--warn)');
      line = { drug_id: drugId, batches };
    } else {
      const qty = readQty(l, drugId);
      if (Number.isNaN(qty)) return hold('Use whole numbers, 0 or more', 'var(--danger)');
      line = { drug_id: drugId, counted_qty: qty };
    }
    unsaved.set(drugId, line); note(drugId, 'Saving…', 'var(--muted)');
    flush().catch(e => unsaved.forEach((_, id) => note(id, 'Not saved. ' + e.message, 'var(--danger)')));
  };

  let added = 0;
  window.scAddBatch = drugId => {
    const l = items.get(drugId), key = drugId + '_new' + (++added);
    // Once there is a batch, the single total box no longer applies.
    if (!l.batches.length) {
      const single = document.getElementById('scU' + drugId);
      if (single) single.closest('div').style.display = 'none';
    }
    const field = 'class="chat-input" onchange="scChange(' + drugId + ')" style="min-height:auto;width:100%;padding:10px;border-radius:8px;margin-top:4px"';
    document.getElementById('scN' + drugId).insertAdjacentHTML('beforeend', `<div class="sc-new" data-key="${key}" style="margin-top:12px">
      <label style="font-size:12px;color:var(--muted)">Batch number on the pack<input class="sc-num chat-input" maxlength="100" ${field.replace('class="chat-input" ', '')}></label>
      <label style="font-size:12px;color:var(--muted)">Expiry date<input type="date" class="sc-exp chat-input" ${field.replace('class="chat-input" ', '')}></label>
      ${qtyInputs(l, key, null)}
      <button class="btn btn-ghost" style="margin-top:6px;font-size:12px" onclick="scRemoveBatch(this,${drugId})">Remove this batch</button></div>`);
    scChange(drugId); // marks the item unsaved until the new batch is filled
  };
  window.scRemoveBatch = (button, drugId) => {
    button.closest('.sc-new').remove();
    const single = document.getElementById('scU' + drugId);
    if (single && !document.querySelector(`#scN${drugId} .sc-new`)) single.closest('div').style.display = 'flex';
    scChange(drugId);
  };
  let search = '', only = '';
  const applyFilters = () => document.querySelectorAll('.sc-line').forEach(el => {
    el.style.display = el.dataset.name.includes(search) && (!only || el.dataset.sign === only) ? '' : 'none';
  });
  window.scFilter = q => { search = q.toLowerCase(); applyFilters(); };
  window.scShow = sign => { only = sign; applyFilters(); };
  window.scReport = async () => {
    try {
      const res = await fetch(API() + '/api/stock-counts/' + current.id + '/report.pdf', { headers: H() });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('pdf'))
        throw new Error((await res.json().catch(() => ({}))).error || 'Could not get the report');
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `stock-count-${current.id}.pdf` });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { warn(e); }
  };
  window.scCreate = async () => {
    try { const r = await call('', 'POST', { category: document.getElementById('scCategory').value }); await open(r.id); }
    catch (e) { warn(e); }
  };
  window.scOpen = open;
  window.scMove = async action => {
    const ask = { submit: 'Submit this count to the manager?', accept: 'Accept and update stock?', recount: 'Send back for recounting?', cancel: 'Cancel this count? Stock will not change.' };
    try {
      await flush();
      if (action === 'submit' && [...document.querySelectorAll('[id^=scS]')].some(el => /Not saved|whole numbers/.test(el.textContent))) {
        showToast('⚠️ Some items are not saved. Finish or clear them first.', 'warn'); return;
      }
      if (!confirm(ask[action])) return;
      await call('/' + current.id + '/' + action, 'POST', {});
      showToast('✅ Done'); await list();
    } catch (e) { warn(e); }
  };
  window.loadStockCountPage = list;
})();
