for(const [parent,child] of [['flow','category'],['unit','wallet']]){
  const selector=document.getElementById(parent);
  const target=document.getElementById(child);
  function sync(){
    for(const option of target.options){
      const show=child==='wallet'?option.dataset.unit===selector.value:option.parentElement===target.children[selector.selectedIndex];
      option.disabled=option.hidden=!show;
    }
    target.selectedIndex=Array.from(target.options).findIndex(o=>!o.disabled);
  }
  selector.addEventListener('change',sync);
  sync();
}
