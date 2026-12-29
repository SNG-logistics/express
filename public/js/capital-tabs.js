const capitalNav = document.getElementById('capital-nav');
if (capitalNav) {
  const panels = [...capitalNav.parentElement.children].filter(el => el.tagName === 'SECTION');
  function showCapitalPanel() {
    const id = location.hash.slice(1);
    const panel = panels.find(el => el.id === id || (id === 'spend' && el.id === 'budget')) || panels.find(el => el.id === 'overview') || panels[0];
    for (const el of panels) el.hidden = el !== panel;
    for (const link of capitalNav.querySelectorAll('a[href^="#"]')) {
      link.classList.toggle('active', link.hash === (id === 'spend' ? '#spend' : '#' + panel.id));
    }
    if (id === 'spend') {
      const form = document.getElementById('spend');
      if (form) form.open = true;
    }
    if (id) capitalNav.scrollIntoView({block:'start'});
  }
  window.addEventListener('hashchange', showCapitalPanel);
  showCapitalPanel();
  const filter = document.getElementById('request-state');
  filter.addEventListener('change', () => {
    let count = 0;
    for (const row of document.querySelectorAll('#requests [data-stage]')) {
      row.hidden = !!filter.value && row.dataset.stage !== filter.value;
      if (!row.hidden) count++;
    }
    document.getElementById('request-count').textContent = 'พบ ' + count + ' รายการ';
  });
}

const search = document.getElementById('past-search');
if (search) {
  const statusFilter = document.getElementById('past-status');
  const rows = [...document.querySelectorAll('#past details[data-pending]')].map(row => ({
    row, text: (row.querySelector('summary').textContent + ' ' + row.dataset.payer).toLowerCase()
  }));
  function filterPast() {
    const query = search.value.trim().toLowerCase();
    let shown = 0;
    for (const {row,text} of rows) {
      row.hidden = !text.includes(query) || (!!statusFilter.value && row.dataset[statusFilter.value] !== 'true');
      if (!row.hidden) shown++;
    }
    document.getElementById('past-count').textContent = 'แสดง ' + shown + ' จาก ' + rows.length + ' รายการ';
  }
  search.addEventListener('input', filterPast);
  statusFilter.addEventListener('change', filterPast);
  filterPast();
}
