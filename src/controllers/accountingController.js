import {dailyData} from './dailyMoney.js';
import { dayReport, saveDay, periodPlan, reopenPeriod } from '../services/accountingDays.js';
import { randomUUID } from 'node:crypto';
import * as service from '../services/accountingService.js';
import {permissions} from '../middleware/financePolicy.js'
import {validSource} from '../constants/finance.js'
import pool from '../config/db.js';

function failure(req, res, err) {
  const invalid = err instanceof RangeError;
  if (!invalid) console.error('[accounting]', err.code || err.name);
  if (!invalid && req.method === 'GET') return res.status(500).send('โหลดสมุดบัญชีไม่สำเร็จ');
  req.session.flash = { type: 'error', message: invalid ? err.message : 'บันทึกไม่สำเร็จ กรุณาตรวจสอบรายการ' };
  return res.redirect('/accounting');
}

export async function overview(req, res) {
  try {
    const today = service.businessDate();
    const wallets = await service.listWalletsWithBalances();
    const [flows] = await pool.query(`
      SELECT w.currency,
        SUM(IF(l.entry_type='INCOME',l.amount,0)) AS received,
        SUM(IF(l.entry_type='EXPENSE',l.amount,0)) AS spent
      FROM ledger_entries l JOIN account_wallets w ON w.id=l.wallet_id
      WHERE l.entry_date=? AND w.is_active=1 GROUP BY w.currency`, [today]);
    const [cycles] = await pool.query(`
      SELECT c.currency,c.state,
        COUNT(IF(r.state IN ('PENDING','VERIFIED'),1,NULL)) AS waiting,
        COUNT(IF(r.state='APPROVED' AND r.kind IN ('SPEND','SETTLE'),1,NULL)) AS payable
      FROM capital_cycles c LEFT JOIN capital_records r ON r.currency=c.currency
      GROUP BY c.currency,c.state`);
    res.render('finance-overview', { daily:await dailyData(req.session.user), title:'ภาพรวมการเงิน', today, wallets, flows, cycles,
      canWrite:permissions(req.session.user).post });
  } catch (err) { return failure(req,res,err); }
}

export async function index(req, res) {
  try {
    const filters = {};
    for (const field of ['start_date','end_date','wallet_id','trip_id','entry_type','category']) {
      const value = req.query[field];
      if (!value) continue;
      if (typeof value !== 'string' || (field.endsWith('_id') && !/^[1-9]\d*$/.test(value))) throw new RangeError('ตัวกรองไม่ถูกต้อง');
      filters[field] = field.endsWith('_date') ? service.validatedDate(value) : value;
    }
    if (filters.start_date > filters.end_date) throw new RangeError('กรุณาตรวจสอบช่วงวันที่');
    if(req.query.report==='profit')return res.redirect('/accounting/trips');
    const profit = false;
    const data = await service.getLedgerWithRunningBalance(filters);
    const [trips] = await pool.query('SELECT id, trip_no FROM trips ORDER BY id DESC');
    const [controlled] = await pool.query("SELECT currency FROM capital_cycles WHERE state IN ('SUBMITTED','CLOSED')");
    res.render('accounting', {
      controlled:controlled.map(r=>r.currency),
      mode:req.query.mode, title: 'สมุดบัญชี', filters, profit, data, trips,
      today: service.businessDate(), batchId: randomUUID(), transferId: randomUUID(),
      canManage: permissions(req.session.user).manage,
      canWrite: permissions(req.session.user).post,
      categories: service.LEDGER_CATEGORY_MAP, income: service.INCOME_CATEGORIES, expenses: service.EXPENSE_CATEGORIES
    });
  } catch (err) { return failure(req, res, err); }
}

export async function entries(req, res) {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length > 20 || items.some(i => !i?.wallet_id)) throw new RangeError('เลือกกระเป๋าสำหรับทุกรายการ สูงสุด 20 รายการ');
    for(const item of items){
      if(service.EXPENSE_CATEGORIES.includes(item.category)&&!validSource(item.funding_source))throw new RangeError('เลือกแหล่งเงินของรายจ่าย')
      if(item.category==='CAPITAL_IN' && (!req.saveSlip || !['พี่ตุ้ย','พี่เก่ง'].includes(item.counterparty))) throw new RangeError('ระบุผู้ลงทุนและแนบสลิป')
      if(['FREIGHT','COD'].includes(item.category)) throw new RangeError('รับค่าขนส่งและ COD ผ่านรายการต้นทาง')
      if(item.category==='TRIP' && item.costKind && ['ค่าน้ำมัน','ค่าคนขับ','ค่าด่าน','ค่าแรง','อื่น ๆ'].includes(item.costKind))item.title=item.costKind+' · '+item.title
    }
    if(req.saveSlip && items.length!==1) throw new RangeError("แนบสลิปทีละรายการ");
    const rows = await service.createBatchEntries(items.map(item => ({
      ...item, entry_type: service.INCOME_CATEGORIES.includes(item.category) ? 'INCOME' : 'EXPENSE'
    })), req.session.user.id, req.body.requestId,null,false,req.saveSlip);
    req.session.flash = { type: 'success', message: 'บันทึกแล้ว ' + rows.length + ' รายการ' };
    res.redirect('/accounting');
  } catch (err) { return failure(req, res, err); }
}

