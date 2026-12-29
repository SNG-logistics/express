import assert from 'node:assert/strict'
import {randomUUID as uuid} from 'node:crypto'
import db from '../src/config/db.js'
import {books,calculate} from '../src/services/books053.js'
import {entryDetails,createBatchEntries,changeEntry} from '../src/services/accountingService.js'
import {checkFiles,storeProofs} from '../src/services/financeProofs.js'
import sharp from 'sharp'
assert.equal(process.env.DB_NAME,'sng_053_qa')
assert.equal((await db.query('SELECT DATABASE() n'))[0][0].n,'sng_053_qa')
const slip=async()=>checkFiles([{buffer:await sharp({create:{width:5,height:5,channels:3,background:'#'+uuid().slice(0,6)}}).png().toBuffer(),mimetype:'image/png'}])
try{
 const base=await books()
 const item={entry_type:'INCOME',category:'SERVICE',title:'QA',counterparty:'QA',entry_date:'2026-10-02',amount:'100',wallet_id:1}
 const request=uuid()
 const [a]=await createBatchEntries([item],1,request)
 await assert.rejects(createBatchEntries([item],1,request),/บันทึกแบบฟอร์มนี้แล้ว/)
 await assert.rejects(createBatchEntries([{...item,entry_date:'2026-09-30'}],1,uuid()),/เริ่มบัญชี/)
 const expense={...item,funding_source:'KENG',entry_type:'EXPENSE',category:'TRIP',trip_id:1,title:'น้ำมัน',amount:'10'}
 const files=await slip()
 const [b]=await createBatchEntries([expense],1,uuid(),null,false,(c,[r])=>storeProofs(c,{source:'L',id:r.ledger_id,day:item.entry_date},files,1))
 const t=(await books()).trips.find(t=>t.id==1)
 assert.equal(t.sums.THB.parts[0],1000n)
 assert.equal(t.sums.THB.spent.KENG,1000n)
 const revise=async(r,action,fields={},fn)=>changeEntry(r.ledger_id,action,{...fields,version:(await entryDetails(r.ledger_id)).version,requestId:uuid(),reason:'QA'},1,fn)
 const edit={...expense,funding_source:'FREIGHT',entry_date:'2026-10-03',amount:'20',counterparty:'QA2',title:'ค่าด่าน'}
 const replacement=await slip()
 await revise(b,'EDIT',edit,(c,r)=>storeProofs(c,{source:'L',id:r.id,day:edit.entry_date},replacement,1))
 const [[e]]=await db.query('select * from expenses where id=?',[b.expense_id])
 assert.equal(e.paid_by,'QA2')
 assert.equal(e.funding_source,'FREIGHT')
 assert.equal((await books()).totals.THB.spent.FREIGHT,2000n)
 assert.equal(e.amount,'20.00')
 assert.equal((await books()).trips.find(t=>t.id==1).sums.THB.parts[2],2000n)
 await revise(b,'CANCEL')
 await revise(a,'EDIT',{...item,wallet_id:3})
 assert.equal((await entryDetails(a.ledger_id)).rows[0].currency,'USD')
 await revise(a,'CANCEL')
 assert.deepEqual((await books()).totals,base.totals)
 assert.equal((await db.query("select count(*) n from finance_proofs where source='L' and source_id=?",[b.ledger_id]))[0][0].n,2)
 assert.equal((await db.query('select count(*) n from accounting_history where ledger_id=?',[b.ledger_id]))[0][0].n,3)
 const calc=calculate([{id:1}],[{trip_id:1,currency:'THB',price_amount:'100',paid:80,declared_weight:'2.50'}],['น้ำมัน','คนขับ','ค่าด่าน','ค่าแรง','อื่น'].map(type=>({type,trip_id:1,currency:'THB',amount:'5'})),[])
 assert.equal(calc.trips[0].sums.THB.perKg,1000n)
 assert.equal(calc.due[0].balance,2000n)
 console.log('PASS CRUD, dates, currencies, audit, duplicate, proof retention, trip cost, due')
}finally{await db.end()}
