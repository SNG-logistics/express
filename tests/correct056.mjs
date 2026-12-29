import assert from 'node:assert/strict'
import fs from 'node:fs'
import db from '../src/config/db.js'
import {correct,tripVersion} from '../src/controllers/ownerTrip.js'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const c=await db.getConnection()
const q=async(s,a)=>(await c.query(s,a))[0]
try{
 assert.equal((await q('SELECT DATABASE() n'))[0].n,'sng_053_qa')
 await q(fs.readFileSync('database/056-owner.sql','utf8'))
 await c.beginTransaction()
 db.getConnection=async()=>({query:c.query.bind(c),beginTransaction:()=>q('SAVEPOINT edit056'),rollback:()=>q('ROLLBACK TO edit056'),commit:()=>q('RELEASE SAVEPOINT edit056'),release(){}})
 const [user]=await q("SELECT id,role FROM users WHERE role='owner' AND status='active' LIMIT 1")
 const trip=async()=> (await q('SELECT * FROM trips WHERE id=1'))[0]
 const run=async(body,orderId)=>{
  const session={user}
  await correct({body,params:{id:'1',orderId},session},{redirect(){}},err=>{throw err})
  return session.flash.type
 }
 const t=await trip()
 const data={driver_name:'QA',vehicle:'QA',notes:'check',max_weight:'5000',border_checkpoint:'OTHER',version:tripVersion(t),reason:'QA'}
 assert.equal(await run(data),'success')
 assert.equal((await trip()).status,'COMPLETED')
 assert.equal(await run(data),'error')
 await q("UPDATE trips SET status='DEPARTED' WHERE id=1")
 await q("UPDATE orders SET status='RETURN_TO_SENDER' WHERE id=1")
 await q("INSERT INTO orders(job_no,direction,status,trip_id) SELECT 'TEST056-QA',direction,'RETURN_TO_SENDER',id FROM trips WHERE id=1")
 const [{id}]=await q("SELECT id FROM orders WHERE job_no='TEST056-QA'")
 await q('INSERT INTO trip_orders(trip_id,order_id) VALUES(1,?)',[id])
 const b={version:tripVersion(await trip()),reason:'QA',confirm:'on_truck',from:'RETURN_TO_SENDER'}
 assert.equal(await run(b,String(id)),'success')
 assert.equal(await run(b,String(id)),'error')
 assert.equal((await q('SELECT status FROM orders WHERE id=?',[id]))[0].status,'ON_TRUCK')
 assert.equal((await q('SELECT COUNT(*) n FROM trip_corrections WHERE order_id=?',[id]))[0].n,1)
 console.log('PASS closed edit, restore, stale form, repeat, audit')
}finally{await c.rollback();c.release();await db.end()}