export async function transfer(req, res) {
  try {
    await service.createWalletTransfer({ ...req.body, userId: req.session.user.id });
    req.session.flash = { type: 'success', message: 'บันทึกการโอนแล้ว' };
    res.redirect('/accounting');
  } catch (err) { return failure(req, res, err); }
}

export async function details(req, res) {
  try {
    const { rows, version } = await service.entryDetails(req.params.id);
    const [trips] = await pool.query('SELECT id,trip_no FROM trips ORDER BY id DESC');
    res.render('accounting-entry', {
      proofs:(await pool.query("SELECT id FROM finance_proofs WHERE source='L' AND source_id=? ORDER BY id DESC",[req.params.id]))[0], title: 'จัดการรายการบัญชี', rows, version, trips, id: req.params.id,
      cancelOnly: req.query.cancel === '1', requestId: randomUUID(),
      wallets: await service.listWalletsWithBalances(), today: service.businessDate(),
      categories: service.LEDGER_CATEGORY_MAP,
      options: rows[0].entry_type === 'EXPENSE' ? service.EXPENSE_CATEGORIES : rows[0].category==='CAPITAL_IN'?['CAPITAL_IN']:['SERVICE','OTHER_INCOME']
    });
  } catch (err) { return failure(req, res, err); }
}

export const change = action => async (req, res) => {
  try {
    await service.changeEntry(req.params.id, action, req.body, req.session.user.id,req.saveSlip);
    req.session.flash = { type: 'success', message: action === 'EDIT' ? 'แก้ไขรายการแล้ว' : 'ยกเลิกรายการแล้ว' };
    res.redirect('/accounting/history?entry=' + req.params.id);
  } catch (err) { return failure(req, res, err); }
};

export async function history(req, res) {
  try {
    const entry = req.query.entry || '';
    const page = Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || typeof entry !== 'string') throw new RangeError('ตัวกรองไม่ถูกต้อง');
    res.render('accounting-history', {
      title: 'ประวัติรายการบัญชี', entry, page, categories: service.LEDGER_CATEGORY_MAP,
      ...await service.history(entry, page)
    });
  } catch (err) { return failure(req, res, err); }
}

export async function days(req,res) {
  try {
    const report = await dayReport(req.query.day);
    const [recent] = await pool.query(`
      SELECT DATE_FORMAT(business_date,'%Y-%m-%d') AS day,thb_lak,usd_thb,closed_at
      FROM accounting_days ORDER BY business_date DESC LIMIT 30`);
    const owner=permissions(req.session.user).owner;
    const plan=owner?await periodPlan():null;
    const events=owner?(await pool.query("SELECT e.action,DATE_FORMAT(e.business_date,'%Y-%m-%d') day,e.reason,e.recorded_at,u.name FROM accounting_period_events e LEFT JOIN users u ON u.id=e.actor_id ORDER BY e.id DESC LIMIT 30"))[0]:[];
    res.render('accounting-days', {
      owner,plan,events,
      title:'ปิดยอดรายวัน', report, recent, today:service.businessDate(),
      manage:permissions(req.session.user).manage
    });
  } catch(err) { return failure(req,res,err); }
}

export async function reopen(req,res){
  try{
    const start=await reopenPeriod(req.body,req.session.user.id);
    req.session.flash={type:'success',message:'เปิดให้แก้ไขตั้งแต่ '+start+' แล้ว เมื่อแก้เสร็จให้ตรวจนับและปิดรอบอีกครั้ง'};
    return res.redirect('/accounting/days?day='+start);
  }catch(err){
    if(!(err instanceof RangeError))return failure(req,res,err);
    req.session.flash={type:'error',message:err.message};
    return res.redirect('/accounting/days');
  }
}

export const updateDay = close => async (req,res) => {
  let day;
  try {
    day = service.validatedDate(req.body.day);
    await saveDay(req.body,req.session.user.id,close);
    req.session.flash = {type:'success',message:close?'ปิดยอดเรียบร้อยแล้ว':'บันทึกอัตราบัญชีแล้ว'};
  } catch(err) {
    if (!(err instanceof RangeError)) return failure(req,res,err);
    req.session.flash = {type:'error',message:err.message};
  }
  res.redirect('/accounting/days'+(day?'?day='+day:''));
};
