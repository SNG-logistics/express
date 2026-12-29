import {readPilot,tripTotals,installed} from './revenuePilot.js';
import pool from '../config/db.js';
import {businessDate} from './accountingDays.js';

export function cents(value) {
  const [whole,part='']=String(value).replace(/^-/,'').split('.');
  return (BigInt(whole)*100n+BigInt(part.padEnd(2,'0')))*(String(value).startsWith('-')?-1n:1n);
}
export function money(value) {
  const n=value<0n?-value:value;
  return (value<0n?'-':'')+(n/100n).toLocaleString('en-US')+'.'+String(n%100n).padStart(2,'0');
}
function totals(){
  return {received:0n,paid:0n,balance:0n,investment:0n,freight:0n,cost:0n,profit:0n};
}
export function summarize(rows,wallets,trips,today){
  const all={THB:totals(),LAK:totals(),USD:totals()};
  const byTrip=new Map(trips.map(t=>[String(t.id),t]));
  for(const t of trips) t.sums={};
  for(const w of wallets){
    w.balance=cents(w.opening_balance);
    all[w.currency].balance+=w.balance;
  }
  const seen=new Map(), transfers=new Map();
  for(const r of rows){
    r.alerts=[];
    const s=all[r.currency];
    if(r.mismatch || !s) r.alerts.push('mismatch');
    if(r.source!=='L' || !s || r.day>today) continue;
    const amount=cents(r.amount);
    const incoming=['INCOME','TRANSFER_IN'].includes(r.kind);
    const delta=incoming?amount:-amount;
    s.balance+=delta;
    const wallet=wallets.find(w=>String(w.id)===String(r.wallet_id));
    if(wallet?.currency===r.currency) wallet.balance+=delta;
    if(r.cancelled || r.category==='REVERSAL') continue;
    if(r.kind.startsWith('TRANSFER')){
      const pair=transfers.get(r.transfer_group_id)||[];
      pair.push(r);
      transfers.set(r.transfer_group_id,pair);
      continue;
    }
    const key=JSON.stringify([r.day,r.kind,r.wallet_id,r.amount,r.category,r.counterparty,r.trip_id]);
    if(seen.has(key)){
      r.alerts.push('duplicate');
      const other=seen.get(key);
      if(!other.alerts.includes('duplicate')) other.alerts.push('duplicate');
    }
    seen.set(key,r);
    if(['TRIP','FREIGHT'].includes(r.category) && !r.trip_id) r.alerts.push('unlinked');
    if(r.trip_id && !byTrip.has(String(r.trip_id))) r.alerts.push('missing');
    if(r.category==='OPENING') continue;
    if(incoming) s.received+=amount;
    else s.paid+=amount;
    if(r.category==='CAPITAL_IN') s.investment+=amount;
    const revenue=incoming && ['FREIGHT','SERVICE','OTHER_INCOME'].includes(r.category);
    const expense=!incoming && ['TRIP','ADMIN'].includes(r.category);
    if(revenue || expense) s.profit+=delta;
    const freight=revenue && r.category==='FREIGHT';
    const cost=expense && (r.category==='TRIP' || r.trip_id);
    if(freight) s.freight+=amount;
    if(cost) s.cost+=amount;
    const trip=byTrip.get(String(r.trip_id));
    if(trip && (freight || cost)){
      const group=trip.sums[r.currency]??={income:0n,cost:0n,items:[]};
      if(freight) group.income+=amount;
      else {group.cost+=amount;group.items.push(r);}
    }
  }
  for(const [id,pair] of transfers){
    const [a,b]=pair;
    if(!id || pair.length!==2 || a.kind===b.kind || (a.currency===b.currency && a.amount!==b.amount))
      for(const r of pair) r.alerts.push('transfer');
  }
  return all;
}

// Operational sources stay visible even when there is no corresponding cash posting.
const required=['account_wallets','ledger_entries','expenses','accounting_history','trips','trip_orders'];
const supplemental=['payments','cod_settlements','capital_records','financial_investment_transactions','financial_old_balances'];
export async function missingTables(db=pool){
  const names=[...(installed()?['revenue_items','revenue_log','revenue_control','revenue_receipts']:[]),...required,...supplemental,'accounting_days','accounting_requests','capital_cycles'];
  const [tables]=await db.query('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?)',[names]);
  return names.filter(name=>!tables.some(t=>t.name===name));
}

