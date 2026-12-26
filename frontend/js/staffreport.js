// Staff performance report page.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => Math.round(Number(v)).toLocaleString('en-US');
  const two = v => v === null ? '—' : Number(v).toFixed(2);
  const day = t => new Date(t).toLocaleDateString('en-CA');
  const COLUMNS = [['Purchase value', 'purchase', num], ['Selling value', 'selling', num], ['Profit', 'profit', num],
    ['Markup %', 'markup', two], ['Margin %', 'margin', two], ['Customers served', 'customers', num],
    ['Items per customer', 'basket_items', two], ['Basket value', 'basket_value', num]];
  const field = 'width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:14px';
  const button = 'padding:10px 14px;border-radius:8px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-weight:800;cursor:pointer';
  let data = null, graph = false;

  window.loadStaffReport = async () => {
    const root = $('stRoot');
    if (!$('stFrom')) {
      root.innerHTML = `<div class="card" style="padding:16px">
        <div style="display:flex;gap:8px"><label style="flex:1;min-width:0">From<input type="date" id="stFrom" style="${field}" value="${day(Date.now() - 30 * 86400000)}"></label>
          <label style="flex:1;min-width:0">To<input type="date" id="stTo" style="${field}" value="${day(Date.now())}"></label></div>
        <select id="stBranch" style="${field};margin-top:8px;display:none"><option value="">All branches</option></select>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button style="${button};background:var(--accent);color:#000" id="stShow">Show</button>
          <button style="${button}" id="stGraph">📊 Graph</button>
          <button style="${button}" id="stCsv">⬇ Download CSV</button></div>
        <div id="stOut" style="margin-top:12px"></div></div>`;
      $('stShow').onclick = window.loadStaffReport;
      $('stGraph').onclick = () => { graph = !graph; $('stGraph').textContent = graph ? '📋 Table' : '📊 Graph'; draw(); };
      $('stCsv').onclick = download;
    }
    $('stOut').textContent = 'Loading…';
    try {
      const res = await fetch(MedVaultOffline.API_BASE + `/api/reports/staff-performance?from=${$('stFrom').value}&to=${$('stTo').value}&branch=${$('stBranch').value}`,
        { headers: { Authorization: 'Bearer ' + localStorage.getItem('mv_token') } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message || body.error || 'Could not load');
      data = body;
      if (data.branches.length > 1 && $('stBranch').options.length === 1) {
        $('stBranch').insertAdjacentHTML('beforeend', data.branches.map(b => `<option value="${Number(b.id)}">${esc(b.name)}</option>`).join(''));
        $('stBranch').style.display = '';
      }
      draw();
    } catch (e) { data = null; $('stOut').textContent = '❌ ' + e.message + '. This report needs internet.'; }
  };

  function draw() {
    if (!data) return;
    if (!data.rows.length) { $('stOut').textContent = 'No sales in this period.'; return; }
    if (graph) {
      const top = Math.max(...data.rows.map(r => r.selling), 1);
      $('stOut').innerHTML = data.rows.map(r => `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:8px;font-size:13px"><span>${esc(r.employee)}</span><b>${num(r.selling)}</b></div>
        <div style="height:10px;border-radius:5px;background:var(--s2);margin-top:4px"><div style="height:10px;border-radius:5px;background:var(--accent);width:${Math.max(0, r.selling / top * 100)}%"></div></div>
        <div style="font-size:11px;color:var(--muted)">Profit ${num(r.profit)}</div></div>`).join('');
      return;
    }
    const cell = 'padding:9px 10px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--border)';
    const first = 'padding:9px 10px;text-align:left;position:sticky;left:0;background:var(--bg);border-bottom:1px solid var(--border);max-width:120px';
    const line = (name, r, bold) => `<tr style="${bold ? 'font-weight:800' : ''}"><td style="${first}">${esc(name)}</td>${COLUMNS.map(c => `<td style="${cell};${r[c[1]] < 0 ? 'color:var(--danger)' : ''}">${c[2](r[c[1]])}</td>`).join('')}</tr>`;
    $('stOut').innerHTML = `<div style="overflow-x:auto"><table style="border-collapse:collapse;font-size:13px;min-width:100%">
      <thead><tr><th style="${first}">Employee</th>${COLUMNS.map(c => `<th style="${cell};color:var(--muted);font-size:11px">${c[0]}</th>`).join('')}</tr></thead>
      <tbody>${data.rows.map(r => line(r.employee, r)).join('')}${line('Total', data.totals, true)}</tbody></table></div>
      <div style="font-size:12px;color:var(--muted);margin-top:8px">Swipe the table sideways. Delivery fees are left out and returns are taken off. Profit is before partner commission and expenses.</div>`;
  }

  function download() {
    if (!data) return;
    // A leading quote stops a spreadsheet treating a name as a formula.
    const safe = v => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const row = (name, r) => [safe(name), ...COLUMNS.map(c => r[c[1]] === null ? '' : Math.round(r[c[1]] * 100) / 100)].join(',');
    const csv = [['Employee', ...COLUMNS.map(c => c[0])].join(','), ...data.rows.map(r => row(r.employee, r)), row('Total', data.totals)].join('\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })), download: `staff-report-${data.from}-to-${data.to}.csv` });
    document.body.appendChild(a); a.click(); a.remove();
  }
})();
