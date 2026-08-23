const fs = require('fs');
const path = 'app.html';
let content = fs.readFileSync(path, 'utf8');

function mustReplace(oldStr, newStr) {
  const count = content.split(oldStr).length - 1;
  if (count !== 1) {
    console.error(`Expected exactly 1 match, found ${count}. Aborting — no changes written.`);
    console.error('Looking for:', oldStr.slice(0, 80));
    process.exit(1);
  }
  content = content.replace(oldStr, newStr);
}

// --- 1. Add moduleEnabled()/applyModuleUI() helpers ---
mustReplace(
`let editingDrugId = null;`,
`let editingDrugId = null;

// MODULE LOADING (Phase 2)
function moduleEnabled(name) {
  return !!(currentUser && currentUser.modules && currentUser.modules[name]);
}
function getBusinessType() {
  return (currentUser && currentUser.businessType) || 'pharmacy';
}
const MODULE_UI_HOOKS = {
  hotel:       'showHotelDashboard',
  bar:         'showBarFeatures',
  supermarket: 'showLoyaltyModule',
  hardware:    'showHardwareModule',
  wholesale:   'showWholesaleModule',
};
function applyModuleUI() {
  for (const [flag, fnName] of Object.entries(MODULE_UI_HOOKS)) {
    if (moduleEnabled(flag) && typeof window[fnName] === 'function') {
      try { window[fnName](); } catch (e) { console.error('Module UI hook ' + fnName + ' failed:', e); }
    }
  }
}`
);

// --- 2. Call applyModuleUI() in boot() ---
mustReplace(
`  applyRoleUI();`,
`  applyRoleUI();
  applyModuleUI();`
);

fs.writeFileSync(path, content, 'utf8');
console.log('Patched app.html successfully.');
