import { createHash, randomUUID } from 'node:crypto';
import pool from '../config/db.js';
import { businessDate,validatedDate,requireOpen } from './accountingDays.js';

export const groups = {
  TECH:'ระบบและเทคโนโลยี', MARKETING:'การตลาดและโฆษณา', EQUIPMENT:'อุปกรณ์',
  LOGISTICS:'คลังสินค้าและขนส่ง', GROWTH:'ขยายกิจการ', DAILY:'หมุนเวียนประจำวัน', EMERGENCY:'ฉุกเฉิน'
};
export const labels = {
  CARRY:'ปรับยอดยกมา', INITIAL:'ทุนเจ้าของเริ่มแรก',SHARE:'ทุนผู้ถือหุ้นเดิม',ASSET:'ทรัพย์สินที่ไม่ใช่เงิน',DEBT:'หนี้อื่นที่ไม่รวมรายจ่ายค้าง',
  PAID:'บริษัทจ่ายแล้ว',DUE:'ค้างชำระ',OWNER:'เจ้าของออกแทน',DUP:'ซ้ำ ไม่นับยอด',
  ADMIN:'ดำเนินงาน',TRIP:'รอบรถ',CAPITAL:'ลงทุน',OPERATING:'ดำเนินงาน',OTHER:'อื่น ๆ',
  OWNER_IN:'เจ้าของเพิ่มทุน',SHARE_IN:'ผู้ถือหุ้นเพิ่มทุน',NEW_IN:'ผู้ร่วมลงทุนใหม่',
  OWNER_LOAN:'กู้จากเจ้าของ',LOAN:'กู้จากบุคคลอื่น',BANK:'ธนาคาร',CASH:'เงินสด',
  OP:'สำรองดำเนินงาน',SAFE:'สำรองฉุกเฉิน',BASE:'ข้อมูลตั้งต้น',OLD:'รายจ่ายเดิม',
  CHECK:'ตรวจยอด',FIX:'ขอปรับยอดเดิม',FUND:'รับเงิน',RESERVE:'เงินสำรอง',LIMIT:'จัดสรร / เพิ่มงบ',
  SPEND:'ขอเบิก',SETTLE:'ชำระหนี้เดิม',RECORDED:'บันทึกแล้ว',PENDING:'รอตรวจ / อนุมัติ',
  VERIFIED:'ตรวจแล้ว',APPROVED:'อนุมัติแล้ว',REJECTED:'ไม่อนุมัติ',VOID:'ถอนข้อมูล', ...groups
};
export const funding=['OWNER_IN','SHARE_IN','NEW_IN','OWNER_LOAN','LOAN'];
export const baseTypes=['INITIAL','SHARE','ASSET','DEBT'];
export const categories=['CAPITAL','OPERATING','OTHER'];
export const statuses=['PAID','DUE','OWNER','DUP'];
export const isManager = role=>['admin','manager','owner'].includes(role);
const loan = r=>['LOAN','OWNER_LOAN'].includes(r.subtype);
export function currencyOf(s) {
  return one(s,['THB','LAK','USD']);
}
function check(condition,msg) { if (!condition) throw new RangeError(msg); }
function one(value,allowed) {
  check(allowed.includes(value),'ตัวเลือกไม่ถูกต้อง');
  return value;
}
function field(value,max=120) {
  check(typeof value==='string' && value.trim() && value.trim().length<=max,'กรอกข้อมูลให้ครบ ความยาวไม่เกิน '+max+' ตัวอักษร');
  return value.trim();
}
const safe = n => {
  check(Number.isSafeInteger(n),'ยอดเกินขอบเขตที่รองรับ');
  return n;
};
function cents(v) {
  const str=String(v);
  check(/^-?\d{1,13}(?:\.\d{1,2})?$/.test(str),'จำนวนเงินไม่ถูกต้อง');
  const [whole,part='']=str.replace('-','').split('.');
  return safe(Number(whole+part.padEnd(2,'0'))*(str.startsWith('-')?-1:1));
}
export function decimal(n) {
  safe(n);
  return (n<0?'-':'')+Math.floor(Math.abs(n)/100)+'.'+String(Math.abs(n)%100).padStart(2,'0');
}
export const fmt = n=>decimal(n).replace(/\B(?=(\d{3})+\.)/g,',');
function money(v,zero=false) {
  check(typeof v==='string','กรุณาระบุจำนวนเงิน');
  const n=cents(v);
  check(zero?n>=0:n>0,'ตรวจสอบจำนวนเงิน');
  return n;
}
const sum=(rows,fn=r=>r.value)=>rows.reduce((total,r)=>safe(total+fn(r)),0);
const keyOf=r=>r.source_expense?'E'+r.source_expense:'R'+r.id;
const digest=s=>createHash('sha256').update(s).digest('hex');
const fingerprint=row=>[row.occurred,row.value,row.title.trim().toLowerCase().replace(/\s+/g,'')].join('|');
const plain=r=>({...r,value:cents(r.amount)});

