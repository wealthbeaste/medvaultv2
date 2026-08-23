'use strict';
/**
 * Patch: Manual Add-ons report — audit view for the flat price add-on
 * feature added earlier (manual_addon_amount / manual_addon_reason on
 * sale_items).
 *
 * Adds:
 *  - GET /api/reports/manual-addons?from=&to= — summary + line list
 *  - frontend: new "Manual Add-ons" nav item + report page (date range,
 *    summary KPIs, table of every add-on with receipt, drug, amount,
 *    reason, staff, customer)
 *
 * Run from repo root:  node patch_addons_report.js
 * Safe to re-run — every edit is guarded and skipped if already applied.
 * Requires patch_manual_addon.js to have been applied first.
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
// 1. Backend — GET /api/reports/manual-addons
// ────────────────────────────────────────────────────────────
mustReplace(
  'backend/routes/reports.js',
  `      res.json({
        period: { from, to },
        spend_by_supplier: spendBySup.rows,
        po_turnaround:     poTurnaround.rows,
        top_items:         topItems.rows,
        po_status_summary: poStatusSummary.rows,
      });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

};`,
  `      res.json({
        period: { from, to },
        spend_by_supplier: spendBySup.rows,
        po_turnaround:     poTurnaround.rows,
        top_items:         topItems.rows,
        po_status_summary: poStatusSummary.rows,
      });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

  // GET /api/reports/manual-addons
  // Audit view of every manual flat price add-on applied at the pharmacy
  // POS (sale_items.manual_addon_amount > 0), with the mandatory reason
  // and who processed the sale.
  app.get('/api/reports/manual-addons', auth, can('reports:financial'), async (req, res) => {
    const { pharmacyId } = req.user;
    const from = req.query.from || new Date(Date.now() - 30*86400000).toISOString().slice(0,10);
    const to   = req.query.to   || new Date().toISOString().slice(0,10);

    try {
      const [summary, rows] = await Promise.all([
        query(
          \`SELECT COUNT(*) AS addon_count,
                  COALESCE(SUM(si.manual_addon_amount * si.quantity), 0) AS total_addon_value
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           WHERE s.pharmacy_id = $1 AND si.manual_addon_amount > 0
             AND DATE(s.created_at) BETWEEN $2 AND $3 AND s.voided_at IS NULL\`,
          [pharmacyId, from, to]
        ),
        query(
          \`SELECT s.receipt_number, s.created_at, s.customer_name,
                  si.drug_name, si.quantity, si.manual_addon_amount, si.manual_addon_reason,
                  u.name AS sold_by
           FROM sale_items si
           JOIN sales s ON s.id = si.sale_id
           LEFT JOIN users u ON u.id = s.user_id
           WHERE s.pharmacy_id = $1 AND si.manual_addon_amount > 0
             AND DATE(s.created_at) BETWEEN $2 AND $3 AND s.voided_at IS NULL
           ORDER BY s.created_at DESC
           LIMIT 500\`,
          [pharmacyId, from, to]
        ),
      ]);

      res.json({
        period: { from, to },
        summary: summary.rows[0],
        addons: rows.rows,
      });
    } catch (e) { return err(res, 500, 'SERVER_ERROR', e.message); }
  });

};`,
  'reports.js — GET /api/reports/manual-addons'
);

// ────────────────────────────────────────────────────────────
// 2. Frontend — nav item
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `    <div class="nav-item" id="navMargins" onclick="go('margins',this)"><span class="nav-icon">📈</span>Margin Report</div>`,
  `    <div class="nav-item" id="navMargins" onclick="go('margins',this)"><span class="nav-icon">📈</span>Margin Report</div>
    <div class="nav-item" id="navAddons" onclick="go('addons',this)"><span class="nav-icon">➕</span>Manual Add-ons</div>`,
  'app.html — nav item for Manual Add-ons report'
);

// ────────────────────────────────────────────────────────────
// 3. Frontend — permission map
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `    'margins':         ['owner','manager'],`,
  `    'margins':         ['owner','manager'],
    'addons':          ['owner','manager'],`,
  'app.html — permission map entry for addons page'
);

// ────────────────────────────────────────────────────────────
// 4. Frontend — nav id map (used to highlight active nav item)
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  'margins':'navMargins',`,
  `  'margins':'navMargins',
  'addons':'navAddons',`,
  'app.html — nav id map entry for addons page'
);

// ────────────────────────────────────────────────────────────
// 5. Frontend — page title/subtitle map
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  'margins':           {t:'📈 Margin Report',             s:'Gross margin per drug and category'},`,
  `  'margins':           {t:'📈 Margin Report',             s:'Gross margin per drug and category'},
  'addons':            {t:'➕ Manual Add-ons',              s:'Manual price add-ons applied at the POS, with reasons'},`,
  'app.html — title/subtitle map entry for addons page'
);

// ────────────────────────────────────────────────────────────
// 6. Frontend — hide from NGO / bar-only tenant views (pharmacy-only feature)
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  const ngoHidden = ['inventory','sales','orders','customers','whatsapp','credit','variance','tax-report','cashier','forecast','expiry-intel','invoices','purchase-orders','warehouse','grn','loyalty','margins','purchasing','ap-ledger','price-levels','returns','suppliers','nda-report','efris'];`,
  `  const ngoHidden = ['inventory','sales','orders','customers','whatsapp','credit','variance','tax-report','cashier','forecast','expiry-intel','invoices','purchase-orders','warehouse','grn','loyalty','margins','addons','purchasing','ap-ledger','price-levels','returns','suppliers','nda-report','efris'];`,
  'app.html — hide addons page for NGO tenants'
);

mustReplace(
  'frontend/app.html',
  `  const barOnlyHidden = ['inventory','sales','orders','customers','whatsapp','credit','variance','tax-report','cashier','forecast','expiry-intel','invoices','purchase-orders','warehouse','grn','loyalty','margins','purchasing','ap-ledger','price-levels','returns','suppliers','nda-report','efris','erx','erx-referrals','dhis2-export','pharmacovigilance','hiv-tb','sicklecell','patients','doctors','appointments','consultations','prescriptions','lab-tests','lab-requests','wards','admissions','insurance','daily-summary'];`,
  `  const barOnlyHidden = ['inventory','sales','orders','customers','whatsapp','credit','variance','tax-report','cashier','forecast','expiry-intel','invoices','purchase-orders','warehouse','grn','loyalty','margins','addons','purchasing','ap-ledger','price-levels','returns','suppliers','nda-report','efris','erx','erx-referrals','dhis2-export','pharmacovigilance','hiv-tb','sicklecell','patients','doctors','appointments','consultations','prescriptions','lab-tests','lab-requests','wards','admissions','insurance','daily-summary'];`,
  'app.html — hide addons page for bar-only tenants'
);

// ────────────────────────────────────────────────────────────
// 7. Frontend — page markup (date range, KPIs, table)
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  <div class="page" id="page-margins">`,
  `  <div class="page" id="page-addons">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px">
      <div>
        <div style="font-family:var(--display);font-weight:700;font-size:20px">➕ Manual Add-ons Report</div>
        <div style="font-size:13px;color:var(--muted);margin-top:3px">Every manual price add-on applied at the POS, with reason and staff</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input type="date" id="addonFrom" style="background:var(--s2);border:1px solid var(--border);border-radius:9px;padding:8px 12px;color:var(--text);font-family:var(--font);font-size:13px;outline:none">
        <span style="color:var(--muted);font-size:13px">to</span>
        <input type="date" id="addonTo" style="background:var(--s2);border:1px solid var(--border);border-radius:9px;padding:8px 12px;color:var(--text);font-family:var(--font);font-size:13px;outline:none">
        <button onclick="loadAddonsReport()" class="btn btn-primary" style="padding:8px 16px;font-size:13px">Run Report</button>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:14px;margin-bottom:20px">
      <div class="stat-card" style="padding:18px 20px">
        <div style="font-size:11px;color:var(--muted);margin-bottom:6px;text-transform:uppercase">Add-ons Applied</div>
        <div id="addCount" style="font-family:var(--display);font-weight:800;font-size:18px">—</div>
      </div>
      <div class="stat-card" style="padding:18px 20px">
        <div style="font-size:11px;color:var(--muted);margin-bottom:6px;text-transform:uppercase">Total Add-on Value</div>
        <div id="addTotal" style="font-family:var(--display);font-weight:800;font-size:18px;color:var(--accent)">—</div>
      </div>
    </div>

    <div class="card" style="padding:0;overflow:hidden">
      <table style="width:100%;border-collapse:collapse">
        <thead>
          <tr style="border-bottom:1px solid var(--border)">
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Receipt</th>
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Date</th>
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Item</th>
            <th style="text-align:right;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Add-on</th>
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Reason</th>
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Staff</th>
            <th style="text-align:left;padding:10px 16px;font-size:11px;color:var(--muted);text-transform:uppercase">Customer</th>
          </tr>
        </thead>
        <tbody id="addonsTbody"><tr><td colspan="7" style="text-align:center;padding:20px;color:var(--muted)">Run the report to see results</td></tr></tbody>
      </table>
    </div>
  </div>

  <div class="page" id="page-margins">`,
  'app.html — Manual Add-ons page markup'
);

// ────────────────────────────────────────────────────────────
// 8. Frontend — page init dispatcher
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `  if (page === 'margins')         initMarginPage();`,
  `  if (page === 'margins')         initMarginPage();
  if (page === 'addons')          initAddonsPage();`,
  'app.html — dispatch page init for addons'
);

// ────────────────────────────────────────────────────────────
// 9. Frontend — init/load/render JS
// ────────────────────────────────────────────────────────────
mustReplace(
  'frontend/app.html',
  `// ── MARGIN REPORT ───────────────────────────────────────────────

function initMarginPage() {`,
  `// ── MANUAL ADD-ONS REPORT ─────────────────────────────────────

function initAddonsPage() {
  const from = document.getElementById('addonFrom');
  const to   = document.getElementById('addonTo');
  if (from && !from.value) {
    const d = new Date(); d.setDate(d.getDate() - 30);
    from.value = d.toISOString().slice(0,10);
  }
  if (to && !to.value) to.value = new Date().toISOString().slice(0,10);
  loadAddonsReport();
}

async function loadAddonsReport() {
  const base = MedVaultOffline?.API_BASE || '';
  const t    = localStorage.getItem('mv_token');
  const from = document.getElementById('addonFrom')?.value;
  const to   = document.getElementById('addonTo')?.value;
  if (!t || !from || !to) { showToast('Select a date range', 'warn'); return; }
  try {
    const r    = await fetch(\`\${base}/api/reports/manual-addons?from=\${from}&to=\${to}\`, { headers: { 'Authorization': 'Bearer ' + t } });
    const data = await r.json();
    if (!r.ok) { showToast(data.error || 'Error loading add-ons report', 'warn'); return; }
    renderAddonsReport(data);
  } catch (e) { showToast('Failed: ' + e.message, 'warn'); }
}

function renderAddonsReport(data) {
  const s = data.summary || {};
  const fmt = v => 'UGX ' + Math.round(parseFloat(v) || 0).toLocaleString();
  document.getElementById('addCount').textContent = s.addon_count || 0;
  document.getElementById('addTotal').textContent = fmt(s.total_addon_value);

  const tbody = document.getElementById('addonsTbody');
  const rows = data.addons || [];
  tbody.innerHTML = rows.length ? rows.map(a => \`<tr style="border-bottom:1px solid var(--border)">
    <td style="padding:10px 16px;font-size:13px;font-weight:600">\${a.receipt_number}</td>
    <td style="padding:10px 16px;font-size:13px;color:var(--muted)">\${new Date(a.created_at).toLocaleDateString('en-UG',{dateStyle:'medium'})}</td>
    <td style="padding:10px 16px;font-size:13px">\${a.drug_name} <span style="color:var(--muted)">×\${a.quantity}</span></td>
    <td style="padding:10px 16px;font-size:13px;text-align:right;font-weight:700;color:var(--accent)">+ UGX \${Math.round(parseFloat(a.manual_addon_amount)).toLocaleString()}</td>
    <td style="padding:10px 16px;font-size:13px;color:var(--muted)">\${a.manual_addon_reason || '—'}</td>
    <td style="padding:10px 16px;font-size:13px">\${a.sold_by || '—'}</td>
    <td style="padding:10px 16px;font-size:13px;color:var(--muted)">\${a.customer_name || 'Walk-in'}</td>
  </tr>\`).join('') : '<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--muted)">No manual add-ons in this period</td></tr>';
}

// ── MARGIN REPORT ───────────────────────────────────────────────

function initMarginPage() {`,
  'app.html — initAddonsPage/loadAddonsReport/renderAddonsReport'
);

console.log('\n🎉 Manual Add-ons report patch complete.');
console.log('Next: push and redeploy. The new nav item "Manual Add-ons" will appear under Reports for owner/manager roles.');
