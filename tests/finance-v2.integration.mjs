import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import pool from '../src/config/db.js';
import router from '../src/routes/financeV2.js';
import {report} from '../src/services/financeV2.js';
import {businessDate} from '../src/services/accountingDays.js';

const [[{db}]]=await pool.query('SELECT DATABASE() db');
assert.match(db,/^sng_v2_check_\d+_\d+$/);
assert.equal(process.env.ACCOUNTING_V2,'1');
const app=express();
app.set('view engine','ejs');
app.use(express.urlencoded({extended:false}));
app.use((req,res,next)=>{
  req.session={user:{id:1,role:req.headers.role||'admin'}};
  Object.assign(res.locals,{lang:req.query.lang||'th',csrfToken:'fixture'});
  next();
});
app.use('/accounting/v2',router);
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const url='http://127.0.0.1:'+server.address().port+'/accounting/v2/';
async function post(path,body,status=303,role='admin'){
  const r=await fetch(url+path,{method:'POST',headers:{role},redirect:'manual',body:new URLSearchParams(body)});
  assert.equal(r.status,status,await r.text());
}
try{
  const today=businessDate();
  const [trip]=await pool.query('INSERT INTO trips(trip_no,trip_date) VALUES (?,?)',[randomUUID(),today]);
  const before=(await report()).sums.THB;
  const item={entry_date:today,entry_type:'EXPENSE',category:'TRIP',title:'test',amount:'12.45',wallet_id:1,currency:'THB',requestId:randomUUID()};
  await post('entry',{...item,entry_type:'INCOME',category:'CAPITAL_IN',amount:'100',requestId:randomUUID()});
  await post('entry',item);
  await post('entry',item,422);
  let data=await report();
  const row=data.rows.find(r=>r.source==='L');
  assert.equal(data.sums.THB.profit,before.profit-1245n);
  assert.equal(data.sums.THB.balance,before.balance+8755n);
  assert.ok(row.alerts.includes('unlinked'));
  const path='revise/'+row.id;
  const link={action:'link',reason:'test',trip_id:trip.insertId,requestId:randomUUID(),revision:row.revision};
  await post(path,link,303,'finance');
  await post(path,{...link,requestId:randomUUID()},409);
  data=await report();
  const t=data.trips.find(t=>t.id===trip.insertId);
  assert.equal(t.orders_count,0);
  assert.equal(t.sums.THB.cost,1245n);
  assert.equal(data.sums.THB.balance,before.balance+8755n);
  const cancel={action:'cancel',reason:'test',revision:data.rows.find(r=>r.id===row.id).revision,requestId:randomUUID()};
  await post(path,cancel,422,'finance');
  await post(path,cancel);
  await post(path,{...cancel,requestId:randomUUID()},409);
  data=await report();
  assert.equal(data.sums.THB.balance,before.balance+10000n);
  assert.equal(data.sums.THB.profit,before.profit);
  assert.ok(data.rows.find(r=>r.id===row.id).cancelled);
  for(const lang of ['th','lo']) for(const page of ['entry','history?audit='+row.id+'&','overview','trips']){
    const r=await fetch(url+page+(page.includes('?')?'':'?')+'lang='+lang);
    const html=await r.text();
    assert.equal(r.status,200,html.slice(0,900));
    assert.match(html,/SNG EXPRESS/);
  }
  const csv=await (await fetch(url+'history?csv=1&kind=EXPENSE')).text();
  assert.ok(csv.includes('12.45')&&!csv.includes('CAPITAL_IN'));
  const lak=data.sums.LAK.balance;
  await post('transfer',{fromWalletId:1,toWalletId:2,entryDate:today,outAmount:'1.00',inAmount:'650.00',requestId:randomUUID()});
  const moved=await report();
  assert.equal(moved.sums.THB.profit,before.profit);
  assert.equal(moved.sums.THB.received,data.sums.THB.received);
  assert.equal(moved.sums.THB.paid,data.sums.THB.paid);
  assert.equal(moved.sums.THB.balance,data.sums.THB.balance-100n);
  assert.equal(moved.sums.LAK.balance,lak+65000n);
  const getConnection=pool.getConnection.bind(pool);
  const originalQuery=pool.query.bind(pool);
  let absent=['financial_investment_transactions','financial_old_balances'];
  const simulate=query=>async(sql,...args)=>{
    const result=await query(sql,...args);
    if(sql.includes('information_schema.TABLES')) result[0]=result[0].filter(t=>!absent.includes(t.name));
    else if(absent.some(name=>sql.includes(name))) throw new Error('Queried a missing table');
    return result;
  };
  pool.query=simulate(originalQuery);
  pool.getConnection=async()=>{
    const conn=await getConnection();
    return {query:simulate(conn.query.bind(conn)),rollback:()=>conn.rollback(),release:()=>conn.release()};
  };
  const partial=await report();
  assert.deepEqual(partial.sums,moved.sums);
  const overview=await fetch(url+'overview');
  assert.equal(overview.status,200);
  assert.match(await overview.text(),/FIN-SCHEMA-financial_old_balances/);
  assert.equal((await fetch(url+'history?csv=1')).status,503);
  await post('entry',item,503);
  absent=['ledger_entries'];
  const blocked=await fetch(url+'overview');
  assert.equal(blocked.status,503);
  assert.match(await blocked.text(),/FIN-SCHEMA-ledger_entries/);
  console.log('PASS '+db);
}finally{server.close();await pool.end()}
