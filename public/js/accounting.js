function openFinanceForm() {
  const target = document.getElementById(location.hash.slice(1));
  if (target?.tagName === 'DETAILS') {
    target.open = true;
    target.scrollIntoView({block:'start'});
  }
}
window.addEventListener('hashchange', openFinanceForm);
openFinanceForm();
const list = document.getElementById('batch-items');
if (list) {
  const template = list.firstElementChild.cloneNode(true);
  document.getElementById('add-entry').onclick = () => {
    if (list.children.length >= 20) return;
    const row = template.cloneNode(true);
    for (const field of row.querySelectorAll('[name]')) {
      field.name = field.name.replace('[0]', '[' + list.children.length + ']');
    }
    list.append(row);
    row.querySelector('select').focus();
  };
  document.getElementById('remove-entry').onclick = () => {
    if (list.children.length > 1) list.lastElementChild.remove();
  };
  list.addEventListener('change', event => {
    if (!event.target.matches('[data-category]')) return;
    const row = event.target.closest('fieldset');
    row.querySelector('[data-trip]').required = event.target.value === 'TRIP';
  });
}
