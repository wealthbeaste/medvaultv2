// Stock count sessions. Uses API(), H(), showToast() from app.html.
(function () {
  const root = () => document.getElementById('scRoot');
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const money = v => (v > 0 ? '+' : v < 0 ? '−' : '') + 'UGX ' + Math.abs(Math.round(v)).toLocaleString();
  const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);
  const colour = n => n < 0 ? 'var(--danger)' : n > 0 ? 'var(--warn)' : 'var(--accent)';
  const STATUS = { open: 'Counting', submitted: 'Waiting for manager', accepted: 'Accepted', cancelled: 'Cancelled' };
  let current = null;
  const unsaved = new Map(); // drug_id -> counted_qty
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

  function lineCard(l, editable) {
    const pack = l.pack_size > 1 ? l.pack_size : 1;
    const unit = esc(l.unit_label || 'unit');
    const has = l.counted_qty !== null;
    const input = (id, value, label) => `<label style="flex:1;font-size:12px;color:var(--muted)">${label}
      <input id="${id}" type="number" inputmode="numeric" min="0" step="1" value="${value}" onchange="scChange(${l.drug_id},${pack})"
        class="chat-input" style="min-height:auto;width:100%;padding:10px;border-radius:8px;font-size:16px;margin-top:4px"></label>`;
    let body;
    if (editable) {
      body = `<div style="display:flex;gap:10px;margin-top:8px">` + (pack > 1
        ? input('scP' + l.drug_id, has ? Math.floor(l.counted_qty / pack) : '', `Packs (of ${pack})`) + input('scU' + l.drug_id, has ? l.counted_qty % pack : '', `Loose ${unit}s`)
        : input('scU' + l.drug_id, has ? l.counted_qty : '', `Count (${unit}s)`)) + `</div><div id="scS${l.drug_id}" style="font-size:12px;margin-top:4px"></div>`;
    } else if (l.diff !== undefined) {
      body = `<div style="display:flex;justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:6px">
        <span>System ${l.system_qty}</span><span>Counted ${l.counted_qty}</span>
        <strong style="color:${colour(l.diff)}">${signed(l.diff)}</strong><span style="color:${colour(l.diff)}">${money(l.value_diff)}</span></div>`;
    } else {
      body = `<div style="margin-top:6px">${has ? 'Counted ' + l.counted_qty : 'Not counted'}</div>`;
    }
    return `<div class="card sc-line" data-name="${esc(l.name.toLowerCase())}" style="margin-bottom:10px;padding:14px">
      <strong>${esc(l.name)}</strong>${!editable && l.counted_by_name ? `<span style="font-size:12px;color:var(--muted)"> · ${esc(l.counted_by_name)}</span>` : ''}${body}</div>`;
  }

  async function open(id) {
    try {
      const { count, lines, can_manage } = await call('/' + id);
      current = count; unsaved.clear();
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
        <input class="chat-input" placeholder="Search item…" oninput="scFilter(this.value)" style="min-height:auto;padding:10px;border-radius:8px;width:100%;margin-bottom:10px">
        ${lines.map(l => lineCard(l, editable)).join('')}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 80px">${actions}</div>`;
    } catch (e) { warn(e); }
  }

  const note = (id, text, c) => { const el = document.getElementById('scS' + id); if (el) { el.textContent = text; el.style.color = c; } };

  // Saves run one at a time, so an older number can't overwrite a newer one.
  function flush() {
    chain = chain.catch(() => {}).then(async () => {
      for (const [drug_id, counted_qty] of [...unsaved]) {
        await call('/' + current.id + '/lines', 'PUT', { lines: [{ drug_id, counted_qty }] });
        if (unsaved.get(drug_id) === counted_qty) { unsaved.delete(drug_id); note(drug_id, 'Saved ✓', 'var(--accent)'); }
      }
    });
    return chain;
  }

  window.scChange = (drugId, pack) => {
    const p = document.getElementById('scP' + drugId), u = document.getElementById('scU' + drugId);
    const empty = u.value === '' && (!p || p.value === '');
    const qty = empty ? null : Number(u.value || 0) + (p ? Number(p.value || 0) * pack : 0);
    if (qty !== null && (!Number.isInteger(qty) || qty < 0)) return note(drugId, 'Use whole numbers, 0 or more', 'var(--danger)');
    unsaved.set(drugId, qty); note(drugId, 'Saving…', 'var(--muted)');
    flush().catch(() => unsaved.forEach((_, id) => note(id, 'Not saved. Check your network.', 'var(--danger)')));
  };
  window.scFilter = q => document.querySelectorAll('.sc-line').forEach(el => { el.style.display = el.dataset.name.includes(q.toLowerCase()) ? '' : 'none'; });
  window.scCreate = async () => {
    try { const r = await call('', 'POST', { category: document.getElementById('scCategory').value }); await open(r.id); }
    catch (e) { warn(e); }
  };
  window.scOpen = open;
  window.scMove = async action => {
    const ask = { submit: 'Submit this count to the manager?', accept: 'Accept and update stock?', recount: 'Send back for recounting?', cancel: 'Cancel this count? Stock will not change.' };
    try {
      await flush();
      if (!confirm(ask[action])) return;
      await call('/' + current.id + '/' + action, 'POST', {});
      showToast('✅ Done'); await list();
    } catch (e) { warn(e); }
  };
  window.loadStockCountPage = list;
})();
