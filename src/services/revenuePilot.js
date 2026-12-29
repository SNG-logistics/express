import {randomUUID,createHash} from 'node:crypto';
import pool from '../config/db.js';
import {protectCapital} from './capitalGuard.js';
import {claimRequest} from './accountingService.js';
import {businessDate,validatedDate,requireOpen} from './accountingDays.js';

export const installed=()=>false;
const check=(ok,msg)=>{if(!ok)throw new RangeError(msg)};
const minor=x=>BigInt(String(x).split('.')[0])*100n+BigInt((String(x).split('.')[1]||'').padEnd(2,'0'));
const safeId=x=>/^[1-9]\d*$/.test(String(x)) && Number.isSafeInteger(Number(x));
const runId=()=>'FIN-'+randomUUID();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const log=(db,id,event,actor,order,data)=>db.query(
  'INSERT INTO revenue_log(run_id,event,actor_id,order_id,details) VALUES(?,?,?,?,?)',
  [id,event,actor??null,order??null,JSON.stringify(data)]);
export async function incident(err,actor,operation){
  if(err.incident)return err.incident;
  const id=err.incident=runId();
  console.error(id,operation,err.code||err.name,err.message);
  try{await log(pool,id,'ERROR',actor,null,{operation,error:err instanceof RangeError?err.message:err.code||err.name})}
  catch{console.error(id,'revenue_log unavailable')}
  return id;
}
async function transaction(event,actor,work){
  const id=runId();
  let db;
  try{
    check(installed(),'ยังไม่เปิดใช้งาน Revenue Auto Pilot');
    db=await pool.getConnection();
    await db.beginTransaction();
    const [[state]]=await db.query('SELECT * FROM revenue_control WHERE id=1 FOR UPDATE');
    check(state,'ไม่พบการตั้งค่า Revenue Auto Pilot');
    const result=await work(db,state,id);
    await log(db,id,event,actor,null,result);
    await db.commit();
    return result;
  }catch(err){
    if(db)await db.rollback().catch(()=>{});
    if(db){db.release();db=null}
    await incident(err,actor,event);
    throw err;
  }finally{db?.release()}
}

const sourceSQL=`SELECT o.id order_id,o.job_no,o.status,o.trip_id assigned,o.price_currency currency,
 o.price_amount amount,o.cod_amount, t.id trip_id,t.trip_no,DATE_FORMAT(t.trip_date,'%Y-%m-%d') day,
 o.declared_weight weight,
 (SELECT COUNT(*) FROM trip_orders j WHERE j.order_id=o.id AND j.trip_id=o.trip_id) linked
 FROM orders o LEFT JOIN trips t ON t.id=o.trip_id AND t.status<>'CANCELLED'`;

export function diffOrders(orders,items){
  const old=new Map(items.map(r=>[String(r.order_id),r]));
  const changes=[],issues=[];
  for(const o of orders){
    const prior=old.get(String(o.order_id));
    old.delete(String(o.order_id));
    const active=o.status!=='CANCELLED' && o.trip_id!=null;
    if(active && (Number(o.linked)!==1 || !['THB','LAK'].includes(o.currency) ||
       o.amount==null || Number(o.amount)<0)){
      issues.push({order_id:o.order_id,reason:'ตรวจการผูกรถ ราคา หรือสกุลเงิน'});continue;
    }
    if(!active && !prior?.trip_id)continue;
    if(active && prior && String(o.trip_id)===String(prior.trip_id) && prior.currency===o.currency && minor(o.amount)===minor(prior.amount))continue;
    changes.push({order:o,before:prior||null,after:active?{trip_id:o.trip_id,currency:o.currency,amount:o.amount}:null});
  }
  for(const r of old.values())if(r.trip_id)changes.push({order:{order_id:r.order_id},before:r,after:null});
  return {changes,issues};
}

