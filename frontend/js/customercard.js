// Full customer card: extra details on the Add / Edit Customer form.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const form = $('custName')?.closest('.overlay');
  if (!form) return;
  const field = 'width:100%;box-sizing:border-box;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--s2);color:var(--text);font-size:14px';
  const input = (key, label, type) => `<label style="display:block;font-size:11px;color:var(--muted);margin-top:8px">${label}<input data-k="${key}" type="${type || 'text'}" style="${field}"></label>`;
  const select = (key, label, options) => `<label style="display:block;font-size:11px;color:var(--muted);margin-top:8px">${label}<select data-k="${key}" style="${field}">${options.map(o => `<option value="${o === '-' ? '' : o}">${o}</option>`).join('')}</select></label>`;
  const section = (title, colour, body, open) => `<details ${open ? 'open' : ''} style="border:1px solid var(--border);border-radius:10px;margin-bottom:8px">
    <summary style="padding:10px 12px;font-weight:800;cursor:pointer;border-left:4px solid ${colour};border-radius:10px">${title}</summary>
    <div style="padding:0 12px 12px">${body}</div></details>`;

  const nameBox = $('custName').parentElement, column = nameBox.parentElement;
  const card = document.createElement('div');
  card.id = 'custCard';
  card.innerHTML =
    section('Person or business', '#00d4aa',
      input('surname', 'Surname or business name *') + input('first_name', 'First name') + input('middle_name', 'Middle name') +
      select('type', 'Type', ['- (B2C)', 'Hospital (B2B)', 'Pharmacy (B2B)', 'Company (B2B)', 'Other (B2B)', 'Other (B2G)']) +
      select('gender', 'Gender', ['-', 'Female', 'Male']) + input('birth_date', 'Date of birth', 'date') + '<div id="custAge" style="font-size:12px;color:var(--muted)"></div>' +
      input('id_number', 'National ID or passport number') + input('id_expiry', 'ID date of expiry', 'date'), true) +
    section('Address', '#c9d93b', input('village', 'Village of residency') + input('town', 'Town') + input('po_box', 'P.O. Box') + input('district', 'District') + input('country', 'Country')) +
    section('Delivery address', '#ffb020', input('delivery_address', 'Where to deliver')) +
    section('Contact person', '#e0518a', input('contact_name', 'Name') + input('contact_mobile', 'Mobile', 'tel') + input('contact_mail', 'Email', 'email')) +
    section('Data for the insurer', '#8a4fb5', input('insurer', 'Insurance company') + input('card_no', 'Member card number') + input('tin', 'TIN')) +
    section('Sales agent', '#3fbf85', input('sales_agent', 'Referred by (doctor or agent)'));
  column.prepend(card);
  nameBox.style.display = 'none';
  const panel = column.parentElement;
  panel.style.maxHeight = '88vh'; panel.style.overflowY = 'auto';
  card.querySelector('[data-k=sales_agent]').setAttribute('list', 'custAgents');
  card.insertAdjacentHTML('beforeend', '<datalist id="custAgents"></datalist>');

  const inputs = () => [...card.querySelectorAll('[data-k]')];
  const of = key => card.querySelector(`[data-k=${key}]`);
  const age = () => {
    const born = of('birth_date').value;
    $('custAge').textContent = born ? 'Age: ' + Math.floor((Date.now() - new Date(born)) / 31557600000) : '';
  };
  of('birth_date').oninput = age;

  function fill(c) {
    const d = c?.pos_details || {};
    inputs().forEach(el => { el.value = d[el.dataset.k] || ''; });
    if (!d.surname) of('surname').value = c?.name || '';
    if (!c) of('country').value = 'Uganda';
    age();
    card.querySelectorAll('details').forEach((x, i) => { x.open = i === 0; });
    const agents = [...new Set(MedVaultOffline.getCustomers().map(x => x.pos_details?.sales_agent).filter(Boolean))];
    $('custAgents').replaceChildren(...agents.map(a => new Option(a)));
  }
  // The full name saved on the customer is built from the three name boxes.
  function syncName() {
    $('custName').value = ['first_name', 'middle_name', 'surname'].map(k => of(k).value.trim()).filter(Boolean).join(' ');
  }
  card.addEventListener('input', syncName);
  window.customerDetails = () => Object.fromEntries(inputs().map(el => [el.dataset.k, el.value.trim()]).filter(x => x[1]));

  const open = window.openAddCustomer, edit = window.editCustomer, fromSale = window.newSaleCustomer;
  window.openAddCustomer = () => { open(); fill(null); };
  window.editCustomer = c => { edit(c); fill(c); };
  window.newSaleCustomer = () => { fromSale(); of('surname').value = $('custName').value; };
})();
