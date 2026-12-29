// Keep the CSRF token out of URLs, logs and referrers. Never replay a POST.
for(const form of document.querySelectorAll('form[data-upload-actor]')){
  const button=form.querySelector('button');
  const status=document.createElement('p');
  status.setAttribute('role','alert');
  status.className='warn';
  form.append(status);
  const root='/accounting/v2';
  const lo=document.documentElement.lang==='lo';
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(button.disabled) return;
    button.disabled=true;
    status.textContent='';
    let saved=false;
    try{
      const opts={credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'manual'};
      const token=await fetch(root+'/form-token',opts);
      const data=token.ok?await token.json():null;
      if(!data?.csrf || data.actor!==form.dataset.uploadActor){
        status.textContent=lo?'ກະລຸນາເຂົ້າລະບົບອີກຄັ້ງ':'กรุณาเข้าสู่ระบบด้วยบัญชีเดิมในแท็บใหม่';
        return;
      }
      const formData=new FormData(form);
      const res=await fetch(form.action,{...opts,method:'POST',body:formData,
        headers:{'X-CSRF-Token':data.csrf,Accept:'application/json'}});
      if(!res.ok){
        if(res.headers.get('content-type')?.includes('text/plain')){
          status.textContent=await res.text();
          return;
        }
        throw new Error('Unconfirmed');
      }
      const result=await res.json();
      if(!result.saved) throw new Error('Unconfirmed');
      saved=true;
      const toOverview=formData.get('returnTo')==='overview';
      location.assign(toOverview?root+'/overview':(result.ref?root+'/proofs?ref='+encodeURIComponent(result.ref):root+'/history'));
    }catch{
      status.textContent=lo?'ກວດປະຫວັດກ່ອນລອງໃໝ່':'ยังยืนยันผลไม่ได้ ตรวจประวัติก่อนลองอีกครั้ง';
    }finally{button.disabled=saved;}
  });
}