async function plan(db){
  const [orders]=await db.query(sourceSQL+' WHERE o.trip_id IS NOT NULL ORDER BY o.id');
  const [items]=await db.query('SELECT order_id,trip_id,amount,currency,revision FROM revenue_items WHERE trip_id IS NOT NULL ORDER BY order_id');
  const diff=diffOrders(orders,items);
  const [review]=await db.query(`SELECT l.order_id, l.id source_id, 'L' source
    FROM ledger_entries l LEFT JOIN revenue_receipts rr ON rr.ledger_id=l.id
    WHERE l.entry_type='INCOME' AND l.category='FREIGHT' AND l.trip_id IS NOT NULL AND rr.ledger_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM accounting_history h WHERE h.ledger_id=l.id AND h.action='CANCEL')
    UNION ALL SELECT p.order_id,p.id,'P' FROM payments p LEFT JOIN revenue_receipts r ON r.payment_id=p.id
    WHERE p.type='freight' AND p.status='PAID' AND r.payment_id IS NULL ORDER BY source,source_id`);
  for(const row of review)diff.issues.push({...row,reason:row.source+'#'+row.source_id+' รอตรวจการจับคู่'});
  return {...diff,token:hash(diff)};
}
export async function preview(){
  const db=await pool.getConnection();
  try{await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');return await plan(db)}
  finally{await db.rollback();db.release()}
}
async function apply(db,id,actor,{changes,issues}){
  for(const issue of issues){
    const [[prior]]=await db.query("SELECT id FROM revenue_log WHERE event='REVIEW' AND details=? LIMIT 1",[JSON.stringify(issue)]);
    if(!prior)await log(db,id,'REVIEW',actor,issue.order_id,issue);
  }
  for(const {order,before,after} of changes){
    const key=order.order_id;
    const [[current]]=await db.query(sourceSQL+' WHERE o.id=? FOR UPDATE',[key]);
    if(after){
      check(current && current.status!=='CANCELLED' && current.trip_id===after.trip_id && current.currency===after.currency &&
        current.amount===after.amount && Number(current.linked)===1,'ข้อมูลออเดอร์เปลี่ยน กรุณาตรวจใหม่');
    }else check(!current?.trip_id || current.status==='CANCELLED','การผูกรถเปลี่ยน กรุณาตรวจใหม่');
    const [receipts]=await db.query('SELECT currency,amount FROM revenue_receipts WHERE order_id=?',[key]);
    if(receipts.length && (!after || receipts.some(r=>r.currency!==after.currency) ||
      receipts.reduce((s,r)=>s+minor(r.amount),0n)>minor(after.amount))){
      await log(db,id,'REVIEW',actor,key,{reason:'มีเงินรับแล้ว ตรวจสอบการคืนหรือจัดสรรเงิน',before,after});
    }
    if(before)await log(db,id,'REVERSE',actor,key,before);
    if(after)await log(db,id,'ACCRUE',actor,key,after);
    await db.query(`INSERT INTO revenue_items(order_id,trip_id,currency,amount) VALUES(?,?,?,?)
      ON DUPLICATE KEY UPDATE trip_id=VALUES(trip_id),currency=VALUES(currency),amount=VALUES(amount),revision=revision+1`,
      [key,after?.trip_id??null,(after||before).currency,after?.amount??'0.00']);
  }
  await db.query('UPDATE revenue_control SET last_check=NOW() WHERE id=1');
  return {changed:changes.length,issues:issues.length};
}
export function sync(event='TIMER',actor=null,form=null){
  return transaction(event,actor,async(db,state,id)=>{
    if(form){
      await claimRequest(db,form.requestId,actor);
      if(event==='SWITCH'){
        check(String(state.version)===String(form.version) && ['0','1'].includes(form.enabled),'สถานะเปลี่ยนแล้ว');
        await db.query('UPDATE revenue_control SET enabled=?,version=version+1 WHERE id=1',[form.enabled]);
        const result=form.enabled==='1'?await apply(db,id,actor,await plan(db)):{};
        return {enabled:form.enabled,...result};
      }
    }else if(!state.enabled)return {paused:true};
    const proposal=await plan(db);
    if(form)check(proposal.token===form.token,'ข้อมูลเปลี่ยน กรุณาพรีวิวใหม่');
    return apply(db,id,actor,proposal);
  });
}

export async function confirmReceipt(body,actor){
  return transaction('CONFIRM',actor,async(db,state,id)=>{
    check(safeId(body.order_id)&&safeId(body.wallet_id)&&safeId(actor)&&body.confirmed==='yes','กรุณายืนยันการรับเงินจริง');
    await claimRequest(db,body.requestId,actor);
    const [wallets]=await db.query('SELECT id,currency,is_active FROM account_wallets ORDER BY id FOR UPDATE');
    const [[o]]=await db.query(sourceSQL+' WHERE o.id=? FOR UPDATE',[body.order_id]);
    check(o?.trip_id && Number(o.linked)===1 && o.status!=='CANCELLED' && String(o.trip_id)===body.trip_id,'รอบรถเปลี่ยนหรือยกเลิกแล้ว');
    const [[item]]=await db.query('SELECT * FROM revenue_items WHERE order_id=? FOR UPDATE',[o.order_id]);
    check(item?.trip_id===o.trip_id && String(item.revision)===body.revision && item.currency===o.currency &&
      item.amount===o.amount && ['THB','LAK'].includes(o.currency),'ตรวจรายได้รอรับใหม่ก่อนบันทึก');
    check(wallets.some(w=>String(w.id)===body.wallet_id && w.is_active && w.currency===o.currency),'เลือกกระเป๋าตรงสกุลเงิน');
    const [allocated]=await db.query('SELECT amount,currency FROM revenue_receipts WHERE order_id=? FOR UPDATE',[o.order_id]);
    const prior=allocated.reduce((s,r)=>s+minor(r.amount),0n);
    check(allocated.every(r=>r.currency===o.currency) && String(prior)===body.paid,'ยอดรับเปลี่ยน กรุณาตรวจใหม่');
    if(body.ledger_id){
      check(safeId(body.ledger_id) && ['transfer','cash'].includes(body.method),'เลือกวิธีรับเงินจริง');
      const [[l]]=await db.query(`SELECT l.* FROM ledger_entries l
        WHERE l.id=? AND l.entry_type='INCOME' AND l.category='FREIGHT'
        AND NOT EXISTS(SELECT 1 FROM accounting_history h WHERE h.ledger_id=l.id AND h.action='CANCEL')
        AND NOT EXISTS(SELECT 1 FROM revenue_receipts r WHERE r.ledger_id=l.id) FOR UPDATE`,[body.ledger_id]);
      check(l && l.trip_id===o.trip_id && (!l.order_id || l.order_id===o.order_id) && l.currency===o.currency &&
        l.amount===body.amount && String(l.wallet_id)===body.wallet_id && minor(l.amount)>0n &&
        prior+minor(l.amount)<=minor(o.amount),'รายการเดิมเปลี่ยนหรือยอดไม่ตรง');
      const [unlinked]=await db.query(`SELECT p.id FROM payments p LEFT JOIN revenue_receipts r ON r.payment_id=p.id
        WHERE p.order_id=? AND p.type='freight' AND p.status='PAID' AND r.payment_id IS NULL FOR UPDATE`,[o.order_id]);
      check(!unlinked.length,'พบ Payment เดิม ต้องตรวจสอบก่อนจับคู่');
      await db.query(`INSERT INTO revenue_receipts(ledger_id,order_id,trip_id,method,currency,amount,reference_no,request_id,actor_id)
        VALUES(?,?,?,?,?,?,?,?,?)`,[l.id,o.order_id,o.trip_id,body.method,l.currency,l.amount,'L#'+l.id,body.requestId,actor]);
      const result={ledgerId:l.id,orderId:o.order_id,trip:o.trip_id,method:body.method,amount:l.amount,currency:l.currency};
      await log(db,id,'MATCH',actor,o.order_id,result);
      return result;
    }
    const [unmatched]=await db.query(`SELECT l.id FROM ledger_entries l LEFT JOIN revenue_receipts r ON r.ledger_id=l.id
      WHERE l.entry_type='INCOME' AND l.category='FREIGHT' AND r.ledger_id IS NULL AND l.currency=? AND
      NOT EXISTS(SELECT 1 FROM accounting_history h WHERE h.ledger_id=l.id AND h.action='CANCEL') AND
      (l.order_id=? OR (l.order_id IS NULL AND l.trip_id=?)) FOR UPDATE`,[o.currency,o.order_id,o.trip_id]);
    check(!unmatched.length,'พบรายรับเดิมที่ยังไม่จับคู่ ห้ามรับเงินซ้ำ');
    const [paid]=await db.query(`SELECT p.*,DATE_FORMAT(p.paid_at,'%Y-%m-%d') day,r.ledger_id
      FROM payments p LEFT JOIN revenue_receipts r ON p.id=r.payment_id
      WHERE p.order_id=? AND p.type='freight' AND p.status='PAID' ORDER BY p.id FOR UPDATE`,[o.order_id]);
    const existing=paid.find(p=>!p.ledger_id);
    check(existing?String(existing.id)===body.payment_id:!body.payment_id,'ตรวจ Payment เดิมก่อนบันทึก');
    const method=existing?.method??body.method;
    const amount=String(existing?.amount??body.amount);
    const day=validatedDate(existing?existing.day:body.day);
    const ref=String(existing?.ref_no||body.reference||'').trim();
    if(!existing)check(/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time) &&
      Date.parse(day+'T'+body.time+':00+07:00')<=Date.now(),'ระบุเวลารับเงินจริงตามเวลาไทย');
    check(['cash','transfer'].includes(method) && (!existing || existing.currency===o.currency) &&
      day<=businessDate() && ref.length>0 && ref.length<=120 && /^\d{1,10}(\.\d{1,2})?$/.test(amount) &&
      minor(amount)>0n,'ตรวจยอด วันที่ วิธีรับ และเลขอ้างอิง');
    await requireOpen(db,[day]);
    await protectCapital(db,o.currency,day,'FREIGHT');
    check(paid.every(p=>p.currency===o.currency),'มีการรับต่างสกุล กรุณาตรวจสอบ');

    check(prior+minor(amount)<=minor(o.amount),'ยอดเปลี่ยนหรือเกินค้างรับ กรุณาโหลดใหม่');
    const [[duplicate]]=await db.query('SELECT 1 FROM revenue_receipts WHERE reference_no=?',[ref]);
    check(!duplicate,'เลขอ้างอิงนี้บันทึกแล้ว');
    let paymentId=existing?.id;
    if(!paymentId){
      const [p]=await db.query(`INSERT INTO payments(order_id,type,method,amount,currency,status,paid_at,ref_no)
        VALUES(?,'freight',?,?,?,'PAID',?,?)`,[o.order_id,method,amount,o.currency,day+' '+body.time+':00',ref]);
      paymentId=p.insertId;
    }
    const [l]=await db.query(`INSERT INTO ledger_entries(wallet_id,entry_date,entry_type,category,title,description,amount,currency,trip_id,order_id,created_by)
      VALUES(?,?,'INCOME','FREIGHT',?,?,?,?,?,?,?)`,[body.wallet_id,day,'ค่าขนส่ง '+o.job_no,method+' · '+ref,amount,o.currency,o.trip_id,o.order_id,actor]);
    await db.query(`INSERT INTO revenue_receipts(payment_id,ledger_id,order_id,trip_id,method,currency,amount,reference_no,request_id,actor_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,[paymentId,l.insertId,o.order_id,o.trip_id,method,o.currency,amount,ref,body.requestId,actor]);
    await db.query(`INSERT INTO accounting_history(ledger_id,action,actor_id,reason,after_data)
      VALUES(?,'CREATE',?,?,?)`,[l.insertId,actor,'Revenue Auto Pilot · Payment #'+paymentId,
      JSON.stringify((await db.query('SELECT * FROM ledger_entries WHERE id=?',[l.insertId]))[0][0])]);
    const result={paymentId,ledgerId:l.insertId,trip:o.trip_id,day,amount,currency:o.currency,method};
    await log(db,id,'RECEIPT',actor,o.order_id,result);
    return result;
  });
}

export async function status(db=pool){
  if(!installed())return null;
  const [[row]]=await db.query("SELECT enabled,version,DATE_FORMAT(last_check,'%d/%m/%Y %H:%i:%s') last_check FROM revenue_control WHERE id=1");
  return {...row,requestId:randomUUID()};
}

export async function readPilot(db,rows){
  const control=await status(db);
  if(!control)return null;
  const [items]=await db.query(`SELECT a.*,o.job_no,o.cod_amount,o.declared_weight,t.trip_no,
    DATE_FORMAT(t.trip_date,'%Y-%m-%d') day FROM revenue_items a
    JOIN orders o ON o.id=a.order_id JOIN trips t ON t.id=a.trip_id ORDER BY t.trip_date DESC,o.id`);
  const [receipts]=await db.query('SELECT * FROM revenue_receipts');
  const [pending]=await db.query(`SELECT p.id,p.order_id,p.method,p.currency,p.amount,p.ref_no,DATE_FORMAT(p.paid_at,'%Y-%m-%d') day
    FROM payments p LEFT JOIN revenue_receipts r ON p.id=r.payment_id
    WHERE p.type='freight' AND p.status='PAID' AND r.payment_id IS NULL ORDER BY p.id`);
  const [logs]=await db.query(`SELECT l.*,u.name actor FROM revenue_log l LEFT JOIN users u ON u.id=l.actor_id
    WHERE event NOT IN ('TIMER','EVENT') ORDER BY l.id DESC LIMIT 100`);
  const byLedger=new Map(receipts.map(r=>[String(r.ledger_id),r]));
  const byPayment=new Set(receipts.map(r=>String(r.payment_id)));
  const byOrder=new Map(items.map(o=>[String(o.order_id),Object.assign(o,{
    cash:0n,transfer:0n,paid:0n,due:minor(o.amount),requestId:randomUUID()
  })]));
  for(const p of pending){
    const o=byOrder.get(String(p.order_id));
    if(o && !o.pending)o.pending=p;
  }
  const exceptions=[];
  for(let i=rows.length-1;i>=0;i--){
    const l=rows[i];
    if(l.source==='P' && byPayment.has(String(l.id))){rows.splice(i,1);continue}
    const r=l.source==='L' && byLedger.get(String(l.id));
    if(!r)continue;
    l.receipt=r;
    l.payment_id=r.payment_id;
    l.receipt_method=r.method;
    l.order_id=r.order_id;
    const o=byOrder.get(String(r.order_id));
    l.trip_id=o?.currency===r.currency?o.trip_id:null;
    if(l.trip_id==null){exceptions.push(r);continue}
    o[r.method]+=minor(r.amount);
    o.paid+=minor(r.amount);
    o.due-=minor(r.amount);
  }
  const unmatched=rows.filter(l=>l.source==='L' && !l.cancelled && !l.receipt && l.trip_id &&
    l.kind==='INCOME' && l.category==='FREIGHT').map(l=>({...l,requestId:randomUUID()}));
  for(const l of unmatched)l.incident=logs.find(row=>row.event==='REVIEW' && JSON.parse(row.details).source==='L' &&
      String(JSON.parse(row.details).source_id)===String(l.id))?.run_id;
  return {control,items,logs,exceptions,pending,unmatched};
}

export function tripTotals(pilot,trips){
  if(!pilot)return;
  for(const t of trips)for(const g of Object.values(t.sums)){
    Object.assign(g,{cash:0n,transfer:0n,due:0n,billed:0n,cod:0n});
  }
  const index=new Map(trips.map(t=>[String(t.id),t]));
  for(const o of pilot.items){
    const t=index.get(String(o.trip_id));
    if(!t)continue;
    const g=t.sums[o.currency]??={income:0n,cost:0n,items:[]};
    g.billed=(g.billed??0n)+minor(o.amount);
    g.due=(g.due??0n)+o.due;
    g.cash=(g.cash??0n)+o.cash;
    g.transfer=(g.transfer??0n)+o.transfer;
    g.cod=(g.cod??0n)+minor(o.cod_amount??0);
  }
  for(const l of pilot.unmatched){
    const g=index.get(String(l.trip_id))?.sums[l.currency];
    if(g){
      g.unallocated=(g.unallocated??0n)+minor(l.amount);
      g.due-=minor(l.amount);
    }
  }
}
export function startPilot(app){
  if(!installed())return;
  const run=(event,actor)=>sync(event,actor).catch(()=>{ /* incident recorded by transaction */ });
  app.use((req,res,next)=>{
    if(!req.customerPortal && ['POST','PUT','PATCH','DELETE'].includes(req.method) &&
      /^\/(trips|orders|scanner|scan|dispatch|rider|api|customs|branches|accounting\/v2\/entry|accounting\/v2\/revise)(\/|$)/.test(req.path)){
      res.once('finish',()=>{if(res.statusCode<400)void run('EVENT',req.session?.user?.id)});
    }
    next();
  });
  setInterval(()=>void run('TIMER'),300000).unref();
  void run('START');
}