export async function capitalView(currency,conn=pool) {
  currencyOf(currency);
  const [[cycle]]=await conn.query("SELECT c.*,DATE_FORMAT(starts,'%Y-%m-%d') AS starts FROM capital_cycles c WHERE currency=?",[currency]);
  const [events]=await conn.query(`SELECT e.*,u.name AS actor FROM capital_events e LEFT JOIN users u ON u.id=e.actor_id
    WHERE e.currency=? ORDER BY e.id DESC`,[currency]);
  const [data]=await conn.query(`SELECT r.*,DATE_FORMAT(occurred,'%Y-%m-%d') AS occurred,DATE_FORMAT(paid_on,'%Y-%m-%d') AS paid_on,
      u.name AS creator,v.name AS verifier,a.name AS approver
    FROM capital_records r LEFT JOIN users u ON u.id=r.created_by LEFT JOIN users v ON v.id=r.verified_by
    LEFT JOIN users a ON a.id=r.approved_by WHERE r.currency=? ORDER BY r.id`,[currency]);
  const records=data.map(plain);
  const active=records.filter(r=>!['REJECTED','VOID'].includes(r.state));
  const rows=kind=>active.filter(r=>r.kind===kind);
  const start=cycle?.starts||businessDate();
  const [accounts]=await conn.query(`SELECT w.id,w.name,w.is_active,
    w.opening_balance+COALESCE(SUM(IF(l.entry_date<?,IF(l.entry_type IN ('INCOME','TRANSFER_IN'),l.amount,-l.amount),0)),0) AS opening,
    w.opening_balance+COALESCE(SUM(IF(l.entry_date<=?,IF(l.entry_type IN ('INCOME','TRANSFER_IN'),l.amount,-l.amount),0)),0) AS balance
    FROM account_wallets w LEFT JOIN ledger_entries l ON l.wallet_id=w.id
    WHERE w.currency=? GROUP BY w.id,w.name,w.is_active,w.opening_balance ORDER BY w.id`,[start,businessDate(),currency]);
  const closed=cycle?.state==='CLOSED';
  const wallets=accounts.map(w=>{
    const checks=rows('CHECK').filter(r=>r.wallet_id===w.id);
    const first=checks.filter(r=>r.occurred<start).at(-1);
    const latest=checks.at(-1);
    const balance=cents(w.balance),opening=cents(w.opening);
    return {...w,balance,opening,first,latest,match:latest?.value===(closed?balance:opening)};
  });
  const [legacy]=await conn.query(`SELECT e.id AS source_expense,e.type AS title,e.amount,e.category,e.receipt_image,e.paid_by AS payer,
    l.wallet_id AS booked_wallet,l.amount AS booked_amount,
    DATE_FORMAT(COALESCE(e.expense_date,e.created_at),'%Y-%m-%d') AS occurred
    FROM expenses e LEFT JOIN ledger_entries l ON l.expense_id=e.id AND l.entry_type='EXPENSE' WHERE e.currency=? AND COALESCE(e.expense_date,DATE(e.created_at))<? ORDER BY e.id`,[currency,start]);
  const oldById=new Map(rows('OLD').map(r=>[r.source_expense,r]));
  let old=legacy.map(e=>{
    const review=oldById.get(e.source_expense);
    const item=plain(e);
    return {...item,id:review?.id,subtype:review?.subtype||(e.category==='CAPITAL'?'CAPITAL':'OPERATING'),
      settlement:review?.settlement,reason:review?.reason,document_id:review?.document_id,
      reviewed:!!review && review.value===item.value && review.occurred===e.occurred && review.title===e.title};
  });
  for (const r of rows('OLD')) if (!r.source_expense) old.push({...r,reviewed:true});
  // Closed figures are based on the exact version signed off by the approver.
  if (closed) old=JSON.parse(cycle.snapshot).old;
  for (const r of old) r.key=keyOf(r);
  for (const fix of rows('FIX').filter(x=>x.state==='APPROVED')) {
    const r=old.find(x=>x.key===fix.target_key);
    if (r) Object.assign(r,{settlement:fix.settlement,subtype:fix.subtype,value:fix.value,reason:fix.reason,fix:fix.id});
  }
  const seen=new Set();
  for (const r of old) {
    const k=fingerprint(r);
    r.duplicate=seen.has(k);
    if (r.settlement!=='DUP') seen.add(k);
  }
  // Migration 047 treated every legacy expense as a cash outflow. Only restore
  // amounts that actually hit the ledger, never unposted manual declarations.
  for (const w of wallets) {
    w.rawOpening=w.opening;
    w.adjustment=closed ? sum(rows('CARRY').filter(r=>r.wallet_id===w.id))
      : sum(old.filter(r=>r.booked_wallet===w.id && r.reviewed && ['DUE','OWNER','DUP'].includes(r.settlement)),r=>cents(r.booked_amount));
    w.opening=safe(w.rawOpening+w.adjustment);
    if (!closed) w.match=w.latest?.value===w.opening;
  }
  const counted=old.filter(r=>r.settlement!=='DUP');
  const oldTotal=sum(counted);
  const oldPaid=sum(counted.filter(r=>r.settlement==='PAID'));
  const outstanding=old.filter(r=>['DUE','OWNER'].includes(r.settlement));
  const approved=kind=>rows(kind).filter(r=>r.state==='APPROVED');
  const funds=approved('FUND');
  const base=rows('BASE');
  const initial=sum(base.filter(r=>['INITIAL','SHARE'].includes(r.subtype)));
  const assets=sum(base.filter(r=>r.subtype==='ASSET'));
  const additional=sum(funds.filter(r=>!loan(r)));
  const loans=sum(funds.filter(loan));
  const obligations=[...outstanding,...base.filter(r=>r.subtype==='DEBT'),...funds.filter(loan)].map(r=>{
    const key=keyOf(r);
    return {...r,key,settled:rows('SETTLE').find(p=>p.target_key===key)};
  });
  const unpaid=obligations.filter(r=>r.settled?.state!=='PAID');
  const debt=sum(unpaid);
  const reserves=approved('RESERVE');
  const op=sum(reserves.filter(r=>r.subtype==='OP')),emergency=sum(reserves.filter(r=>r.subtype==='SAFE'));
  const opening=sum(wallets,w=>w.opening);
  const liquid=sum(wallets,w=>w.balance);
  const bank=sum(wallets.filter(w=>w.first?.subtype==='BANK'),w=>w.balance);
  const cash=sum(wallets.filter(w=>w.first?.subtype==='CASH'),w=>w.balance);
  const limits=Object.entries(groups).map(([code,name])=>{
    const allocated=sum(approved('LIMIT').filter(r=>r.subtype===code));
    const requests=rows('SPEND').filter(r=>r.subtype===code);
    const paid=sum(requests.filter(r=>r.state==='PAID'));
    const committed=sum(requests.filter(r=>r.state==='APPROVED'));
    return {code,name,allocated,paid,committed,left:allocated-paid-committed};
  });
  const allocated=sum(limits,r=>r.allocated),spent=sum(limits,r=>r.paid),committed=sum(limits,r=>r.committed);
  const budget=safe(opening+additional+loans-sum(obligations)-op-emergency);
  const free=safe(liquid-debt-op-emergency-committed);
  const assignable=Math.min(budget-allocated,free-(allocated-spent-committed));
  const blockers=[];
  if (!wallets.length || wallets.some(w=>!w.first || w.first.value!==w.opening)) blockers.push('ตรวจยอดและแนบหลักฐานให้ตรงกับยอดยกมาทุกบัญชี');
  if (new Set(old.map(r=>r.key)).size!==old.length) blockers.push('พบการลงสมุดซ้ำในบิลเดียวกัน กรุณาตรวจบัญชีก่อนปิด');
  if (old.some(r=>!r.reviewed || (!r.receipt_image && !r.document_id))) blockers.push('ตรวจทุกรายจ่ายและแนบหลักฐานให้ครบ');
  if (old.some(r=>r.duplicate && !r.reason)) blockers.push('ระบุเหตุผลสำหรับรายการที่อาจซ้ำ');
  if (rows('OLD').some(r=>r.source_expense && !old.some(e=>e.source_expense===r.source_expense))) blockers.push('ถอนการตรวจรายการต้นฉบับที่ถูกลบ');
  const [[conflicts]]=await conn.query(`SELECT COUNT(*) AS n FROM ledger_entries l WHERE currency=? AND entry_date>=?
    AND (entry_type='EXPENSE' OR category IN ('CAPITAL_IN','LOAN_IN'))
    AND NOT EXISTS(SELECT 1 FROM capital_records r WHERE r.ledger_id=l.id)`,[currency,start]);
  if (Number(conflicts.n)) blockers.push('มีรายจ่ายหรือเงินทุนเดิมตั้งแต่วันเริ่มงบ กรุณาเลื่อนวันเริ่มหลังรายการเดิม');
  const metrics=[
    ['ทุนตั้งต้นรวมผู้ถือหุ้น',initial],['ทุนเพิ่มที่ได้รับ',additional],['เงินกู้ที่รับ',loans],['รายจ่ายเดิมทั้งหมด',oldTotal],
    ['บริษัทจ่ายเดิมแล้ว',oldPaid],['รายจ่ายเดิมเพื่อการลงทุน',sum(counted.filter(r=>r.subtype==='CAPITAL'))],
    ['รายจ่ายเดิมเพื่อดำเนินงาน',sum(counted.filter(r=>r.subtype==='OPERATING'))],
    ['รายจ่ายเดิมอื่น ๆ',sum(counted.filter(r=>r.subtype==='OTHER'))],['ผู้ถือหุ้นลงทุนเดิม',sum(base.filter(r=>r.subtype==='SHARE'))],
    ['เจ้าของสำรองจ่ายเดิม',sum(old.filter(r=>r.settlement==='OWNER'))],['เจ้าของสำรองจ่ายรอคืน',sum(unpaid.filter(r=>r.settlement==='OWNER'))],
    ['รายจ่ายค้างชำระ',sum(unpaid.filter(r=>r.settlement==='DUE'))],['หนี้คงค้างรวมทุกประเภท',debt],
    ['เงินสดตามบัญชี',cash],['เงินฝากตามบัญชี',bank],['เงินในบัญชีรวม',liquid],['ทรัพย์สินอื่นตามทะเบียนตั้งต้น',assets],
    ['สินทรัพย์สุทธิจากรายการที่บันทึก',liquid+assets-debt],['ยอดยกมาก่อนเริ่มงบ',opening],['สำรองดำเนินงาน',op],
    ['สำรองฉุกเฉิน',emergency],['งบลงทุนรอบใหม่',budget],['อนุมัติจัดสรร',allocated],['จ่ายรอบใหม่',spent],
    ['อนุมัติรอจ่าย',committed],['งบเหลือหลังกันรอจ่าย',budget-spent-committed],['จัดสรรเพิ่มได้',assignable],
    ['เงินเหลือหลังกันภาระและสำรอง',free]
  ];
  let resetPeriod=null, investors=[], oldBalances=[], periodReady=true;
  try {
    const [[activePeriod]]=await conn.query(
      `SELECT p.*,DATE_FORMAT(p.starts,'%Y-%m-%d') AS start_date,
        DATE_FORMAT(p.ends_previous,'%Y-%m-%d') AS end_previous
       FROM financial_periods p WHERE p.currency=? AND p.state='ACTIVE'
       ORDER BY p.id DESC LIMIT 1`,[currency]);
  
    if (activePeriod) {
      resetPeriod={...activePeriod,
        openingCash:cents(activePeriod.opening_cash),
        openingBank:cents(activePeriod.opening_bank)};
      const [investorRows]=await conn.query(
        `SELECT i.*,
          COALESCE(SUM(IF(t.tx_type='NEW_INVESTMENT' AND t.state='PAID',t.amount,0)),0) AS paid_new
         FROM financial_period_investors i
         LEFT JOIN financial_investment_transactions t ON t.investor_id=i.id
         WHERE i.period_id=? GROUP BY i.id ORDER BY i.name`,[activePeriod.id]);
      investors=investorRows.map(r=>({...r,
        oldConfirmed:cents(r.old_confirmed),oldPending:cents(r.old_pending),
        newInvestment:cents(r.new_investment),accumulatedConfirmed:cents(r.accumulated_confirmed),
        totalDue:cents(r.total_due),returnedAmount:cents(r.returned_amount),remainingDue:cents(r.remaining_due)}));
      const [oldRows]=await conn.query(
        `SELECT * FROM financial_old_balances WHERE period_id=? ORDER BY category,id`,[activePeriod.id]);
      oldBalances=oldRows.map(r=>({...r,original:cents(r.original_amount),remaining:cents(r.remaining_amount)}));
    }
  } catch (err) {
    // Older deployments can still display the original capital register.
    if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_FIELD_ERROR') throw err;
    console.warn('[capital] financial period unavailable', err.code);
    periodReady=false;
    resetPeriod=null;
    investors=[];
    oldBalances=[];
  }
  const summary={start,currency,initial,oldTotal,oldPaid,opening,assets,debt,old,wallets:wallets.map(w=>[w.id,w.opening,w.first?.id,w.rawOpening,w.adjustment]),base};
  const version=digest(JSON.stringify([summary,events[0]?.id,cycle?.state,wallets.map(w=>w.balance)]));
  return {currency,cycle,closed,start,summary,version,events,records,active,old,wallets,obligations,limits,metrics,blockers,
    periodReady,resetPeriod,investors,oldBalances,
    initial,oldTotal,oldPaid,opening,liquid,allocated,budget,assignable,free,committed,spent,op,emergency,debt};
}

