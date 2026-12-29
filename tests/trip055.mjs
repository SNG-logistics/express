import assert from 'node:assert/strict'
import {mock} from 'node:test'
import pool from '../src/config/db.js'
import {tripAction} from '../src/services/tripProgress.js'
import {canTransitionOrder} from '../src/constants/transitions.js'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const queued=[],kicks=[]
mock.module('../src/services/notificationService.js',{exports:{
  enqueueOrderNotification:async(_,data)=>queued.push(data.orderId),
  enqueueRiderNotification:async()=>{},kickNotificationWorker:id=>kicks.push(id)
}})
const {updateStatus}=await import('../src/controllers/tripsController.js')
for(const raw of ['RETURN_TO_SENDER','RETURNED','CLOSED','CANCELLED','DELIVERED','CUSTOMS_REJECTED','COD_REMITTED','AT_DEST_WH','RIDER_ASSIGNED','ARRIVED_BORDER_WH']){
 for(const target of ['CROSSING_BORDER','ARRIVED_BORDER_WH'])assert.equal(tripAction(raw,target),'keep')
}
assert.equal(canTransitionOrder('RETURN_TO_SENDER','CROSSING_BORDER'),false)
assert.equal(tripAction('CUSTOMS_HOLD','ARRIVED_BORDER_WH'),'block')
assert.equal(tripAction('NEW','CROSSING_BORDER'),'block')
assert.equal(tripAction('CLEARED','ARRIVED_BORDER_WH'),'advance')
assert.equal(tripAction('ON_TRUCK_BORDER','CROSSING_BORDER'),'advance')
const c=await pool.getConnection()
const q=async(s,p)=>(await c.query(s,p))[0]
try{
 assert.equal((await q('SELECT DATABASE() n'))[0].n,'sng_053_qa')
 await c.beginTransaction()
 pool.query=c.query.bind(c)
 pool.getConnection=async()=>({query:pool.query,beginTransaction:()=>q('SAVEPOINT attempt'),rollback:()=>q('ROLLBACK TO attempt'),commit:()=>q('RELEASE SAVEPOINT attempt'),release(){}})
 await q("UPDATE trips SET status='DEPARTED' WHERE id=1")
 await q("UPDATE orders SET status=CASE id WHEN 1 THEN 'RETURN_TO_SENDER' WHEN 2 THEN 'ON_TRUCK' WHEN 3 THEN 'CROSSING_BORDER' ELSE 'CLOSED' END WHERE trip_id=1")
 const state=async()=> (await q('SELECT status FROM orders WHERE trip_id=1 ORDER BY id')).map(o=>o.status)
 const run=async status=>{
  const req={body:{status},params:{id:1},session:{user:{id:1}}}
  await updateStatus(req,{redirect(){}})
  return req.session.flash
 }
 const result=await run('AT_BORDER')
 assert.equal(result.type,'success',result.message)
 assert.deepEqual(await state(),['RETURN_TO_SENDER','CROSSING_BORDER','CROSSING_BORDER','CLOSED'])
 assert.deepEqual(queued,[2])
 assert.deepEqual(kicks,[2])
 await q("UPDATE orders SET status='CUSTOMS_HOLD' WHERE id=3")
 assert.equal((await run('CROSSED')).type,'error')
 assert.equal((await q('SELECT status FROM trips WHERE id=1'))[0].status,'AT_BORDER')
 assert.deepEqual(kicks,[2])
 await q("UPDATE orders SET status='CUSTOMS_CLEARED' WHERE id=3")
 assert.equal((await run('CROSSED')).type,'success')
 assert.deepEqual(await state(),['RETURN_TO_SENDER','ARRIVED_BORDER_WH','ARRIVED_BORDER_WH','CLOSED'])
 assert.deepEqual(kicks,[2,2,3])
 console.log('PASS mixed trip, return, customs hold rollback, legacy statuses, notifications')
}finally{await c.rollback();c.release();await pool.end()}