export async function report(){
  const db=await pool.getConnection();
  try{
    await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const missing=await missingTables(db);
    if(missing.some(name=>required.includes(name))) return {missing,blocked:true};
    const query=async sql=>(await db.query(sql))[0];
    const wallets=await query('SELECT * FROM account_wallets ORDER BY id');
    const trips=await query(`SELECT t.id,trip_no,DATE_FORMAT(trip_date,'%Y-%m-%d') day,
      (SELECT COUNT(DISTINCT order_id) FROM trip_orders WHERE trip_id=t.id) orders_count
      FROM trips t ORDER BY t.trip_date DESC,t.id DESC`);
    const ledger=`SELECT 'L' source,l.id,DATE_FORMAT(entry_date,'%Y-%m-%d') day,l.entry_type COLLATE utf8mb4_unicode_ci kind,
      l.category COLLATE utf8mb4_unicode_ci category,l.title COLLATE utf8mb4_unicode_ci title,l.amount,l.currency COLLATE utf8mb4_unicode_ci currency,l.trip_id,l.wallet_id,l.counterparty COLLATE utf8mb4_unicode_ci counterparty,l.receipt_image COLLATE utf8mb4_unicode_ci receipt_image,
      l.created_by,l.transfer_group_id,l.order_id,h.revision,h.cancelled,
      (NOT(w.currency <=> l.currency) OR (l.expense_id IS NOT NULL AND
      (e.id IS NULL OR e.amount<>l.amount OR e.currency<>l.currency OR NOT(e.trip_id <=> l.trip_id)
       OR e.expense_date<>l.entry_date OR NOT(e.wallet_id <=> l.wallet_id)))) mismatch,l.description COLLATE utf8mb4_unicode_ci description
      FROM ledger_entries l LEFT JOIN account_wallets w ON w.id=l.wallet_id
      LEFT JOIN expenses e ON e.id=l.expense_id
      LEFT JOIN (SELECT ledger_id,CAST(MAX(id) AS CHAR) revision,MAX(action='CANCEL') cancelled FROM accounting_history GROUP BY ledger_id) h ON h.ledger_id=l.id
      UNION ALL SELECT 'E',id,DATE_FORMAT(expense_date,'%Y-%m-%d'),'EXPENSE',category,type,amount,currency,trip_id,wallet_id,paid_by,receipt_image,created_by,NULL,NULL,NULL,0,1,description
      FROM expenses e WHERE NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.expense_id=e.id)`;
    const sources={
      payments: `SELECT 'P',id,DATE_FORMAT(COALESCE(paid_at,created_at),'%Y-%m-%d'),'PAYMENT',type,status,amount,currency,NULL,NULL,NULL,NULL,NULL,NULL,order_id,NULL,0,0,ref_no FROM payments`,
      cod_settlements: `SELECT 'C',id,DATE_FORMAT(COALESCE(collected_at,created_at),'%Y-%m-%d'),'COD','COD',status,cod_amount,'THB',NULL,NULL,remitted_to,NULL,NULL,NULL,order_id,NULL,0,0,note FROM cod_settlements`,
      capital_records: `SELECT 'K',id,DATE_FORMAT(occurred,'%Y-%m-%d'),'FUND',kind,title,amount,currency,trip_id,wallet_id,NULL,CONCAT('/accounting/capital/document/',document_id),created_by,NULL,NULL,NULL,0,0,state FROM capital_records WHERE ledger_id IS NULL`,
      financial_investment_transactions: `SELECT 'I',id,DATE_FORMAT(occurred,'%Y-%m-%d'),'FUND',tx_type,state,amount,currency,NULL,NULL,NULL,CONCAT('/accounting/capital/document/',document_id),created_by,NULL,NULL,NULL,0,0,reference_no FROM financial_investment_transactions WHERE ledger_id IS NULL`,
      financial_old_balances: `SELECT 'B',id,DATE_FORMAT(created_at,'%Y-%m-%d'),'FUND',category,title,original_amount,currency,NULL,NULL,NULL,CONCAT('/accounting/capital/document/',document_id),created_by,NULL,NULL,NULL,0,0,state FROM financial_old_balances WHERE ledger_id IS NULL`,
    };
    const rows=await query([ledger,...supplemental.filter(name=>!missing.includes(name)).map(name=>sources[name])].join(' UNION ALL ')+' ORDER BY day DESC,id DESC');
    const pilot=missing.length?null:await readPilot(db,rows);
    const today=businessDate();
    const sums=summarize(rows,wallets,trips,today);
    tripTotals(pilot,trips);
    return {rows,trips,wallets,today,sums,missing,pilot};
  } finally {await db.rollback();db.release();}
}
