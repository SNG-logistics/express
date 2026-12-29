import db from '../src/config/db.js'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {dayReport,saveDay,reopenPeriod,periodPlan,requireOpen,lastClose} from '../src/services/accountingDays.js'
import {createBatchEntries} from '../src/services/accountingService.js'
import {randomUUID} from 'node:crypto'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const c=await db.getConnection()
const q=async(s,p)=>(await c.query(s,p))[0]
try{
 assert.equal((await q('SELECT DATABASE() n'))[0].n,'sng_053_qa')
 await q(readFileSync('database/057-period.sql','utf8'))
 await c.beginTransaction()
 db.getConnection=async()=>({query:c.query.bind(c),beginTransaction:()=>q('SAVEPOINT op057'),commit:()=>q('RELEASE SAVEPOINT op057'),rollback:()=>q('ROLLBACK TO op057'),release(){}})
 const [{id:owner}]=await q("SELECT id FROM users WHERE role='owner' AND status='active' LIMIT 1")
 const [{id:admin}]=await q("SELECT id FROM users WHERE role='admin' AND status='active' LIMIT 1")
 const first='2026-10-31',last='2026-12-27'
 await saveDay({day:first,version:(await dayReport(first,c)).version,thb_lak:'650',usd_thb:'34'},owner,false)
 async function close(day){
   const report=await dayReport(day,c)
   const body={day,version:report.version,confirm:'yes',counted:Object.fromEntries(report.wallets.map(w=>['w'+w.id,String(w.closing)]))}
   await assert.rejects(saveDay(body,admin,true),/Owner/)
   await saveDay(body,owner,true)
 }
 await close(first)
 await close(last)
 const plan=await periodPlan(c)
 assert.equal(plan.cutoff,last)
 assert.equal(plan.options[0].start,'2026-11-01')
 const input={first:last,reason:'test',version:plan.version,confirm:'yes'}
 await assert.rejects(reopenPeriod(input,admin),/Owner/)
 await assert.rejects(reopenPeriod({...input,reason:''},owner),RangeError)
 const post=()=>createBatchEntries([{category:'SERVICE',entry_type:'INCOME',title:'QA',amount:'1',entry_date:last,wallet_id:1}],admin,randomUUID(),null,false,null,true)
 await assert.rejects(post(),/2026-12-27/)
 assert.equal(await reopenPeriod(input,owner),'2026-11-01')
 await assert.rejects(reopenPeriod(input,owner),RangeError)
 await assert.rejects(requireOpen(c,[first]),RangeError)
 await post()
 await close(last)
 await assert.rejects(reopenPeriod(input,owner),RangeError)
 await reopenPeriod({...input,first,version:(await periodPlan(c)).version},owner)
 assert.equal(await lastClose(c),null)
 const logs=await q("SELECT saved_record FROM accounting_period_events WHERE action='REOPEN' AND reason='test'")
 assert.equal(logs.length,3)
 assert(logs.every(l=>JSON.parse(l.saved_record).snapshot))
 console.log('PASS 057 owner only, nonconsecutive closes, locked writes, partial/full reopening, correction, reclose, stale requests, history')
}finally{await c.rollback();c.release();await db.end()}
