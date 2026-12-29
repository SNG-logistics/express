import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import ejs from 'ejs'
import pool from '../src/config/db.js'
import {books,pairSQL} from '../src/services/books053.js'

const root=new URL('../',import.meta.url)
const read=path=>readFileSync(new URL(path,root),'utf8')
const required={
  accounting_period_events:'id action business_date actor_id reason saved_record recorded_at',
  trip_corrections:'id trip_id order_id actor_id reason before_data after_data recorded_at',
  orders:'id job_no sender_id trip_id actual_weight declared_weight price_amount price_currency status',
  trips:'id trip_no trip_date status',trip_orders:'order_id trip_id',customers:'id name',
  expenses:'id funding_source trip_id type category description expense_date paid_by receipt_image wallet_id amount currency created_by',
  ledger_entries:'id entry_date entry_type category title description receipt_image trip_id order_id expense_id wallet_id amount currency counterparty created_by transfer_group_id',
  account_wallets:'id name code opening_balance currency is_active',
  capital_cycles:'currency state starts',capital_records:'ledger_id',
  payments:'id type status order_id currency amount', users:'id name role',
  exchange_rates:'id pair rate created_at'
}
for(const [,table,body] of read('database/053-schema.sql').matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`\s*\(([\s\S]+?)\) ENGINE/g)){
  required[table]=[...body.matchAll(/^\s*`(\w+)`/gm)].map(m=>m[1]).join(' ')
}
const db=await pool.getConnection()
const query=async(sql,args)=>(await db.query(sql,args))[0]
try{
  for(const page of ['books053','accounting','accounting-entry','accounting-history','components/sidebar','owner-center','trips/detail','expenses/new','expenses/index','accounting-days']){
    ejs.compile(read('views/'+page+'.ejs'),{filename:page})
  }
  await query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
  const columns=await query('SELECT TABLE_NAME t,COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()')
  const keys=new Set(columns.map(r=>r.t+'.'+r.c))
  const missing=Object.entries(required).flatMap(([t,cols])=>cols.split(' ').map(c=>t+'.'+c)).filter(k=>!keys.has(k))
  if(missing.length)throw Error('Missing columns: '+missing.join(', '))
  const checks=read('database/053-check.sql').split(';').map(s=>s.trim()).filter(Boolean)
  const failures=[]
  console.log('053-D5 REVERSALS')
  console.table(await query(pairSQL))
  console.log('CAPITAL after matched reversals, pending evidence review')
  console.table(await query(`SELECT l.counterparty,l.currency,SUM(l.amount) net_capital
    FROM ledger_entries l WHERE l.category='CAPITAL_IN' AND NOT EXISTS
    (SELECT 1 FROM (${pairSQL}) p WHERE p.pair_status='MATCHED' AND p.original_id=l.id)
    GROUP BY l.counterparty,l.currency`))
  for(const [i,sql] of checks.entries()){
    const rows=await query(sql)
    if(i<3)console.table(rows)
    if(i===1&&(rows.length!==1||Number(rows[0].enabled)!==0))throw Error('Revenue Pilot must be OFF')
    if(i>=3&&rows.length){
      if(i!==4)failures.push('query '+(i+1)+' flagged '+rows.length+' rows')
      if(i!==4)console.table(rows.slice(0,5))
    }
    if(i===4&&rows.length){
      const details=await query(`SELECT l.id ledger,l.expense_id expense,
        DATE_FORMAT(l.entry_date,'%Y-%m-%d') day,l.category,
        CASE WHEN l.expense_id IS NULL THEN 'NO_LINK'
          WHEN e.id IS NULL THEN 'MISSING_EXPENSE'
          ELSE CONCAT_WS('+',IF(e.amount<>l.amount,'AMOUNT',NULL),
            IF(BINARY e.currency<>BINARY l.currency,'CURRENCY',NULL),
            IF(NOT(e.trip_id<=>l.trip_id),'TRIP',NULL)) END reason,
        l.amount ledger_amount,e.amount expense_amount,l.currency ledger_ccy,e.currency expense_ccy,
        l.trip_id ledger_trip,e.trip_id expense_trip
        FROM (${sql}) bad JOIN ledger_entries l ON l.id=bad.id
        LEFT JOIN expenses e ON e.id=l.expense_id ORDER BY l.id`)
      const groups=new Map()
      for(const row of details){
        const period=row.day==null?'NO_DATE':row.day<'2026-10-01'?'BEFORE':'IN_PERIOD'
        const key=[period,row.reason,row.category,row.ledger_ccy].join('/')
        if(!groups.has(key))groups.set(key,{period,reason:row.reason,category:row.category,currency:row.ledger_ccy,count:0,examples:[]})
        const group=groups.get(key)
        group.count++
        if(group.examples.length<2)group.examples.push(row)
      }
      console.log('EXPENSE DIAGNOSTICS 053')
      for(const period of ['BEFORE','IN_PERIOD','NO_DATE']){
        const count=[...groups.values()].filter(g=>g.period===period).reduce((n,g)=>n+g.count,0)
        if(count)failures.push('expense '+period+'='+count)
      }
      if(details.length!==rows.length)throw Error('Expense diagnostic row count mismatch')
      if(details.some(r=>r.reason==='NO_LINK'&&r.day>='2026-10-01')){
        console.table(await query(read('database/053-D4.sql')))
      }
      console.table([...groups.values()].map(({examples,...summary})=>summary))
      for(const g of groups.values())console.log(JSON.stringify(g.examples))
    }
  }
  console.log('CAPITAL REVIEW 053 - attachments are not verification')
  console.table(await query(`SELECT l.id,DATE_FORMAT(l.entry_date,'%Y-%m-%d') day,
    l.counterparty,l.amount,l.currency,l.receipt_image IS NOT NULL AND l.receipt_image<>'' legacy_slip,
    (SELECT COUNT(*) FROM finance_proofs p WHERE p.source='L' AND p.source_id=l.id) proofs
    FROM ledger_entries l WHERE l.category='CAPITAL_IN' ORDER BY l.entry_date,l.id`))

  for(const key of ['ACCOUNTING_V2','REVENUE_PILOT']){
    if(process.env[key]==='1')throw Error(key+' must be OFF')
  }
  const proofs=await query('SELECT id,digest FROM finance_proofs')
  for(const f of proofs){
    const hash=createHash('sha256')
    for(const part of await query('SELECT content FROM finance_proof_parts WHERE proof_id=? ORDER BY part_no',[f.id]))hash.update(part.content)
    if(hash.digest('hex')!==f.digest)throw Error('Proof checksum failed #'+f.id)
  }
  const report=await books()
  if(failures.length)throw Error(failures.join('; '))
  console.log('PASS 053–058',process.version,{proofs:proofs.length,trips:report.trips.length,outstanding:report.due.length})
}catch(e){
  console.error('STOP 053',e.code||e.message)
  process.exitCode=1
}finally{
  try{await db.rollback()}finally{db.release();await pool.end()}
}
