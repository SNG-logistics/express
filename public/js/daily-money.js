(() => {
  const byId=id=>document.getElementById(id);
  const search=byId('dm-search');
  search?.addEventListener('input',()=>{
    let found=false;
    for(const row of document.querySelectorAll('.dm-line')){
      row.hidden=!row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
      if(!row.hidden) found=true;
    }
    byId('dm-none').hidden=found;
  });
  const form=byId('daily-money');
  if(!form) return;
  const f=form.elements;
  const wallet=f.wallet;
  const names={
    invest:['ใครลงเงิน','เอาเงินเข้าที่ไหน','ลงเงินไว้ทำอะไร','เช่น ทุนวิ่งรถ'],
    receive:['รับจากใคร','รับเข้าที่ไหน','ค่าส่งของอะไร','เช่น ค่าส่งรอบเช้า'],
    pay:['ใครจ่าย','ใช้เงินจากไหน','จ่ายค่าอะไร','เช่น ค่าน้ำมัน'],
    advance:['ใครเบิก','เบิกจากไหน','เบิกไปทำอะไร','เช่น ถือไว้จ่ายระหว่างทาง'],
    return:['ใครคืน','เงินอยู่ที่ใคร','คืนค่าอะไร','เช่น เงินเหลือจากวิ่งรถ']
  };
  function toggle(id,on){
    const el=byId(id);
    el.hidden=!on;
    el.querySelector('input,select').disabled=!on;
  }
  function filter(select,allowed){
    for(const option of select.options) if(option.value) option.disabled=option.hidden=!allowed(option.dataset);
    if(select.selectedOptions[0]?.disabled)select.value='';
  }
  function refresh(){
    const mode=f.mode.value,pay=mode==='pay',back=mode==='return';
    const [who,source,purpose,example]=names[mode];
    byId('who-label').querySelector('span').textContent=who;
    byId('dm-source').textContent=source;
    byId('dm-purpose').textContent=purpose;
    f.namedItem('title').placeholder=example;
    filter(wallet,d=>pay||d.held===(back?'yes':'no'));
    const data=wallet.selectedOptions[0]?.dataset||{};
    f.currency.value=data.unit||'';
    byId('dm-unit').textContent=data.unit||'';
    filter(f.destination,d=>d.unit===data.unit);
    const restricted=pay||mode==='invest';
    const closed=data.state==='CLOSED';
    toggle('who-label',!back);
    toggle('dm-dest',back);
    toggle('dm-category',pay);
    toggle('dm-trip',pay&&f.category.value==='TRIP');
    toggle('dm-group',pay&&closed&&form.dataset.admin==='true');
    const blocked=restricted&&(data.state==='SUBMITTED'||(closed&&form.dataset.admin!=='true'));
    const link=byId('dm-link');
    link.hidden=!blocked;
    link.href='/accounting/capital?currency='+data.unit+(pay?'#spend':'#fund');
    let help=mode==='advance'?'เงินยังอยู่กับคนเบิก พอใช้จริงค่อยกดจ่ายเงินจากกระเป๋าของคนนั้น':
      back?'เงินที่คืนจะกลับเข้าบัญชีบริษัท ยอดรายรับไม่เพิ่ม':
      mode==='invest'?'เงินที่ลงเพิ่มจะแยกจากค่าส่ง':'ลงเฉพาะยอดที่รับหรือจ่ายจริงแล้ว';
    if(back && ![...wallet.options].some(o=>o.value&&!o.disabled)) help='ยังไม่มีเงินที่เบิกไปถือ';
    if(blocked)help=data.state==='SUBMITTED'?'กำลังปิดรอบนี้อยู่':'เงินส่วนนี้ให้แอดมินยืนยัน หรือส่งคำขอตามเดิม';
    byId('dm-help').textContent=help;
    byId('dm-save').disabled=blocked;
    byId('dm-save').hidden=blocked;
  }
  const action=location.hash.slice(1);
  if(Object.hasOwn(names,action)) f.mode.value=action;
  form.addEventListener('change',refresh);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    refresh();
    if(byId('dm-save').disabled || !form.reportValidity())return;
    const label=form.querySelector('input[name=mode]:checked + span').textContent;
    const info=[label+' · '+Number(f.amount.value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+f.currency.value,f.date.value];
    for(const el of form.querySelectorAll('.dm-grid input,.dm-grid select')){
      if(el.disabled || el===f.amount || el===f.date) continue;
      const title=el.closest('label').firstChild.textContent.trim();
      info.push(title+'  '+(el===wallet?wallet.selectedOptions[0].dataset.name:el.selectedOptions?.[0]?.textContent||el.value));
    }
    if(!confirm(info.join('\n')+'\n\nยืนยันยอดนี้ไหม?'))return;
    byId('dm-save').disabled=true;
    const ok=document.createElement('input');
    ok.type='hidden';ok.name='confirmed';ok.value='yes';form.append(ok);
    HTMLFormElement.prototype.submit.call(form);
  });
  refresh();
})();
