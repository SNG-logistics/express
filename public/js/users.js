(() => {
  const root=document.querySelector('#staff');
  const search=root.querySelector('[type=search]');
  const filters=root.querySelectorAll('[data-filter]');
  let mode='all';
  function filter(){
    let count=0;
    for(const item of root.querySelectorAll('article')){
      const matches=mode==='all'||mode===item.dataset.status||(mode==='missing'&&item.dataset.missing==='true');
      item.hidden=!matches||!item.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
      if(!item.hidden) count++;
    }
    root.querySelector('#noStaff').hidden=count>0;
  }
  search.addEventListener('input',filter);
  for(const button of filters) button.onclick=()=>{
    mode=button.dataset.filter;
    for(const other of filters) other.setAttribute('aria-pressed',String(other===button));
    filter();
  };
  for(const button of root.querySelectorAll('[data-open]')) button.onclick=()=>document.getElementById(button.dataset.open).showModal();
  for(const modal of root.querySelectorAll('dialog')){
    modal.querySelector('[data-close]').onclick=()=>modal.close();
    modal.onclose=()=>modal.querySelector('form').reset();
  }
})();