async function evidence(conn,file,userId,unique=false) {
  check(file?.buffer?.length,'กรุณาแนบหลักฐาน');
  const bytes=file.buffer;
  const mime=bytes.subarray(0,5).toString()==='%PDF-'?'application/pdf':
    bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':
    bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':null;
  check(mime,'รับหลักฐาน PDF, PNG หรือ JPEG เท่านั้น');
  const hash=digest(bytes);
  if (unique) {
    const [[exists]]=await conn.query(`SELECT r.id FROM capital_records r JOIN capital_documents d
      ON d.id=r.payment_document OR (d.id=r.document_id AND (r.kind='FUND' OR (r.kind='CHECK' AND r.ledger_id IS NOT NULL)))
      WHERE d.digest=? AND r.state NOT IN ('REJECTED','VOID') LIMIT 1`,[hash]);
    check(!exists,'หลักฐานรับหรือจ่ายเงินจริงนี้เคยใช้แล้ว');
  }
  const [result]=await conn.query('INSERT INTO capital_documents(mime,digest,uploaded_by) VALUES (?,?,?)',[mime,hash,userId]);
  // Use bounded packets even on MariaDB hosts with max_allowed_packet = 1 MiB.
  const chunkSize=256*1024;
  for (let i=0;i<bytes.length;i+=chunkSize) {
    await conn.query('INSERT INTO capital_document_parts(document_id,part_no,content) VALUES (?,?,?)',
      [result.insertId,i/chunkSize,bytes.subarray(i,i+chunkSize)]);
  }
  return result.insertId;
}

