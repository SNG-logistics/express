import {createHash} from 'node:crypto'
import {withTransaction,transitionOrder,WorkflowError} from '../services/orderWorkflowService.js'
import {checkAssignment} from '../services/tripLoading.js'

export const lockedTrip=status=>['CLOSED','COMPLETED','CANCELLED'].includes(status)
const fields=['driver_name','vehicle','border_checkpoint','max_weight','notes']
const snapshot=t=>Object.fromEntries(['id','status',...fields].map(k=>[k,t[k]]))
export const tripVersion=t=>createHash('sha256').update(JSON.stringify(snapshot(t))).digest('hex')
const check=(yes,msg)=>{if(!yes)throw new RangeError(msg)}
const value=(s,n)=>{
  check(typeof s==='string'&&s.trim().length<=n,'กรุณาตรวจสอบข้อมูลและความยาว')
  return s.trim()
}

export async function correct(req,res,next){
  const {id,orderId}=req.params
  const user=req.session.user
  if(user.role!=='owner')return res.sendStatus(403)
  if(!/^[1-9]\d*$/.test(id)||(orderId!==undefined&&!/^[1-9]\d*$/.test(orderId)))return res.sendStatus(400)
  try{
    const b=req.body
    const reason=value(b.reason,500)
    check(reason,'กรุณาระบุเหตุผล')
    await withTransaction(async conn=>{
      const one=async(sql,args)=>(await conn.query(sql,args))[0][0]
      const actor=await one('SELECT role,status FROM users WHERE id=? FOR UPDATE',[user.id])
      if(actor?.role!=='owner'||actor.status!=='active')throw new WorkflowError('เฉพาะเจ้าของระบบ',403)
      const trip=await one('SELECT * FROM trips WHERE id=? FOR UPDATE',[id])
      check(trip&&tripVersion(trip)===b.version,'ข้อมูลรอบรถเปลี่ยนแล้ว กรุณาโหลดใหม่')
      let before,after
      if(orderId){
        check(trip.status==='DEPARTED'&&b.confirm==='on_truck','ต้องยืนยันว่าพัสดุอยู่บนรถที่ออกแล้วและยังไม่ถึงด่าน')
        const o=await one('SELECT o.* FROM orders o JOIN trip_orders j ON j.order_id=o.id AND j.trip_id=o.trip_id WHERE o.id=? AND o.trip_id=? FOR UPDATE',[orderId,id])
        check(o&&['RETURNED','RETURN_TO_SENDER'].includes(o.status)&&o.status===b.from&&o.direction===trip.direction&&o.screening_status!=='REJECTED','ตรวจสอบสถานะ เส้นทาง และการคัดกรอง')
        await checkAssignment(conn,[o],id)
        const held=await one("SELECT id FROM order_status_logs WHERE order_id=? AND to_status IN ('CUSTOMS_REJECTED','CUSTOMS_HOLD','COD_COLLECTED','COD_REMITTED','DELIVERED','CLOSED') LIMIT 1 FOR UPDATE",[orderId])
        check(!held,'มีประวัติศุลกากร ส่งสำเร็จ หรือรับเงิน ต้องตรวจสอบก่อน')
        before={status:o.status,job_no:o.job_no}
        await transitionOrder({orderId,toStatus:'ON_TRUCK',userId:user.id,connection:conn,force:true,notify:false,
          source:'OWNER_CORRECTION',note:'แก้สถานะคืนผู้ส่งที่บันทึกผิด · '+reason})
        after={...before,status:'ON_TRUCK'}
      }else{
        check(lockedTrip(trip.status),'ใช้ปุ่มแก้ไขปกติสำหรับรอบที่ยังเปิดอยู่')
        const driver=value(b.driver_name,120),vehicle=value(b.vehicle,80),notes=value(b.notes,2000)
        check(['NONGKHAI','MUKDAHAN','SAVANNAKHET','CHONGMEK','OTHER'].includes(b.border_checkpoint),'ตรวจสอบด่าน')
        check(typeof b.max_weight==='string'&&/^\d{1,8}(\.\d{1,2})?$/.test(b.max_weight)&&Number(b.max_weight)>0,'ตรวจสอบน้ำหนักสูงสุด')
        before=snapshot(trip)
        await conn.query('UPDATE trips SET driver_name=?,vehicle=?,border_checkpoint=?,max_weight=?,notes=? WHERE id=?',
          [driver||null,vehicle||null,b.border_checkpoint,b.max_weight,notes||null,id])
        after=snapshot(await one('SELECT * FROM trips WHERE id=?',[id]))
        check(JSON.stringify(before)!==JSON.stringify(after),'ข้อมูลไม่เปลี่ยนแปลง')
      }
      await conn.query('INSERT INTO trip_corrections(trip_id,order_id,actor_id,reason,before_data,after_data) VALUES(?,?,?,?,?,?)',
        [id,orderId??null,user.id,reason,JSON.stringify(before),JSON.stringify(after)])
    })
    req.session.flash={type:'success',message:'บันทึกการแก้ไขพร้อมประวัติแล้ว'}
  }catch(e){
    if(e instanceof WorkflowError&&e.statusCode===403)return res.sendStatus(403)
    if(!(e instanceof RangeError||e instanceof WorkflowError))return next(e)
    req.session.flash={type:'error',message:e.message}
  }
  res.redirect('/trips/'+id)
}
