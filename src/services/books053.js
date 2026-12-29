import {accountStart,fundingSources} from '../constants/finance.js'
import {readFileSync} from 'node:fs'
export const pairSQL=readFileSync(new URL('../../database/053-D5.sql',import.meta.url),'utf8').trim()
const active="NOT EXISTS (SELECT 1 FROM ("+pairSQL+") pairs WHERE pairs.pair_status='MATCHED' AND pairs.original_id=l.id)"
import pool from '../config/db.js'
import {cents,money} from './financeV2.js'
import {businessDate} from './accountingDays.js'
export const start=accountStart
export const excludedOrders=['CANCELLED','RETURN_TO_SENDER','RETURNED','CUSTOMS_REJECTED','SCREENING_FAILED']
const excludedSQL=excludedOrders.map(s=>"'"+s+"'").join(',')

export const labels=['ค่าน้ำมัน','ค่าคนขับ','ค่าด่าน','ค่าแรง','อื่น ๆ']
const rules=[/น้ำมัน|เชื้อเพลิง|fuel|diesel/i,/คนขับ|โชเฟอร์|driver/i,/ด่าน|ทางด่วน|toll/i,/แรง|ยกของ|labor/i]
export function calculate(trips,orders,expenses,incomes){
  const totals={},due=[]
  const group=(map,key)=>map[key]??={spent:{KENG:0n,TUI:0n,FREIGHT:0n,UNKNOWN:0n},received:0n,freight:0n,extra:0n,cost:0n,parts:[0n,0n,0n,0n,0n]}
  const index=new Map(trips.map(t=>[String(t.id),Object.assign(t,{count:0,weight:0n,sums:{},missing:0})]))
  for(const o of orders){
    const trip=index.get(String(o.trip_id))
    if(trip){
      trip.count++
      if(Number(o.declared_weight)>0) trip.weight+=cents(o.declared_weight)
      else trip.missing++
    }
    if(o.price_amount==null || !o.currency){due.push({...o,balance:null});continue}
    const price=cents(o.price_amount)
    group(totals,o.currency).freight+=price
    group(totals,o.currency).received+=cents(o.paid)
    if(trip)group(trip.sums,o.currency).freight+=price
    const balance=price-cents(o.paid)
    if(balance>0n)due.push({...o,balance})
  }
  for(const e of expenses){
    const t=index.get(String(e.trip_id))
    const kind=String(e.type??'').split(' · ')[0]
    const i=labels.includes(kind)?labels.indexOf(kind):rules.findIndex(r=>r.test(e.type))
    for(const map of t?[totals,t.sums]:[totals]){
      const g=group(map,e.currency)
      g.cost+=cents(e.amount)
      g.spent[e.funding_source||"UNKNOWN"]+=cents(e.amount)
      g.parts[i<0?4:i]+=cents(e.amount)
    }
  }
  for(const r of incomes)group(totals,r.currency).extra+=cents(r.amount)
  for(const t of trips)for(const g of Object.values(t.sums))
    g.perKg=t.weight&&!t.missing?(g.cost*100n+t.weight/2n)/t.weight:null
  return {trips,totals,due,labels,money,start}
}
export const activeExpense=`NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.expense_id=e.id AND NOT (${active}))`
export async function reportRows(from=start,to=businessDate()){
  if(from<start)from=start
  const db=await pool.getConnection()
  const dates=[from,to]
  const read=async sql=>(await db.query(sql,dates))[0]
  try{
    await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
    const trips=await read("SELECT id,trip_no,DATE_FORMAT(trip_date,'%Y-%m-%d') day FROM trips WHERE status<>'CANCELLED' AND trip_date BETWEEN ? AND ? ORDER BY trip_date DESC,id DESC")
    const orders=await read(`SELECT DATE_FORMAT(t.trip_date,'%Y-%m-%d') fx_day,o.id,o.job_no,o.trip_id,COALESCE(NULLIF(o.actual_weight,0),o.declared_weight) declared_weight,c.name customer,o.price_amount,o.price_currency currency,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.type='freight' AND p.status='PAID' AND p.order_id=o.id AND BINARY p.currency=BINARY o.price_currency),0)
      +COALESCE((SELECT SUM(r.amount) FROM revenue_receipts r WHERE r.order_id=o.id AND r.payment_id IS NULL AND BINARY r.currency=BINARY o.price_currency),0) paid
      FROM orders o LEFT JOIN customers c ON c.id=o.sender_id JOIN trips t ON t.id=o.trip_id
      WHERE o.status NOT IN (${excludedSQL}) AND t.status<>'CANCELLED' AND t.trip_date BETWEEN ? AND ?`)
    const expenses=await read(`SELECT DATE_FORMAT(COALESCE(t.trip_date,e.expense_date),'%Y-%m-%d') fx_day,e.category,e.funding_source,e.trip_id,e.type,e.amount,e.currency FROM expenses e LEFT JOIN trips t ON t.id=e.trip_id
      WHERE ${activeExpense} AND COALESCE(t.trip_date,e.expense_date) BETWEEN ? AND ? AND (t.status IS NULL OR t.status<>'CANCELLED')`)
    const incomes=await read(`SELECT DATE_FORMAT(l.entry_date,'%Y-%m-%d') fx_day,currency,amount FROM ledger_entries l WHERE ${active} AND entry_type='INCOME' AND category IN ('SERVICE','OTHER_INCOME') AND entry_date BETWEEN ? AND ?`)
    const funds=await read(`SELECT l.id,l.title,l.amount,l.currency,l.counterparty,l.receipt_image,DATE_FORMAT(l.entry_date,'%Y-%m-%d') day,
      (SELECT MAX(id) FROM finance_proofs WHERE source='L' AND source_id=l.id) proof
      FROM ledger_entries l WHERE l.category='CAPITAL_IN' AND ${active} AND l.entry_date BETWEEN ? AND ? ORDER BY l.id DESC`)
    return {trips,orders,expenses,incomes,funds}
  } finally {await db.rollback();db.release()}
}

