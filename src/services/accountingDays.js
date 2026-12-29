import {accountStart} from '../constants/finance.js'
import crypto from 'node:crypto';
import pool from '../config/db.js';

export const businessDate = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });

export function validatedDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) {
    throw new RangeError('วันที่ไม่ถูกต้อง');
  }
  return value;
}

export async function lastClose(conn) {
  const [[row]] = await conn.query("SELECT DATE_FORMAT(MAX(business_date),'%Y-%m-%d') AS cutoff FROM accounting_days WHERE closed_at IS NOT NULL");
  return row.cutoff;
}

// Call only after locking wallets, before making changes to any affected day.
export async function requireOpen(conn, dates) {
  if(dates.some(day=>validatedDate(day)<accountStart)) throw new RangeError('เริ่มบัญชี 01/10/2026');
  const cutoff = await lastClose(conn);
  if (cutoff && dates.some(day => validatedDate(day) <= cutoff)) {
    throw new RangeError('ปิดบัญชีถึงวันที่ ' + cutoff + ' แล้ว ไม่สามารถเปลี่ยนรายการในช่วงนี้');
  }
}

// A daily accounting rate takes precedence over the last global quote of that day.
// Each pair carries forward independently. Never borrow a quote from a later day.
export async function rateCalendar(conn = pool) {
  const [quotes] = await conn.query(`
    SELECT pair, rate, DATE_FORMAT(TIMESTAMPADD(SECOND,UNIX_TIMESTAMP(created_at),'1970-01-01 07:00:00'),'%Y-%m-%d') AS day
    FROM exchange_rates WHERE pair IN ('THB_LAK','USD_THB') AND rate > 0 ORDER BY created_at,id`);
  const [daily] = await conn.query(`
    SELECT DATE_FORMAT(business_date,'%Y-%m-%d') AS day,thb_lak,usd_thb FROM accounting_days ORDER BY business_date`);
  const values = new Map();
  function add(day,key,value) {
    if (!values.has(day)) values.set(day,{});
    values.get(day)[key] = Number(value);
  }
  for (const q of quotes) if (q.day) add(q.day,q.pair.toLowerCase(),q.rate);
  for (const d of daily) {
    add(d.day,'thb_lak',d.thb_lak);
    add(d.day,'usd_thb',d.usd_thb);
  }
  const days = [...values.keys()].sort();
  let prior = { thb_lak:580, usd_thb:36, thb_lak_date:null, usd_thb_date:null };
  const defaults = prior;
  for (const day of days) {
    const rates = values.get(day);
    prior = { ...prior, ...rates };
    for (const key of Object.keys(rates)) prior[key+'_date'] = day;
    values.set(day,prior);
  }
  return day => {
    let low=0, high=days.length;
    while (low < high) {
      const mid = Math.floor((low+high)/2);
      if (days[mid] <= day) low=mid+1;
      else high=mid;
    }
    return low ? values.get(days[low-1]) : defaults;
  };
}

function nextDay(date) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate()+1);
  return d.toISOString().slice(0,10);
}

