import {randomUUID} from 'node:crypto';
import pool from '../config/db.js';
import {businessDate,createBatchEntries,createWalletTransfer,resolveWallet,validatedDate} from '../services/accountingService.js';
import {transactCapital,groups} from '../services/capital.js';

export async function dailyData(user) {
  const [trips]=await pool.query("SELECT id,trip_no FROM trips WHERE status <> 'CANCELLED' ORDER BY id DESC");
  const [recent]=await pool.query(`
    SELECT l.id,DATE_FORMAT(l.entry_date,'%d/%m/%Y') day,l.entry_type,l.category,l.title,l.amount,l.currency,
      l.description,l.counterparty,w.name wallet_name,w.code,u.name recorder,t.trip_no
    FROM ledger_entries l JOIN account_wallets w ON w.id=l.wallet_id
    LEFT JOIN users u ON u.id=l.created_by LEFT JOIN trips t ON t.id=l.trip_id
    WHERE l.entry_type <> 'TRANSFER_IN' AND l.entry_date<=?
    ORDER BY l.entry_date DESC,l.id DESC LIMIT 50`,[businessDate()]);
  return {recent,trips,groups,direct:['owner','admin'].includes(user.role),requestId:randomUUID()};
}

function nameOf(raw) {
  if(typeof raw!=='string' || !raw.trim() || raw.trim().length>60) throw new RangeError('ใส่ชื่อคนทำรายการ ไม่เกิน 60 ตัวอักษร');
  return raw.trim().replace(/\s+/g,' ');
}

export async function dailyEntry(req,res) {
  const b=req.body, user=req.session.user;
  try {
    if(b.confirmed!=='yes') throw new RangeError('เช็กยอดแล้วกดยืนยันอีกครั้ง');
    const date=validatedDate(b.date);
    if(date>businessDate()) throw new RangeError('เลือกวันนี้หรือวันที่ผ่านมาแล้ว');
    if(!['invest','receive','pay','advance','return'].includes(b.mode)) throw new RangeError('เลือกว่าจะลงยอดอะไร');
    const w=await resolveWallet(Number(b.wallet)||-1);
    if(!w || w.currency!==b.currency) throw new RangeError('เลือกกระเป๋าและสกุลเงินอีกครั้ง');
    const person=b.mode==='return' ? w.name : nameOf(b.person);
    const title=typeof b.title==='string'?b.title.trim():'';
    if(!title || title.length>120) throw new RangeError('บอกสั้น ๆ ว่าเงินนี้ใช้ทำอะไร');
    if(!/^\d{1,10}(\.\d{1,2})?$/.test(b.amount) || Number(b.amount)<=0) throw new RangeError('ใส่ยอดมากกว่า 0 ทศนิยมไม่เกิน 2 หลัก');
    const held=w.code.startsWith('ADV_');
    if(held && !['pay','return'].includes(b.mode)) throw new RangeError('เลือกกระเป๋าบริษัท');
    if(b.mode==='advance' || b.mode==='return') {
      const advance=b.mode==='advance';
      const to=advance?null:await resolveWallet(Number(b.destination)||-1);
      if(!advance && (!held || !to || to.currency!==w.currency || to.code.startsWith('ADV_'))) throw new RangeError('เลือกเงินที่เบิกไว้และกระเป๋าที่รับคืน');
      await createWalletTransfer({fromWalletId:w.id,toWalletId:to?.id,outAmount:b.amount,inAmount:b.amount,
        entryDate:date,description:(advance?'เบิกไปถือ · ':'คืนเงิน · ')+person+' · '+title,
        userId:user.id,requestId:b.requestId},advance?person:null);
    } else {
      const category=b.mode==='invest'?'CAPITAL_IN':b.mode==='receive'?'FREIGHT':b.category;
      if(b.mode==='pay' && !['TRIP','CAPITAL','ADMIN'].includes(category)) throw new RangeError('เลือกว่าจ่ายเรื่องอะไร');
      const trip=category==='TRIP'?b.trip:null;
      const [[cycle]]=await pool.query('SELECT state FROM capital_cycles WHERE currency=?',[w.currency]);
      if(cycle?.state==='CLOSED' && b.mode!=='receive'){
        await transactCapital({action:'confirmActual',confirmed:b.confirmed,currency:w.currency,mode:b.mode,person,
          wallet:w.id,date,category,subtype:b.subtype,trip,title,amount:b.amount,requestId:b.requestId},user);
      } else {
        await createBatchEntries([{entry_type:b.mode==='pay'?'EXPENSE':'INCOME',category,title,entry_date:date,
          currency:w.currency,amount:b.amount,counterparty:person,trip_id:trip,wallet_id:w.id}],user.id,b.requestId);
      }
    }
    req.session.flash={type:'success',message:'ลงยอดแล้ว · '+person+' · '+title+' · '+b.amount+' '+w.currency};
  } catch(err) {
    if(!(err instanceof RangeError)) console.error('[daily entry]',err.code||err.name);
    req.session.flash={type:'error',message:err instanceof RangeError?err.message:'ยังบันทึกไม่ได้ กรุณาเช็กสมุดบัญชีก่อนลองอีกครั้ง'};
  }
  res.redirect('/accounting/overview');
}