export function tripFigures(trip,orders,expenses){
  const linked=new Map()
  for(const o of orders){
    if(String(o.trip_id)!==String(trip.id)||excludedOrders.includes(o.status))continue
    linked.set(o.id,{...o,currency:o.price_currency,paid:'0',declared_weight:Number(o.actual_weight)>0?o.actual_weight:o.declared_weight})
  }
  return calculate([{id:trip.id}],[...linked.values()],expenses,[]).trips[0]
}
export async function books(){
  const {trips,orders,expenses,incomes,funds}=await reportRows()
  const report=calculate(trips,orders,expenses,incomes)
  return {...report,funds,...sourceSummary(report.totals,funds)}
}

export function sourceSummary(totals,funds){
  const unassigned=[]
  const sources=[]
  const amounts=new Map()
  for(const f of funds){
    const key=['TUI','KENG'].find(k=>fundingSources[k]===f.counterparty)
    if(!key||(!f.proof&&!f.receipt_image?.trim())){unassigned.push(f);continue}
    const id=key+'-'+f.currency
    amounts.set(id,(amounts.get(id)||0n)+cents(f.amount))
  }
  for(const [key,label] of Object.entries({...fundingSources,UNKNOWN:'ยังไม่ระบุ'})){
    for(const currency of ['THB','LAK','USD']){
      const group=totals[currency]
      const incoming=key==='FREIGHT'?group?.received:amounts.get(key+'-'+currency)
      const spent=group?.spent[key]??0n
      if(spent||incoming||currency==='THB'&&key!=='UNKNOWN'){
        sources.push({key,label,currency,spent,incoming:incoming??0n,known:incoming!=null})
      }
    }
  }
  return {sources,unassigned}
}