export async function dayReport(date,conn=pool) {
  const cutoff = await lastClose(conn);
  const next = cutoff ? nextDay(cutoff) : businessDate();
  const day = validatedDate(date || (next > businessDate() ? cutoff : next));
  const [[record]] = await conn.query(`
    SELECT d.*,u.name AS closer, s.name AS setter FROM accounting_days d
    LEFT JOIN users u ON u.id=d.closed_by LEFT JOIN users s ON s.id=d.set_by
    WHERE d.business_date=?`, [day]);
  const rates = (await rateCalendar(conn))(day);
  const info = { day, cutoff, next, rates, record, locked:Boolean(cutoff && day<=cutoff) };
  if (record?.closed_at) return {...info, wallets:JSON.parse(record.snapshot)};
  const [wallets] = await conn.query(`
    SELECT w.id,w.name,w.currency,
      w.opening_balance + SUM(CASE WHEN l.entry_date < ? THEN
        IF(l.entry_type IN ('INCOME','TRANSFER_IN'),l.amount,-l.amount) ELSE 0 END) AS opening,
      SUM(IF(l.entry_date=? AND l.entry_type IN ('INCOME','TRANSFER_IN'),l.amount,0)) AS inflow,
      SUM(IF(l.entry_date=? AND l.entry_type IN ('EXPENSE','TRANSFER_OUT'),l.amount,0)) AS outflow,
      w.opening_balance + SUM(CASE WHEN l.id IS NULL THEN 0
        WHEN l.entry_type IN ('INCOME','TRANSFER_IN') THEN l.amount ELSE -l.amount END) AS closing,
      COUNT(l.id) AS entries
    FROM account_wallets w LEFT JOIN ledger_entries l ON l.wallet_id=w.id AND l.entry_date<=?
    GROUP BY w.id,w.name,w.currency,w.opening_balance,w.is_active
    HAVING w.is_active=1 OR COUNT(l.id)>0 OR w.opening_balance<>0 ORDER BY w.id`, [day,day,day,day]);
  const version = crypto.createHash('sha256').update(JSON.stringify([day,cutoff,wallets,rates])).digest('hex');
  return {...info, wallets, version};
}

function moneyInCents(value) {
  if (typeof value !== 'string' || !/^-?\d{1,20}(?:\.\d{1,2})?$/.test(value)) throw new RangeError('กรอกยอดตรวจนับทุกกระเป๋า ทศนิยมไม่เกิน 2 ตำแหน่ง');
  const [whole, fraction=''] = value.replace('-','').split('.');
  return (value.startsWith('-') ? -1n : 1n) * BigInt(whole+fraction.padEnd(2,'0'));
}

export async function saveDay(input,userId,close) {
  const day=validatedDate(input.day);
  if (day > businessDate()) throw new RangeError('ไม่สามารถบันทึกล่วงหน้าได้');
  const conn=await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
    if(close){
      await verifyOwner(conn,userId);
      if(input.confirm!=='yes')throw new RangeError('กรุณายืนยันวันสิ้นรอบ');
    }
    await requireOpen(conn,[day]);
    const report=await dayReport(day,conn);
    if (report.version !== input.version) throw new RangeError('ข้อมูลเปลี่ยนแล้ว กรุณาตรวจสอบยอดใหม่');
    let {thb_lak,usd_thb}=report.rates;
    let snapshot=null, note=null;
    if (close) {
      const [[pending]]=await conn.query("SELECT id FROM capital_records WHERE kind='FUND' AND state IN ('PENDING','VERIFIED') AND occurred<=? LIMIT 1",[day]);
      if (pending) throw new RangeError('กรุณาตรวจและอนุมัติหรือปฏิเสธเงินเข้าที่ค้างอยู่ก่อนปิดยอด');
      if (!report.rates.thb_lak_date || !report.rates.usd_thb_date) throw new RangeError('กรุณาบันทึกอัตราแลกเปลี่ยนจริงทั้งสองคู่ก่อนปิดยอด');
      if (!report.wallets.length) throw new RangeError('ไม่พบกระเป๋า');
      note=typeof input.note==='string' ? input.note.trim() : '';
      if (note.length>500) throw new RangeError('หมายเหตุต้องไม่เกิน 500 ตัวอักษร');
      for (const w of report.wallets) {
        w.counted=input.counted?.['w'+w.id];
        const diff=moneyInCents(w.counted)-moneyInCents(String(w.closing));
        if (diff && !note) throw new RangeError('กรุณาระบุเหตุผลของยอดที่ไม่ตรงกัน');
        const abs=diff<0n?-diff:diff;
        w.difference=(diff<0n?'-':'')+String(abs/100n)+'.'+String(abs%100n).padStart(2,'0');
      }
      snapshot=JSON.stringify(report.wallets);
    } else {
      ({thb_lak,usd_thb}=input);
      for (const rate of [thb_lak,usd_thb]) {
        if (typeof rate!=='string' || !/^\d{1,8}(?:\.\d{1,4})?$/.test(rate) || Number(rate)<=0) throw new RangeError('อัตราต้องมากกว่า 0 ทศนิยมไม่เกิน 4 ตำแหน่ง');
      }
    }
    if (!report.record) {
      await conn.query('INSERT INTO accounting_days (business_date,thb_lak,usd_thb,set_by) VALUES (?,?,?,?)',[day,thb_lak,usd_thb,userId]);
    } else if (!close) {
      await conn.query('UPDATE accounting_days SET thb_lak=?,usd_thb=?,set_by=?,set_at=NOW() WHERE business_date=?',[thb_lak,usd_thb,userId,day]);
    }
    if (close) await conn.query('UPDATE accounting_days SET snapshot=?,note=?,closed_by=?,closed_at=NOW() WHERE business_date=?',[snapshot,note,userId,day]);
    if(close)await logClose(conn,'CLOSE',day,userId,note||'ปิดรอบ');
    await conn.commit();
  } catch(err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
}
async function verifyOwner(conn,id){
  const [[user]]=await conn.query("SELECT role,status FROM users WHERE id=? FOR UPDATE",[id]);
  if(user?.role!=='owner'||user.status!=='active') throw new RangeError('เฉพาะ Owner ที่เปิดใช้งานอยู่เท่านั้น');
}

