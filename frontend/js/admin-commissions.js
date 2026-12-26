// Super admin: what each supplier owes in commission.
(function () {
  'use strict';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = v => 'UGX ' + Math.round(Number(v)).toLocaleString();
  let suppliers = [];

  const statement = s => `MedVault commission statement: ${s.business_name}\n\n` +
    s.unpaid.map(o => `${o.order_number} (${o.date}): order ${money(o.order_amount)}, ${Number(o.rate)}% = ${money(o.amount)}`).join('\n') +
    `\n\nTotal commission due: ${money(s.owed)}`;

  async function load() {
    const page = document.getElementById('page-marketplace');
    let box = document.getElementById('mcBox');
    if (!box) {
      box = document.createElement('div');
      box.id = 'mcBox'; box.className = 'card';
      box.style.cssText = 'padding:16px;margin-bottom:16px';
      page.prepend(box);
    }
    const r = await api('/api/admin/marketplace/commission-ledger');
    if (!r || !r.ok) { box.textContent = 'Could not load commissions.'; return; }
    suppliers = r.data.suppliers;
    box.innerHTML = '<b>Commission owed to you</b>' + (suppliers.map((s, i) => `
      <div style="border-top:1px solid var(--border2);padding:10px 0;margin-top:8px">
        <div style="display:flex;justify-content:space-between;gap:8px"><span>${esc(s.business_name)}</span><b>${money(s.owed)}</b></div>
        <div style="font-size:12px;color:var(--muted)">${s.unpaid.length} unpaid order(s) · paid so far ${money(s.paid)} · ${esc(s.phone)}</div>
        ${s.unpaid.length ? `<button data-copy="${i}" style="margin:6px 8px 0 0;padding:7px 12px;cursor:pointer">📋 Copy statement</button>
        <button data-paid="${i}" style="margin-top:6px;padding:7px 12px;cursor:pointer">✅ Mark paid</button>` : ''}
      </div>`).join('') || '<div style="color:var(--muted);margin-top:8px">No delivered orders yet.</div>');
    box.onclick = async e => {
      const copy = e.target.closest('[data-copy]'), paid = e.target.closest('[data-paid]');
      if (copy) {
        const text = statement(suppliers[copy.dataset.copy]);
        try { await navigator.clipboard.writeText(text); toast('Statement copied'); } catch (_) { prompt('Copy the statement:', text); }
      }
      if (paid) {
        const s = suppliers[paid.dataset.paid];
        const reference = prompt(`Money received from ${s.business_name}: ${money(s.owed)}\nEnter the MoMo or bank reference:`);
        if (!reference) return;
        const done = await api(`/api/admin/marketplace/suppliers/${s.id}/commission-paid`,
          { method: 'POST', body: JSON.stringify({ reference, order_ids: s.unpaid.map(o => o.order_id) }) });
        if (done && done.ok) { toast('Marked as paid'); load(); } else toast('Could not save', 'err');
      }
    };
  }

  const render = window.renderMarketplace;
  window.renderMarketplace = async function () { await load(); return render.apply(this, arguments); };
})();