async function post(conn,view,r,date,walletId,doc,actor) {
  await requireOpen(conn,[date]);
  const wallet=view.wallets.find(w=>w.id===walletId && w.is_active);
  check(wallet,'ไม่พบบัญชีที่เลือก');
  const deposit=r.kind==='FUND', spend=r.kind==='SPEND';
  if (!deposit) {
    check(wallet.balance>=r.value,'ยอดเงินบัญชีที่จ่ายไม่พอ');
    const [later]=await conn.query(`SELECT amount,entry_type FROM ledger_entries WHERE wallet_id=? AND entry_date>? AND entry_date<=?
      ORDER BY entry_date DESC,id DESC`,[walletId,date,businessDate()]);
    let remaining=wallet.balance-r.value;
    for (const l of later) {
      remaining+=cents(l.amount)*(['INCOME','TRANSFER_IN'].includes(l.entry_type)?-1:1);
      check(remaining>=0,'ยอดย้อนหลังไม่พอจ่าย');
    }
  }
  const category=deposit?(loan(r)?'LOAN_IN':'CAPITAL_IN'):spend?(r.settlement||'ADMIN'):'DEBT_OUT';
  const path=doc ? '/accounting/capital/document/'+doc : null;
  let expense=null;
  if (spend) {
    const [result]=await conn.query(`INSERT INTO expenses
      (category,type,description,amount,currency,wallet_id,paid_by,expense_date,receipt_image,created_by,trip_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,[category,r.title,labels[r.subtype],r.amount,view.currency,walletId,r.person||wallet.name,date,path,actor,r.trip_id]);
    expense=result.insertId;
  }
  const [result]=await conn.query(`INSERT INTO ledger_entries
    (wallet_id,entry_date,entry_type,category,title,description,amount,currency,expense_id,counterparty,receipt_image,created_by,trip_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,[walletId,date,deposit?'INCOME':'EXPENSE',category,r.title,
      'เงินทุน #'+r.id+' · '+labels[r.subtype],r.amount,view.currency,expense,r.person||(deposit?r.title:wallet.name),path,actor,r.trip_id]);
  const [[row]]=await conn.query("SELECT l.*,DATE_FORMAT(entry_date,'%Y-%m-%d') AS entry_date FROM ledger_entries l WHERE id=?",[result.insertId]);
  await conn.query("INSERT INTO accounting_history(ledger_id,action,actor_id,after_data) VALUES (?,'CREATE',?,?)",[row.id,actor,JSON.stringify(row)]);
  return result.insertId;
}

export async function transactCapital(body,user,file) {
  const currency=currencyOf(body.currency);
  const actor=Number(user.id), manager=isManager(user.role);
  check(Number.isSafeInteger(actor) && actor>0 && (manager || user.role==='finance'),'ไม่มีสิทธิ์ทำรายการ');
  const action=field(body.action,25);
  check(typeof body.requestId==='string' && /^[0-9a-f-]{36}$/.test(body.requestId),'โหลดแบบฟอร์มใหม่');
  const conn=await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
    const view=await capitalView(currency,conn);
    const {cycle,active,closed,start}=view;
    const reviewing=cycle?.state==='REVIEW';
    const today=businessDate();
    const id=Number(body.id);
    const item=active.find(r=>r.id===id);
    const inputDate=()=>{
      const d=validatedDate(body.date);
      check(d<=today,'วันที่ต้องไม่เกินวันนี้');
      return d;
    };
    const wallet=()=> {
      const result=view.wallets.find(w=>w.id===Number(body.wallet) && (w.is_active || action==='check'));
      check(result,'บัญชีไม่ถูกต้อง');
      return result;
    };
    const reason=()=>field(body.reason,500);
    const reference=()=>{
      const ref=field(body.ref,100).toUpperCase();
      check(!active.some(r=>r.reference_no?.toUpperCase()===ref || r.payment_ref?.toUpperCase()===ref),'เลขอ้างอิงซ้ำ');
      return ref;
    };
    let recordId=['void','verify','approve','reject','pay'].includes(action)?item?.id||null:null;
    const audit={};
    async function add(values) {
      const row={currency,created_by:actor,occurred:today,state:'RECORDED',...values};
      const [result]=await conn.query('INSERT INTO capital_records SET ?',[row]);
      recordId=result.insertId;
      audit.created=row;
    }
    function independent() {
      check(manager && item && item.created_by!==actor,'ต้องให้ผู้มีอำนาจคนอื่นอนุมัติ');
    }
    function latest() {
      check(view.version===body.version,'ยอดหรือข้อมูลเปลี่ยนแล้ว กรุณาตรวจสอบใหม่');
    }
    if (action==='start') {
      check(manager && !cycle,'มีรอบงบแล้วหรือไม่มีสิทธิ์');
      const date=validatedDate(body.date);
      check(date<=new Date(Date.parse(today)+86400000).toISOString().slice(0,10),'กำหนดวันเริ่มได้ไม่เกินวันพรุ่งนี้');
      await conn.query('INSERT INTO capital_cycles(currency,starts,created_by) VALUES (?,?,?)',[currency,date,actor]);
      audit.starts=date;
    } else if (action==='reset') {
      check(view.periodReady,'ยังเปิดรอบบริษัทไม่ได้ กรุณาตรวจโครงสร้างฐานข้อมูล 052');
      check(manager,'เฉพาะเจ้าของหรือผู้จัดการยืนยันการปิดรอบได้');
      const date=validatedDate(body.date);
      check(date<=new Date(Date.parse(today)+86400000).toISOString().slice(0,10),'กำหนดวันเริ่มรอบใหม่ไม่เกินวันพรุ่งนี้');
      const [[activePeriod]]=await conn.query("SELECT id FROM financial_periods WHERE currency=? AND state='ACTIVE' LIMIT 1",[currency]);
      check(!activePeriod,'มีรอบบัญชีที่เปิดอยู่แล้ว');
      const cash=money(body.cash||'0',true);
      const bank=money(body.bank||'0',true);

      const snapshotSources={
        capital_cycles:'SELECT * FROM capital_cycles WHERE currency=?',
        capital_records:'SELECT * FROM capital_records WHERE currency=?',
        capital_events:'SELECT * FROM capital_events WHERE currency=?',
        account_wallets:'SELECT * FROM account_wallets WHERE currency=?',
        ledger_entries:'SELECT * FROM ledger_entries WHERE currency=?',
        expenses:'SELECT * FROM expenses WHERE currency=?',
        accounting_history:'SELECT h.* FROM accounting_history h JOIN ledger_entries l ON l.id=h.ledger_id WHERE l.currency=?'
      };
      const snapshot={createdAt:today,currency,startDate:date,capitalView:view};
      for (const [name,sql] of Object.entries(snapshotSources)) {
        const [rows]=await conn.query(sql,[currency]);
        snapshot[name]=rows;
      }
      const snapshotText=JSON.stringify(snapshot);
      const backupDigest=digest(snapshotText);
      const [periodResult]=await conn.query(
        `INSERT INTO financial_periods
          (currency,starts,ends_previous,state,opening_cash,opening_bank,snapshot,backup_digest,created_by)
         VALUES (?,?,DATE_SUB(?,INTERVAL 1 DAY),'ACTIVE',?,?,?, ?,?)`,
        [currency,date,date,cash,bank,snapshotText,backupDigest,actor]);
      const periodId=periodResult.insertId;
      await conn.query(
        `INSERT INTO financial_period_backups(period_id,currency,digest,snapshot,created_by)
         VALUES (?,?,?,?,?)`,[periodId,currency,backupDigest,snapshotText,actor]);

      for (const r of view.obligations) {
        const category=r.settlement==='OWNER'?'OWNER_DUE':
          r.settlement==='DUE'?'INVESTOR_DUE':
          r.subtype==='DEBT'?'OTHER':'EXPENSE_PENDING';
        await conn.query(
          `INSERT INTO financial_old_balances
            (period_id,currency,category,title,original_amount,remaining_amount,state,source_key,document_id,created_by)
           VALUES (?,?,?,?,?,?,? ,?,?,?)`,
          [periodId,currency,category,r.title,r.value,r.value,'PENDING',r.key,r.document_id||null,actor]);
      }

      for (const r of view.base.filter(x=>['INITIAL','SHARE'].includes(x.subtype))) {
        await conn.query(
          `INSERT INTO financial_period_investors
            (period_id,currency,name,old_confirmed,accumulated_confirmed,created_by)
           VALUES (?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE old_confirmed=old_confirmed+VALUES(old_confirmed),
             accumulated_confirmed=accumulated_confirmed+VALUES(accumulated_confirmed)`,
          [periodId,currency,r.title,r.value,r.value,actor]);
      }
      for (const r of view.old.filter(x=>x.subtype==='CAPITAL')) {
        await conn.query(
          `INSERT INTO financial_period_investors
            (period_id,currency,name,old_pending,created_by)
           VALUES (?,?,?, ?,?)
           ON DUPLICATE KEY UPDATE old_pending=old_pending+VALUES(old_pending)`,
          [periodId,currency,r.title,r.value,actor]);
      }

      const investorName=typeof body.investor==='string'?body.investor.trim(): '';
      const investmentAmount=money(body.investment||'0',true);
      if (investorName || investmentAmount>0) {
        check(investorName && investmentAmount>0,'กรอกชื่อและยอดเงินลงทุนใหม่พร้อมกัน');
        check(investorName.length<=120,'ชื่อผู้ลงทุนยาวเกินไป');
        const reference=body.investmentRef?field(body.investmentRef,100).toUpperCase():null;
        if (reference) check(!active.some(r=>r.reference_no?.toUpperCase()===reference),'เลขอ้างอิงซ้ำ');
        const documentId=await evidence(conn,file,actor,true);
        await conn.query(
          `INSERT INTO financial_period_investors
            (period_id,currency,name,new_investment,accumulated_confirmed,created_by)
           VALUES (?,?,?, ?,0,?)
           ON DUPLICATE KEY UPDATE new_investment=new_investment+VALUES(new_investment)`,
          [periodId,currency,investorName,investmentAmount,actor]);
        const [[investor]]=await conn.query(
          'SELECT id FROM financial_period_investors WHERE period_id=? AND name=? LIMIT 1',
          [periodId,investorName]);
        await conn.query(
          `INSERT INTO financial_investment_transactions
            (investor_id,period_id,currency,tx_type,amount,occurred,reference_no,document_id,state,created_by)
           VALUES (?,?,?,?,?,?,?,?, 'PENDING',?)`,
          [investor.id,periodId,currency,'NEW_INVESTMENT',investmentAmount,date,reference,documentId,actor]);
      }
      audit.starts=date;
      audit.openingCash=decimal(cash);
      audit.openingBank=decimal(bank);
      audit.backupDigest=backupDigest;
    } else if (action==='move') {
      check(manager && reviewing,'แก้วันเริ่มได้ก่อนส่งตรวจเท่านั้น');
      const date=validatedDate(body.date);
      check(date>start && Date.parse(date)<=Date.parse(today)+86400000,'เลื่อนวันเริ่มไปข้างหน้าได้ถึงวันพรุ่งนี้');
      await conn.query('UPDATE capital_cycles SET starts=? WHERE currency=?',[date,currency]);
      audit.starts=date;
    } else if (action==='wallet') {
      check(manager && reviewing,'เพิ่มบัญชีระหว่างตรวจยอดเดิมเท่านั้น');
      const name=field(body.title);
      check(!view.wallets.some(w=>w.name===name),'ชื่อบัญชีซ้ำ');
      const [result]=await conn.query('INSERT INTO account_wallets(code,name,currency) VALUES (?,?,?)',['ACC_'+randomUUID(),name,currency]);
      audit.wallet=result.insertId;
      audit.name=name;
      const value=money(body.amount||'0',true);
      const date=new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
      const subtype=one(body.subtype,['BANK','CASH']);
      const openingRef=reference();
      const doc=await evidence(conn,file,actor,value>0);
      if (value>0) {
        await requireOpen(conn,[date]);
        const [opening]=await conn.query(`INSERT INTO ledger_entries
          (wallet_id,entry_date,entry_type,category,title,amount,currency,receipt_image,created_by)
          VALUES (?,?,'INCOME','OPENING',?,?,?,?,?)`,[result.insertId,date,'ยอดยกมา',decimal(value),currency,'/accounting/capital/document/'+doc,actor]);
        const [[row]]=await conn.query('SELECT * FROM ledger_entries WHERE id=?',[opening.insertId]);
        await conn.query("INSERT INTO accounting_history(ledger_id,action,actor_id,after_data) VALUES (?,'CREATE',?,?)",[row.id,actor,JSON.stringify(row)]);
        audit.opening=opening.insertId;
      }
      await add({kind:'CHECK',title:name,subtype,amount:decimal(value),occurred:date,wallet_id:result.insertId,
        document_id:doc,reason:openingRef,reference_no:openingRef,ledger_id:audit.opening||null});
    } else if (action==='check') {
      check(reviewing||closed,'อยู่ระหว่างอนุมัติ');
      const w=wallet();
      const day=closed?today:new Date(Date.parse(start)-86400000).toISOString().slice(0,10);
      check(!closed||today>=start,'ยังไม่เริ่มรอบใหม่');
      const subtype=one(body.subtype,['BANK','CASH']);
      check(!closed||subtype===w.first?.subtype,'ประเภทบัญชีไม่ตรงยอดตั้งต้น');
      const amount=money(body.amount,true);
      await add({kind:'CHECK',title:w.name,subtype,amount:decimal(amount),occurred:day,wallet_id:w.id,
        document_id:await evidence(conn,file,actor),reason:field(body.ref,100)});
      audit.book=decimal(closed?w.balance:w.opening);
      audit.difference=decimal(amount-(closed?w.balance:w.opening));
    } else if (action==='base') {
      check(reviewing,'ปิดรับข้อมูลเดิมแล้ว');
      const date=inputDate();
      check(date<start,'วันที่ต้องอยู่ก่อนรอบใหม่');
      await add({kind:'BASE',title:field(body.title),subtype:one(body.subtype,baseTypes),amount:decimal(money(body.amount)),
        occurred:date,reference_no:reference(),document_id:await evidence(conn,file,actor)});
    } else if (action==='old') {
      check(reviewing,'ปิดรับข้อมูลเดิมแล้ว');
      const source=body.source?view.old.find(e=>e.source_expense===Number(body.source)):null;
      check(!body.source || (source && !source.id),'รายการเดิมถูกตรวจแล้ว กรุณาถอนการตรวจก่อน');
      const date=source?.occurred||inputDate();
      check(date<start,'รายจ่ายต้องเกิดก่อนรอบใหม่');
      const settlement=one(body.settlement,statuses);
      const title=source?.title||field(body.title);
      const value=source?.value??money(body.amount);
      const duplicate=view.old.some(e=>e!==source && e.settlement!=='DUP' && fingerprint(e)===fingerprint({title,value,occurred:date}));
      const reasonText=duplicate||settlement==='DUP'?reason():null;
      check(!duplicate || source || settlement==='DUP','พบรายจ่ายซ้ำ กรุณาตรวจต้นฉบับก่อนเพิ่ม');
      await add({kind:'OLD',title,occurred:date,amount:decimal(value),subtype:one(body.subtype,categories),settlement,
        reason:reasonText,source_expense:source?.source_expense||null,reference_no:source?null:reference(),
        document_id:source?.receipt_image&&!file?null:await evidence(conn,file,actor)});
    } else if (action==='void') {
      check(reviewing && manager && item?.state==='RECORDED' && !item.ledger_id,'ถอนเฉพาะข้อมูลก่อนปิดยอดที่ยังไม่ลงบัญชี');
      audit.reason=reason();
      await conn.query("UPDATE capital_records SET state='VOID' WHERE id=?",[item.id]);
    } else if (action==='submit'||action==='close'||action==='return') {
      latest();
      if (action==='return') {
        check(manager && cycle?.state==='SUBMITTED','ไม่อยู่ระหว่างพิจารณา');
        audit.reason=reason();
        await conn.query("UPDATE capital_cycles SET state='REVIEW',submitted_by=NULL,snapshot=NULL WHERE currency=?",[currency]);
      } else {
        check(!view.blockers.length,view.blockers.join(' · '));
        const summary=JSON.stringify(view.summary);
        if (action==='submit') {
          check(reviewing,'ส่งตรวจแล้ว');
          await conn.query("UPDATE capital_cycles SET state='SUBMITTED',submitted_by=?,snapshot=? WHERE currency=?",[actor,summary,currency]);
        } else {
          check(manager && cycle?.state==='SUBMITTED' && cycle.submitted_by!==actor,'ต้องให้ผู้มีอำนาจคนอื่นปิดยอด');
          check(summary===cycle.snapshot,'ข้อมูลเดิมเปลี่ยน กรุณาส่งกลับให้ตรวจใหม่');
          for (const w of view.wallets.filter(account=>account.adjustment>0)) {
            await requireOpen(conn,[start]);
            const amount=decimal(w.adjustment);
            const [entry]=await conn.query(`INSERT INTO ledger_entries
              (wallet_id,entry_date,entry_type,category,title,description,amount,currency,created_by)
              VALUES (?,?,'INCOME','OPENING','ปรับยอดยกมา','คืนยอดบิลที่ไม่ได้จ่ายจากบัญชีบริษัท',?,?,?)`,
              [w.id,start,amount,currency,actor]);
            const [[row]]=await conn.query('SELECT * FROM ledger_entries WHERE id=?',[entry.insertId]);
            await conn.query("INSERT INTO accounting_history(ledger_id,action,actor_id,after_data) VALUES (?,'CREATE',?,?)",[row.id,actor,JSON.stringify(row)]);
            await conn.query(`INSERT INTO capital_records
              (currency,kind,title,amount,occurred,wallet_id,state,created_by,approved_by,ledger_id,document_id)
              VALUES (?,'CARRY',?,?,?,?,'APPROVED',?,?,?,?)`,
              [currency,w.name,amount,start,w.id,cycle.submitted_by,actor,entry.insertId,w.first.document_id]);
          }
          await conn.query("UPDATE capital_cycles SET state='CLOSED',closed_by=?,closed_at=NOW() WHERE currency=?",[actor,currency]);
        }
        audit.summary=view.summary;
      }
    } else {
      check(closed,'กรุณาปิดยอดเดิมก่อน');
      if (action==='confirmActual') {
        check(body.confirmed==='yes','กรุณายืนยันยอดก่อนบันทึก');
        check(['owner','admin'].includes(user.role),'ให้แอดมินยืนยันรายการในรอบนี้');
        await conn.query('INSERT INTO accounting_requests (request_id, created_by) VALUES (?, ?)',[body.requestId,actor]);
        const date=inputDate(), w=wallet(), amount=money(body.amount);
        check(date>=start,'วันที่นี้อยู่ในรอบเก่า');
        const person=field(body.person,60);
        const deposit=body.mode==='invest';
        check(!active.some(r=>r.kind===(deposit?'FUND':'SPEND') &&
          ['PENDING','VERIFIED','APPROVED'].includes(r.state) && !r.ledger_id &&
          r.value===amount && r.title===body.title),'มีรายการนี้รออยู่แล้ว เปิดดูในหน้าคำขอก่อน');
        check(deposit || body.mode==='pay','เลือกลงเงินหรือจ่ายเงิน');
        const subtype=deposit?'OWNER_IN':one(body.subtype,Object.keys(groups));
        const category=deposit?'':one(body.category,['ADMIN','TRIP','CAPITAL']);
        const tripId=category==='TRIP'?Number(body.trip):null;
        if (category==='TRIP') check(Number.isSafeInteger(tripId) && tripId>0 &&
          (await conn.query("SELECT id FROM trips WHERE id=? AND status <> 'CANCELLED'",[tripId]))[0].length,'เลือกเที่ยวรถที่ยังไม่ยกเลิก');
        if (!deposit) {
          check(amount<=view.free,'เงินที่ใช้ได้ไม่พอ');
          check(amount<=view.limits.find(l=>l.code===subtype).left,'งบส่วนนี้ไม่พอ ลองเลือกส่วนอื่นหรือตรวจวงเงิน');
        }
        const doc=file ? await evidence(conn,file,actor,true) : null;
        const values={kind:deposit?'FUND':'SPEND',subtype,title:field(body.title),amount:decimal(amount),
          occurred:date,wallet_id:w.id,settlement:category,trip_id:tripId,reference_no:'DIRECT-'+body.requestId,
          state:deposit?'APPROVED':'PAID',reason:(deposit?'คนลงเงิน · ':'คนจ่าย · ')+person,
          ...(deposit?{document_id:doc}:{paid_by:actor,paid_on:date,payment_document:doc})};
        await add(values);
        const ledger=await post(conn,view,{...values,id:recordId,value:amount,person},date,w.id,doc,actor);
        await conn.query('UPDATE capital_records SET ledger_id=? WHERE id=?',[ledger,recordId]);
        Object.assign(audit,{ledger,person,confirmedBy:actor});
      } else if (action==='fund') {
        const date=inputDate();
        check(date>=start,'วันที่รับเงินต้องอยู่ในรอบใหม่');
        await requireOpen(conn,[date]);
        await add({kind:'FUND',subtype:one(body.subtype,funding),title:field(body.title),amount:decimal(money(body.amount)),
          reference_no:reference(),occurred:date,wallet_id:wallet().id,state:'PENDING',document_id:await evidence(conn,file,actor,true)});
      } else if (action==='fix') {
        const old=view.old.find(e=>e.key===body.target);
        check(old && !active.some(r=>r.target_key===old.key && (r.kind==='SETTLE'||r.state==='PENDING')),'รายการนี้กำลังตรวจหรือชำระแล้ว');
        audit.before=old;
        await add({kind:'FIX',target_key:old.key,title:old.title,amount:decimal(money(body.amount)),subtype:one(body.subtype,categories),
          settlement:one(body.settlement,statuses),reason:reason(),state:'PENDING',document_id:await evidence(conn,file,actor)});
      } else if (action==='settle') {
        const due=view.obligations.find(r=>r.key===body.target);
        check(due && !due.settled && !active.some(r=>r.kind==='FIX' && r.state==='PENDING' && r.target_key===due.key),'หนี้นี้มีคำขอแล้ว');
        await add({kind:'SETTLE',subtype:'SETTLE',title:due.title,amount:decimal(due.value),target_key:due.key,
          reason:reason(),document_id:await evidence(conn,file,actor),state:'PENDING'});
      } else if (action==='reserve'||action==='limit'||action==='spend') {
        const kind={reserve:'RESERVE',limit:'LIMIT',spend:'SPEND'}[action];
        const subtype=one(body.subtype,kind==='RESERVE'?['OP','SAFE']:Object.keys(groups));
        const amount=money(body.amount,kind==='RESERVE');
        if (kind==='RESERVE') check(!active.some(r=>r.kind===kind && r.subtype===subtype),'กำหนดเงินสำรองนี้แล้ว');
        if (kind==='LIMIT') {
          check(active.filter(r=>r.kind==='RESERVE'&&r.state==='APPROVED').length===2,'กรุณาอนุมัติเงินสำรองทั้งสองส่วนก่อน');
          check(amount<=view.assignable,'เกินยอดจัดสรรได้');
        }
        let tripId=null;
        if (kind==='SPEND') {
          if (body.category==='TRIP') {
            tripId=Number(body.trip);
            check(Number.isSafeInteger(tripId) && tripId>0 && (await conn.query('SELECT id FROM trips WHERE id=?',[tripId]))[0].length,'ระบุรหัสเที่ยวรถที่มีอยู่');
          }
          check(today>=start && amount<=view.limits.find(l=>l.code===subtype).left,'ยังไม่เริ่มรอบหรือเกินงบที่เหลือ');
          check(amount<=999999999999,'เกินขนาดรายจ่ายที่รองรับ');
        }
        await add({kind,subtype,title:field(body.title),amount:decimal(amount),state:'PENDING',
          trip_id:tripId,settlement:kind==='SPEND'?one(body.category,['ADMIN','CAPITAL','TRIP']):'',
          reference_no:kind==='SPEND'?reference():null,document_id:kind==='SPEND'?await evidence(conn,file,actor):null});
      } else if (action==='verify') {
        check(item?.kind==='FUND' && item.state==='PENDING' && item.created_by!==actor,'ต้องให้ผู้อื่นตรวจสอบ');
        await conn.query("UPDATE capital_records SET state='VERIFIED',verified_by=? WHERE id=?",[actor,id]);
      } else if (action==='reject') {
        independent();
        check(['PENDING','VERIFIED'].includes(item.state),'คำขอไม่อยู่ระหว่างพิจารณา');
        audit.reason=reason();
        await conn.query("UPDATE capital_records SET state='REJECTED' WHERE id=?",[id]);
      } else if (action==='approve') {
        independent();
        check(item.state===(item.kind==='FUND'?'VERIFIED':'PENDING'),'สถานะไม่พร้อมอนุมัติ');
        let ledger=null;
        if (item.kind==='FUND') {
          check(item.verified_by && item.verified_by!==actor,'ผู้ตรวจและผู้อนุมัติต้องแยกกัน');
          ledger=await post(conn,view,item,item.occurred,item.wallet_id,item.document_id,actor);
        }
        if (item.kind==='LIMIT'||item.kind==='RESERVE') check(item.value<=view.assignable,'ยอดที่จัดสรรได้ไม่เพียงพอ');
        if (item.kind==='SPEND') check(item.value<=view.free && item.value<=view.limits.find(l=>l.code===item.subtype).left,'งบคงเหลือไม่พอ');
        if (item.kind==='FIX') {
          const old=view.old.find(r=>r.key===item.target_key);
          check(old,'ไม่พบรายการเดิม');
          audit.before=old;
          const delta=(['DUE','OWNER'].includes(item.settlement)?item.value:0)-(['DUE','OWNER'].includes(old.settlement)?old.value:0);
          check(delta<=0 || delta<=view.assignable,'ปรับแล้วจะเกินวงเงินที่จัดสรร');
        }
        await conn.query("UPDATE capital_records SET state='APPROVED',approved_by=?,ledger_id=? WHERE id=?",[actor,ledger,id]);
        audit.ledger=ledger;
      } else if (action==='pay') {
        check(item?.state==='APPROVED' && ['SPEND','SETTLE'].includes(item.kind),'ต้องได้รับอนุมัติก่อนจ่าย');
        const date=inputDate();
        check(date>=start && date>=item.occurred,'วันที่จ่ายต้องไม่ก่อนวันที่ขอ');
        check(view.free>=0,'เงินคงเหลือไม่พอหลังกันภาระ');
        const paymentRef=reference();
        const doc=await evidence(conn,file,actor,true);
        const w=wallet();
        const ledger=await post(conn,view,item,date,w.id,doc,actor);
        await conn.query("UPDATE capital_records SET state='PAID',paid_by=?,paid_on=?,wallet_id=?,payment_document=?,ledger_id=?,payment_ref=? WHERE id=?",
          [actor,date,w.id,doc,ledger,paymentRef,id]);
        Object.assign(audit,{ledger,date,wallet:w.id,doc,paymentRef});
      } else throw new RangeError('ไม่พบคำสั่ง');
    }
    await conn.query('INSERT INTO capital_events(currency,record_id,actor_id,action,request_id,details) VALUES (?,?,?,?,?,?)',
      [currency,recordId,actor,action,body.requestId,JSON.stringify(audit)]);
    await conn.commit();
  } catch(err) {
    await conn.rollback();
    if (err.code==='ER_DUP_ENTRY') throw new RangeError('รายการนี้บันทึกแล้ว');
    throw err;
  } finally { conn.release(); }
}
