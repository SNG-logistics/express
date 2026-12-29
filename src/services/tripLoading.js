import { WorkflowError } from './orderWorkflowService.js';

// Call only after locking the orders. Cancelled manifests remain available for history.
export async function checkAssignment(conn, orders, allowedTrip = null) {
  const ids = orders.map(o => o.id);
  const [links] = await conn.query(
    `SELECT x.order_id,x.trip_id FROM trip_orders x JOIN trips t ON t.id=x.trip_id
     WHERE x.order_id IN (?) AND t.status NOT IN ('CANCELLED','COMPLETED') FOR UPDATE`, [ids]);
  const conflict = [...orders, ...links].find(o => o.trip_id != null && Number(o.trip_id) !== Number(allowedTrip));
  if (conflict) throw new WorkflowError(`ออเดอร์ #${conflict.order_id ?? conflict.id} อยู่รอบ #${conflict.trip_id} แล้ว ถ้าจะย้ายให้ถอดจากรอบเดิมก่อน`,409);
  return links.length > 0;
}

export async function validateScan(conn, order, tripId, handoff = false) {
  const [[trip]] = await conn.query('SELECT * FROM trips WHERE id=? FOR UPDATE',[tripId]);
  if (!trip || !['PLANNED','LOADING'].includes(trip.status) || trip.direction !== order.direction ||
      order.screening_status === 'REJECTED') throw new WorkflowError('รอบนี้รับพัสดุชิ้นนี้ไม่ได้ กรุณาตรวจรอบและสถานะพัสดุ',409);
  const assigned = await checkAssignment(conn,[order],trip.id);
  if (handoff && (!assigned || Number(order.trip_id)!==Number(trip.id)))
    throw new WorkflowError('พัสดุเปลี่ยนรอบแล้ว กรุณาโหลดหน้าใหม่',409);
  if (!assigned && trip.max_weight) {
    const [[load]] = await conn.query(
      `SELECT COALESCE(SUM(COALESCE(o.actual_weight,o.declared_weight,o.weight_kg,0)),0) total
       FROM trip_orders x JOIN orders o ON o.id=x.order_id WHERE x.trip_id=?`,[trip.id]);
    const [[cargo]] = await conn.query(
      "SELECT COALESCE(SUM(total_weight_kg),0) total FROM space_bookings WHERE trip_id=? AND status <> 'CANCELLED'",[trip.id]);
    const weight = Number(order.actual_weight ?? order.declared_weight ?? order.weight_kg ?? 0);
    if (Number(load.total)+Number(cargo.total)+weight > Number(trip.max_weight))
      throw new WorkflowError('น้ำหนักรวมของฝากส่งเกินที่รถรับได้',409);
  }
  if (!assigned) await conn.query('INSERT INTO trip_orders (trip_id,order_id) VALUES (?,?)',[trip.id,order.id]);
}
