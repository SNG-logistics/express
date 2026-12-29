// Keep the draft in this tab only. Never replay a POST or update revision on retry.
for (const form of document.querySelectorAll('form[data-revise]')) {
  const root = '/accounting/v2';
  const historyUrl = root + '/history?audit=' + form.dataset.revise;
  const buttons = form.querySelectorAll('button[name="action"]');
  const alert = form.querySelector('[role="alert"]');
  const tr = (th,lo) => document.documentElement.lang === 'lo' ? lo : th;
  const headers = {Accept:'application/json'};
  let busy = false;
  function warn(message,login=false) {
    alert.querySelector('span').textContent = message;
    const link = alert.querySelector('a');
    link.href = login ? '/login' : historyUrl;
    link.textContent = login ? tr('เข้าสู่ระบบในแท็บใหม่','ເຂົ້າລະບົບໃນແຖບໃໝ່') :
      tr('ตรวจประวัติล่าสุดในแท็บใหม่','ກວດປະຫວັດລ່າສຸດໃນແຖບໃໝ່');
    alert.hidden = false;
  }
  function expired() {
    warn(tr('กรุณาเข้าสู่ระบบด้วยบัญชีเดิม แล้วกลับมากดบันทึกเพื่อรับโทเคนใหม่ ข้อมูลยังอยู่ในหน้านี้',
      'ເຂົ້າລະບົບດ້ວຍບັນຊີເດີມ ແລ້ວກັບມາກົດບັນທຶກ ຂໍ້ມູນຍັງຢູ່ໜ້ານີ້'),true);
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || !event.submitter) return;
    const body = new URLSearchParams(new FormData(form));
    const revisions=body.getAll('revision');
    if(revisions.length!==1 || !/^(0|[1-9]\d{0,19})$/.test(revisions[0])){
      warn(tr('กรุณาเปิดรายการล่าสุดเพื่อตรวจรุ่นข้อมูล','ກະລຸນາເປີດລາຍການລ່າສຸດ'));
      return;
    }
    body.set('action',event.submitter.value);
    busy = true;
    alert.hidden = true;
    buttons.forEach(button=>{button.disabled=true;});
    let locked = false;
    try {
      const options = {headers,credentials:'same-origin',mode:'same-origin',redirect:'manual',cache:'no-store'};
      const token = await fetch(root+'/form-token',options);
      if (!token.ok || !token.headers.get('content-type')?.includes('application/json')) return expired();
      const {csrf,actor} = await token.json();
      if (!csrf || actor!==form.dataset.actor) return expired();
      body.set('_csrf',csrf);
      const response = await fetch(form.getAttribute('action'),{...options,method:'POST',body});
      if (response.type==='opaqueredirect' || [401,403].includes(response.status)) return expired();
      if (!response.ok) {
        locked = response.status===409;
        if (response.headers.get('content-type')?.includes('text/plain')) return warn(await response.text());
        throw new Error('Unexpected response');
      }
      const result=await response.json();
      if (result.saved!==true) throw new Error('Unconfirmed');
      if(result.changed===false){
        warn(tr('ข้อมูลเหมือนเดิม ไม่ได้เพิ่มประวัติ กรุณาเปิดรายการใหม่หากต้องการแก้ไข','ຂໍ້ມູນຄືເກົ່າ ບໍ່ໄດ້ເພີ່ມປະຫວັດ'));
        locked=true;
        return;
      }
      locked = true;
      location.assign(body.get('returnTo')==='overview'?root+'/overview':historyUrl);
    } catch {
      warn(tr('ยังยืนยันผลไม่ได้ ตรวจประวัติก่อนลองอีกครั้ง','ກະລຸນາກວດປະຫວັດກ່ອນລອງອີກຄັ້ງ'));
    } finally {
      busy = locked;
      buttons.forEach(button=>{button.disabled=locked;});
    }
  });
}
