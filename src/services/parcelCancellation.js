import {transitionOrder, withTransaction, WorkflowError} from './orderWorkflowService.js';

export function cancellationReason(value) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason || reason.length > 200) throw new WorkflowError('กรุณาระบุเหตุผลไม่เกิน 200 ตัวอักษร');
  return reason;
}

// Caller holds the trip lock (when attached). The order and its financial
// references are checked in the same transaction as the history entry.
export async function cancelParcel(conn, id, userId, reason, trip = null) {
  const note = trip ? 'ยกเลิกพัสดุจากรอบ ' + trip.trip_no : 'ยกเลิกพัสดุ';
  await transitionOrder({
    connection:conn, orderId:id, userId, source:'ADMIN_CANCEL', toStatus:'CANCELLED',
    note:note + ' · ' + cancellationReason(reason), updates:{trip_id:null}, force:true, notify:false,
    async validate(order, db) {
      if (!['NEW','RECEIVED_WH_TH','RECEIVED_WH_LA','ON_TRUCK'].includes(order.status) ||
          order.delivered_at || order.rider_id || order.settled_at || (order.status==='ON_TRUCK' && !trip))
        throw new WorkflowError('ยกเลิกได้เฉพาะพัสดุที่ยังไม่ออกเดินทางและยังไม่ถูกยกเลิก',409);
      if (Number(order.trip_id) !== Number(trip?.id ?? 0))
        throw new WorkflowError('รอบรถเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่',409);
      const [links]=await db.query("SELECT t.id FROM trip_orders x JOIN trips t ON t.id=x.trip_id WHERE x.order_id=? AND t.status <> 'CANCELLED' FOR UPDATE",[id]);
      if (links.length !== (trip ? 1 : 0) || (trip && Number(links[0].id)!==Number(trip.id)))
        throw new WorkflowError('ข้อมูลการผูกรอบไม่ตรงกัน กรุณาตรวจรอบรถก่อน',409);
      for (const table of ['payments','cod_settlements','billing_items','ledger_entries']) {
        const [found]=await db.query('SELECT 1 FROM ' + table + ' WHERE order_id=? LIMIT 1 FOR UPDATE',[id]);
        if (found.length) throw new WorkflowError('พัสดุ ' + order.job_no + ' มีรายการเงินหรือบิลผูกอยู่ กรุณาตรวจสอบกับฝ่ายบัญชีก่อน',409);
      }
    }
  });
  if (trip) await conn.query('DELETE FROM trip_orders WHERE trip_id=? AND order_id=?',[trip.id,id]);
}

export async function cancelOrder(req,res) {
  const id=req.params.id;
  if (!/^[1-9]\d*$/.test(id)) return res.sendStatus(400);
  try {
    await withTransaction(async conn=>{
      const reason=cancellationReason(req.body.cancel_reason);
      let trip=null;
      if(req.body.trip_id){
        const [[row]]=await conn.query('SELECT * FROM trips WHERE id=? FOR UPDATE',[req.body.trip_id]);
        if(!row || row.settled_at || !['PLANNED','LOADING'].includes(row.status))
          throw new WorkflowError('รอบรถออกแล้วหรือปิดยอดแล้ว ไม่สามารถยกเลิกพัสดุได้',409);
        trip=row;
      }
      await cancelParcel(conn,id,req.session.user.id,reason,trip);
    });
    req.session.flash={type:'success',message:'ยกเลิกพัสดุและบันทึกประวัติแล้ว'};
  } catch(err) {
    if(!(err instanceof WorkflowError)) console.error('[cancelOrder]',err.code);
    req.session.flash={type:'error',message:err instanceof WorkflowError ? err.message : 'ยกเลิกไม่สำเร็จ กรุณาตรวจสอบรายการอีกครั้ง'};
  }
  return res.redirect('/orders/'+id);
}