async function logClose(conn,action,day,actor,reason){
  const [[row]]=await conn.query("SELECT *,DATE_FORMAT(business_date,'%Y-%m-%d') business_date_text FROM accounting_days WHERE business_date=? AND closed_at IS NOT NULL FOR UPDATE",[day]);
  if(!row)throw new RangeError('ไม่พบใบปิดรอบ กรุณาโหลดใหม่');
  await conn.query('INSERT INTO accounting_period_events(action,business_date,actor_id,reason,saved_record) VALUES(?,?,?,?,?)',[action,day,actor,reason,JSON.stringify(row)]);
}

export async function periodPlan(conn=pool,lock=false){
  const [rows]=await conn.query("SELECT DATE_FORMAT(business_date,'%Y-%m-%d') day,closed_by,closed_at FROM accounting_days WHERE closed_at IS NOT NULL ORDER BY business_date"+(lock?' FOR UPDATE':''));
  const [[rev]]=await conn.query('SELECT MAX(id) id FROM accounting_period_events');
  const version=crypto.createHash('sha256').update(JSON.stringify([rows,rev.id])).digest('hex');
  const options=rows.map((r,i)=>({day:r.day,start:i&&rows[i-1].day>=accountStart?nextDay(rows[i-1].day):accountStart,count:rows.length-i})).filter(r=>r.day>=accountStart).reverse();
  return {version,options,cutoff:rows.at(-1)?.day};
}

export async function reopenPeriod(input,userId){
  const day=validatedDate(input.first);
  const reason=typeof input.reason==='string'?input.reason.trim():'';
  if(!reason||reason.length>500||input.confirm!=='yes')throw new RangeError('กรุณาระบุเหตุผลและยืนยันเปิดรอบ');
  const conn=await pool.getConnection();
  try{
    await conn.beginTransaction();
    await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
    await verifyOwner(conn,userId);
    const plan=await periodPlan(conn,true);
    const selected=plan.options.find(r=>r.day===day);
    if(!selected||plan.version!==input.version)throw new RangeError('รอบบัญชีเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง');
    for(const r of plan.options.slice(0,selected.count))await logClose(conn,'REOPEN',r.day,userId,reason);
    const [result]=await conn.query('UPDATE accounting_days SET closed_at=NULL,closed_by=NULL,snapshot=NULL,note=NULL WHERE business_date>=? AND closed_at IS NOT NULL',[day]);
    if(result.affectedRows!==selected.count)throw new RangeError('จำนวนใบปิดรอบเปลี่ยนแล้ว');
    await conn.commit();
    return selected.start;
  }catch(err){await conn.rollback();throw err}
  finally{conn.release()}
}
