import { businessDate, rateCalendar, lastClose } from '../services/accountingDays.js';
import { randomUUID } from 'node:crypto';
import { createBatchEntries, convertAmount, listWalletsWithBalances } from '../services/accountingService.js';
import {permissions} from '../middleware/financePolicy.js'
import {validSource} from '../constants/finance.js'
import {activeExpense,reportRows} from '../services/books053.js'
const canChooseWallet=user=>permissions(user).post
async function expenseCycles() {
  const [cycles] = await pool.query("SELECT currency,state FROM capital_cycles WHERE state IN ('SUBMITTED','CLOSED')");
  return cycles;
}
import pool from '../config/db.js';
import fs from 'fs';
import { getCompanySettings } from '../services/companySettingsService.js';

async function expenseTotals(whereStr,params) {
  const at = await rateCalendar();
  const [groups] = await pool.query(`
    SELECT DATE_FORMAT(COALESCE(e.expense_date,e.created_at),'%Y-%m-%d') AS day,
      e.currency,SUM(e.amount) AS amount
    FROM expenses e ${whereStr} GROUP BY day,e.currency`,params);
  const totals = {thb:0,lak:0,usd:0};
  for (const row of groups) {
    const rates = at(row.day);
    const value = convertAmount(row.amount,row.currency,rates);
    totals.thb += value.thb;
    totals.lak += value.lak;
    totals.usd += value.thb / rates.usd_thb;
  }
  return totals;
}

const CATEGORY_MAP = {
  'CAPITAL': 'เงินลงทุน/ก่อตั้ง (CAPEX)',
  'TRIP': 'รายจ่ายรอบรถ (OPEX)',
  'ADMIN': 'รายจ่ายบริหาร (Admin)'
};

async function hasFinanceProofsTable() {
  const [rows] = await pool.query(
    "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'finance_proofs' LIMIT 1"
  );
  return rows.length > 0;
}

const payerName=v=>typeof v==='string'?v.trim().slice(0,120):'';
const expenseQuery=({category,paid_by,start_date,end_date,trip_id})=>new URLSearchParams({
  category:Object.hasOwn(CATEGORY_MAP,category)?category:'CAPITAL',
  paid_by:payerName(paid_by),trip_id:/^[1-9]\d*$/.test(trip_id)?trip_id:'',
  start_date:/^\d{4}-\d{2}-\d{2}$/.test(start_date)?start_date:'',
  end_date:/^\d{4}-\d{2}-\d{2}$/.test(end_date)?end_date:''
});
export async function index(req, res) {
  try {
    const {category,paid_by,trip_id,start_date,end_date}=Object.fromEntries(expenseQuery(req.query));
    const page=/^[1-9]\d{0,5}$/.test(req.query.page)?Number(req.query.page):1;
    const hasProofTable = await hasFinanceProofsTable();
    const whereClauses = ["e.category = ?", activeExpense];
    const params=[category];
    if(trip_id){whereClauses.push('e.trip_id=?');params.push(trip_id)}

    if (paid_by && paid_by.trim() !== '') {
      whereClauses.push("e.paid_by = ?");
      params.push(paid_by.trim());
    }
    if (start_date && start_date.trim() !== '') {
      whereClauses.push("e.expense_date >= ?");
      params.push(start_date.trim());
    }
    if (end_date && end_date.trim() !== '') {
      whereClauses.push("e.expense_date <= ?");
      params.push(end_date.trim());
    }

    const whereStr = "WHERE " + whereClauses.join(" AND ");

    // 1. Fetch expenses (with optional finance_proofs id for direct preview/download)
    const proofSelect = hasProofTable
      ? "(SELECT fp.id FROM finance_proofs fp WHERE ((fp.source='E' AND fp.source_id=e.id) OR (fp.source='L' AND EXISTS (SELECT 1 FROM ledger_entries ll WHERE ll.id=fp.source_id AND ll.expense_id=e.id))) ORDER BY fp.id DESC LIMIT 1) AS proof_file_id"
      : "NULL AS proof_file_id";
    const [expenses] = await pool.query(`
      SELECT e.*, u.name as created_by_name, t.trip_no, w.name AS wallet_name, ${proofSelect},
        (SELECT CAST(l.id AS CHAR) FROM ledger_entries l
          WHERE l.expense_id = e.id AND l.entry_type = 'EXPENSE'
            AND NOT EXISTS (SELECT 1 FROM accounting_history h WHERE h.ledger_id = l.id AND h.action = 'CANCEL')
          ORDER BY l.id DESC LIMIT 1) AS ledger_entry_id
      FROM expenses e
      LEFT JOIN users u ON e.created_by = u.id
      LEFT JOIN trips t ON e.trip_id = t.id
      LEFT JOIN account_wallets w ON w.id = e.wallet_id
      ${whereStr}
      ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
      LIMIT 500 OFFSET ?
    `, [...params,(page-1)*500]);

    // 2. Calculate summaries for the selected category and filters
    const [[summary]] = await pool.query(`
      SELECT 
        SUM(CASE WHEN e.currency = 'THB' OR e.currency IS NULL THEN e.amount ELSE 0 END) as total_capital_thb,
        SUM(CASE WHEN e.currency = 'LAK' THEN e.amount ELSE 0 END) as total_capital_lak,
        SUM(CASE WHEN e.currency = 'USD' THEN e.amount ELSE 0 END) as total_capital_usd,
        SUM(CASE WHEN e.currency = 'THB' OR e.currency IS NULL THEN e.amount ELSE 0 END) as grand_total_thb,
        SUM(CASE WHEN e.currency = 'LAK' THEN e.amount ELSE 0 END) as grand_total_lak,
        SUM(CASE WHEN e.currency = 'USD' THEN e.amount ELSE 0 END) as grand_total_usd,
        COUNT(*) as row_count
      FROM expenses e
      ${whereStr}
    `, params);

    const converted = await expenseTotals(whereStr,params);

    // Distinct list of payers for filters
    const [payers] = await pool.query(`
      SELECT DISTINCT e.paid_by 
      FROM expenses e
      WHERE e.category=?
        AND e.paid_by IS NOT NULL AND e.paid_by != '' 
      ORDER BY e.paid_by ASC
    `,[category]);
    if(paid_by&&!payers.some(p=>p.paid_by===paid_by))payers.unshift({paid_by});

    // Trips for filters (kept empty-safe for template compatibility)
    const [trips] = await pool.query(`
      SELECT id, trip_no 
      FROM trips 
      ORDER BY id DESC 
      LIMIT 200
    `);

    res.render('expenses/index', {
      cycles: await expenseCycles(),
      user: req.session.user,
      title:CATEGORY_MAP[category],
      page,backQuery:expenseQuery(req.query).toString(),
      expenses,
      summary,
      converted,
      foundingOnly: true,
      CATEGORY_MAP,
      payers,
      trips,
      filters: {
        paid_by: paid_by || '',
        trip_id: trip_id || '',
        start_date: start_date || '',
        end_date: end_date || '',
        category
      },
      flash: req.session.flash,
      error: null
    });
    req.session.flash = null;
  } catch (err) {
    console.error('[Expenses.index]', err);
    res.status(500).send('Error loading expenses');
  }
}

export async function exportExcel(req, res) {
  try {
    const { paid_by, trip_id, start_date, end_date, category } = req.query;

    let whereClauses = [activeExpense];
    let params = [];

    if (paid_by && paid_by.trim() !== '') {
      whereClauses.push("e.paid_by = ?");
      params.push(paid_by.trim());
    }
    if (trip_id && trip_id.trim() !== '') {
      whereClauses.push("e.trip_id = ?");
      params.push(Number(trip_id));
    }
    if (category && category.trim() !== '' && ['CAPITAL','TRIP','ADMIN'].includes(category.trim())) {
      whereClauses.push("e.category = ?");
      params.push(category.trim());
    }
    if (start_date && start_date.trim() !== '') {
      whereClauses.push("e.expense_date >= ?");
      params.push(start_date.trim());
    }
    if (end_date && end_date.trim() !== '') {
      whereClauses.push("e.expense_date <= ?");
      params.push(end_date.trim());
    }

    const whereStr = whereClauses.length > 0 ? "WHERE " + whereClauses.join(" AND ") : "";

    // Fetch expenses
    const [expenses] = await pool.query(`
      SELECT e.*, DATE_FORMAT(e.expense_date,'%Y-%m-%d') AS export_day, u.name as created_by_name, t.trip_no 
      FROM expenses e
      LEFT JOIN users u ON e.created_by = u.id
      LEFT JOIN trips t ON e.trip_id = t.id
      ${whereStr}
      ORDER BY e.expense_date DESC, e.created_at DESC
    `, params);

    // Currency-split summary (same shape as the index page)
    const [[s]] = await pool.query(`
      SELECT
        SUM(CASE WHEN e.category='CAPITAL' AND (e.currency='THB' OR e.currency IS NULL) THEN e.amount ELSE 0 END) AS cap_thb,
        SUM(CASE WHEN e.category='CAPITAL' AND e.currency='LAK' THEN e.amount ELSE 0 END) AS cap_lak,
        SUM(CASE WHEN e.category='CAPITAL' AND e.currency='USD' THEN e.amount ELSE 0 END) AS cap_usd,
        SUM(CASE WHEN e.category='TRIP' AND (e.currency='THB' OR e.currency IS NULL) THEN e.amount ELSE 0 END) AS trip_thb,
        SUM(CASE WHEN e.category='TRIP' AND e.currency='LAK' THEN e.amount ELSE 0 END) AS trip_lak,
        SUM(CASE WHEN e.category='TRIP' AND e.currency='USD' THEN e.amount ELSE 0 END) AS trip_usd,
        SUM(CASE WHEN e.category='ADMIN' AND (e.currency='THB' OR e.currency IS NULL) THEN e.amount ELSE 0 END) AS adm_thb,
        SUM(CASE WHEN e.category='ADMIN' AND e.currency='LAK' THEN e.amount ELSE 0 END) AS adm_lak,
        SUM(CASE WHEN e.category='ADMIN' AND e.currency='USD' THEN e.amount ELSE 0 END) AS adm_usd,
        SUM(CASE WHEN e.currency='THB' OR e.currency IS NULL THEN e.amount ELSE 0 END) AS all_thb,
        SUM(CASE WHEN e.currency='LAK' THEN e.amount ELSE 0 END) AS all_lak,
        SUM(CASE WHEN e.currency='USD' THEN e.amount ELSE 0 END) AS all_usd,
        COUNT(*) AS cnt
      FROM expenses e ${whereStr}
    `, params);

    const {thb:thbEquiv} = await expenseTotals(whereStr,params);

    const htmlEsc = (val) => (val === null || val === undefined) ? ''
      : String(val).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    const fmtNum = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const today = new Date().toLocaleString('th-TH');
    const rangeTxt = (start_date || end_date) ? `${start_date || '…'} ถึง ${end_date || '…'}` : 'ทั้งหมด';
    const categoryLabel = (category && CATEGORY_MAP[category.trim()]) ? CATEGORY_MAP[category.trim()] : null;

    const sumRow = (label, thb, lak, usd, bold = false) =>
      `<tr${bold ? ' style="font-weight:bold;background:#fff3cd"' : ''}>` +
      `<td>${htmlEsc(label)}</td>` +
      `<td style="text-align:right">${fmtNum(thb)}</td>` +
      `<td style="text-align:right">${fmtNum(lak)}</td>` +
      `<td style="text-align:right">${fmtNum(usd)}</td></tr>`;

    const detailRows = expenses.map(exp => {
      const d = exp.export_day || '';
      return `<tr><td>${htmlEsc(d)}</td>` +
        `<td>${htmlEsc(CATEGORY_MAP[exp.category] || exp.category)}</td>` +
        `<td>${htmlEsc(exp.type)}</td>` +
        `<td>${htmlEsc(exp.description || '')}</td>` +
        `<td style="text-align:right">${fmtNum(exp.amount)}</td>` +
        `<td style="text-align:center">${htmlEsc(exp.currency || 'THB')}</td>` +
        `<td>${htmlEsc(exp.paid_by || '')}</td>` +
        `<td>${htmlEsc(exp.trip_no || '')}</td>` +
        `<td>${htmlEsc(exp.created_by_name || '')}</td></tr>`;
    }).join('');

    const html = `<html><head><meta charset="utf-8">
      <style>
        body{font-family:'Tahoma','Noto Sans Thai',sans-serif;font-size:13px}
        h2{margin:0 0 4px} h3{margin:14px 0 4px}
        table{border-collapse:collapse;margin:6px 0}
        th,td{border:1px solid #999;padding:5px 9px}
        th{background:#1f2937;color:#fff}
        .meta{color:#555;margin-bottom:8px}
        .big{font-size:16px;font-weight:bold;color:#b45309;margin:6px 0}
      </style></head><body>
      <h2>รายงานรายจ่าย — SNG Logistics</h2>
      <div class="meta">ช่วงวันที่: <b>${htmlEsc(rangeTxt)}</b>${categoryLabel ? ' · หมวดหมู่: <b>' + htmlEsc(categoryLabel) + '</b>' : ''} · จำนวน ${Number(s.cnt) || 0} รายการ · ออกรายงาน: ${htmlEsc(today)}</div>
      <table>
        <tr><th>หมวดหมู่</th><th>THB (฿)</th><th>LAK (₭)</th><th>USD ($)</th></tr>
        ${sumRow('เงินลงทุน/ก่อตั้ง (CAPEX)', s.cap_thb, s.cap_lak, s.cap_usd)}
        ${sumRow('รายจ่ายรอบรถ (OPEX)', s.trip_thb, s.trip_lak, s.trip_usd)}
        ${sumRow('รายจ่ายบริหาร (Admin)', s.adm_thb, s.adm_lak, s.adm_usd)}
        ${sumRow('รวมทั้งหมด', s.all_thb, s.all_lak, s.all_usd, true)}
      </table>
      <div class="big">รวมเทียบเท่า THB: ฿${fmtNum(thbEquiv)}</div>
      <div class="meta">ใช้อัตราตามวันที่จ่าย หากไม่มีใช้ค่าประมาณ 580 LAK/THB และ 36 THB/USD</div>
      <h3>รายละเอียดรายจ่าย</h3>
      <table>
        <tr><th>วันที่</th><th>หมวดหมู่</th><th>ประเภท</th><th>รายละเอียด</th><th>ยอดเงิน</th><th>สกุล</th><th>ผู้จ่าย/นักลงทุน</th><th>รอบรถ</th><th>ผู้บันทึก</th></tr>
        ${detailRows || '<tr><td colspan="9" style="text-align:center">ไม่มีรายการ</td></tr>'}
      </table>
      </body></html>`;

    const stamp = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=expenses_report_${stamp}.xls`);
    res.send('' + html);
  } catch (err) {
    console.error('[Expenses.exportExcel]', err);
    res.status(500).send('Error exporting expenses');
  }
}

export async function newExpense(req, res) {
  try {
    const { trip_id } = req.query;
    let selectedTrip = null;

    if (trip_id) {
      const [[trip]] = await pool.query('SELECT id, trip_no FROM trips WHERE id = ?', [trip_id]);
      selectedTrip = trip;
    }

    // Recent active trips for dropdown
    const [activeTrips] = await pool.query(`
      SELECT id, trip_no, status, direction 
      FROM trips 
      WHERE status NOT IN ('COMPLETED', 'CANCELLED') 
      ORDER BY id DESC LIMIT 20
    `);

    const backdated=permissions(req.session.user).owner&&req.query.backdate==='1';
    res.render('expenses/new', {
      backdated, cutoff:await lastClose(pool),
      preset:backdated?Object.fromEntries(expenseQuery(req.query)):null,
      cycles: await expenseCycles(), today: businessDate(),
      wallets: canChooseWallet(req.session.user) ? await listWalletsWithBalances() : null,
      canPostBackdated: false,
      user: req.session.user,
      title: 'บันทึกรายจ่ายใหม่', requestId: randomUUID(),
      selectedTrip,
      activeTrips,
      error: null
    });
    req.session.flash = null;
  } catch (err) {
    console.error('[Expenses.newExpense]', err);
    res.status(500).send('Error loading form');
  }
}

export async function create(req, res) {
  try {
    const { category, type, description, amount, currency, paid_by, expense_date, trip_id } = req.body;
    let receipt_image = null;

    if (req.file) {
      receipt_image = `/uploads/expenses/${req.file.filename}`;
    }

    if(req.body.backdate==='1' && !permissions(req.session.user).owner)throw new RangeError('เฉพาะ Owner');
    if(req.body.backdate==='1' && (!expense_date||!payerName(paid_by)))throw new RangeError('กรุณาระบุวันที่จ่ายจริงและผู้จ่าย');
    const entryDate = expense_date || businessDate();
    if (entryDate > businessDate()) {
      throw new RangeError('ไม่สามารถบันทึกค่าใช้จ่ายล่วงหน้าได้');
    }

    if(!validSource(req.body.funding_source)) throw new RangeError('กรุณาเลือกแหล่งเงิน')
    await createBatchEntries([{
      funding_source:req.body.funding_source,
      wallet_id: canChooseWallet(req.session.user) ? req.body.wallet_id : undefined,
      entry_type: 'EXPENSE', category, title: type, description, amount,
      currency: currency || 'THB', counterparty: paid_by,
      entry_date: entryDate,
      trip_id: category === 'TRIP' ? trip_id : null
    }], req.session.user.id, req.body.requestId, receipt_image);

    req.session.flash = { type: 'success', message: 'บันทึกรายจ่ายเรียบร้อยแล้ว' };

    // If it was added from a trip page, redirect back to that trip
    if (category === 'TRIP' && trip_id && req.body.return_to === 'trip') {
      return res.redirect(`/trips/${trip_id}`);
    }

    if(req.body.backdate==='1'){
      const filters=expenseQuery({...req.body,trip_id:category==='TRIP'?trip_id:''});
      if((filters.get('start_date')&&entryDate<filters.get('start_date'))||(filters.get('end_date')&&entryDate>filters.get('end_date'))){
        filters.set('start_date','');filters.set('end_date','');
      }
      return res.redirect('/expenses?'+filters.toString());
    }
    res.redirect('/expenses?category='+encodeURIComponent(category));
  } catch (err) {
    if(req.body.backdate==='1'&&permissions(req.session.user).owner&&err instanceof RangeError){
      if(req.file?.path)await fs.promises.unlink(req.file.path).catch(()=>{});
      req.session.flash={type:'error',message:err.message};
      return res.redirect('/expenses/new?backdate=1&'+expenseQuery(req.body).toString());
    }
    if (err instanceof RangeError && req.file?.path) {
      await fs.promises.unlink(req.file.path).catch(() => {});
    }
    if (!(err instanceof RangeError)) console.error('[Expenses.create]', err);
    req.session.flash = { type: 'error', message: err instanceof RangeError ? err.message : 'เกิดข้อผิดพลาดในการบันทึกรายจ่าย' };
    if (err instanceof RangeError && err.message.includes('หน้าเงินทุน') && permissions(req.session.user).post) {
      return res.redirect('/accounting/capital?currency='+encodeURIComponent(req.body.currency||'THB'));
    }
    res.redirect('/expenses/new');
  }
}

export async function destroy(req, res) {
  try {
    const { id } = req.params;
    
    // Admins and Managers can delete
    if (!permissions(req.session.user).manage) {
       req.session.flash = { type: 'error', message: 'ไม่มีสิทธิ์ลบรายการ' };
       return res.redirect('/expenses');
    }

    // Route legacy delete buttons through the audited cancellation form.
    const [[entry]] = await pool.query(`SELECT l.id FROM ledger_entries l
      WHERE l.expense_id=? AND l.entry_type='EXPENSE'
        AND NOT EXISTS (SELECT 1 FROM accounting_history h WHERE h.ledger_id=l.id AND h.action='CANCEL')
      ORDER BY l.id DESC LIMIT 1`, [id]);
    if (!entry) {
      req.session.flash = { type: 'error', message: 'ไม่พบรายการในสมุดบัญชี' };
      return res.redirect('/expenses');
    }
    return res.redirect(303, '/accounting/entries/' + entry.id + '?cancel=1');
  } catch (err) {
    console.error('[Expenses.destroy]', err);
    req.session.flash = { type: 'error', message: 'เกิดข้อผิดพลาดในการลบ' };
    res.redirect('/expenses');
  }
}

// ─── PRINT REPORT (A4 SUMMARY) ────────────────────────────────────────────────
export async function printReport(req, res) {
  try {
    const { paid_by, trip_id, start_date, end_date, category } = req.query;

    let whereClauses = [activeExpense];
    let params = [];

    if (paid_by && paid_by.trim() !== '') {
      whereClauses.push("e.paid_by = ?");
      params.push(paid_by.trim());
    }
    if (trip_id && trip_id.trim() !== '') {
      whereClauses.push("e.trip_id = ?");
      params.push(Number(trip_id));
    }
    if (category && category.trim() !== '' && ['CAPITAL','TRIP','ADMIN'].includes(category.trim())) {
      whereClauses.push("e.category = ?");
      params.push(category.trim());
    }
    if (start_date && start_date.trim() !== '') {
      whereClauses.push("e.expense_date >= ?");
      params.push(start_date.trim());
    }
    if (end_date && end_date.trim() !== '') {
      whereClauses.push("e.expense_date <= ?");
      params.push(end_date.trim());
    }

    const whereStr = whereClauses.length > 0 ? "WHERE " + whereClauses.join(" AND ") : "";

    // 1. Fetch expenses
    const [expenses] = await pool.query(`
      SELECT e.*, u.name as created_by_name, t.trip_no 
      FROM expenses e
      LEFT JOIN users u ON e.created_by = u.id
      LEFT JOIN trips t ON e.trip_id = t.id
      ${whereStr}
      ORDER BY e.expense_date ASC, e.created_at ASC
      LIMIT 1000
    `, params);

    // 2. Calculate summaries
    const [[summary]] = await pool.query(`
      SELECT 
        SUM(CASE WHEN e.currency = 'THB' OR e.currency IS NULL THEN e.amount ELSE 0 END) as grand_total_thb,
        SUM(CASE WHEN e.currency = 'LAK' THEN e.amount ELSE 0 END) as grand_total_lak,
        SUM(CASE WHEN e.currency = 'USD' THEN e.amount ELSE 0 END) as grand_total_usd
      FROM expenses e
      ${whereStr}
    `, params);

    const converted = await expenseTotals(whereStr,params);

    // 4. Fetch company settings
    const company = await getCompanySettings();

    res.render('expenses/print', {
      layout: false,
      expenses,
      summary: summary || { grand_total_thb: 0, grand_total_lak: 0, grand_total_usd: 0 },
      converted,
      company,
      filters: {
        paid_by: paid_by || '',
        trip_id: trip_id || '',
        start_date: start_date || '',
        end_date: end_date || '',
        category: category || ''
      },
      CATEGORY_MAP,
      user: req.session.user
    });
  } catch (err) {
    console.error('[Expenses.printReport]', err);
    res.status(500).send('Error generating report: ' + err.message);
  }
}

// ─── P&L PROFIT AND LOSS REPORT ───────────────────────────────────────────────
export async function plReport(req, res) {
  try {
    const { start_date, end_date, group_by, print, submitted } = req.query;
    const todayStr = businessDate();
    const firstDayOfMonth = todayStr.slice(0,8)+'01';
    const start = start_date || firstDayOfMonth;
    const end = end_date || todayStr;
    const groupBy = group_by || 'day'; // 'day', 'month', 'year'

    // Checkboxes (default to true/checked on first load)
    const includeRevenue = submitted ? (req.query.include_revenue === '1') : true;
    const includeOpex = submitted ? (req.query.include_opex === '1') : true;
    const includeCapex = submitted ? (req.query.include_capex === '1') : true;
    const includeAdmin = submitted ? (req.query.include_admin === '1') : true;

    const at = await rateCalendar();

    const {orders,expenses,incomes}=await reportRows(start,end);

    // 4. Get company settings
    const company = await getCompanySettings();

    const formatDateKey = day => day.slice(0, groupBy === 'year' ? 4 : groupBy === 'month' ? 7 : 10);

    // 5. Aggregate in JS based on groupBy level
    const plData = {}; // key: group key (e.g. '2026-06-02' or '2026-06' or '2026')

    const getGroupObj = (key) => {
      if (!plData[key]) {
        plData[key] = {
          key,
          orderCount: 0,
          revenueThb: 0,
          revenueLak: 0,
          tripCostThb: 0,
          tripCostLak: 0,
          capitalCostThb: 0,
          capitalCostLak: 0,
          adminCostThb: 0,
          adminCostLak: 0,
          otherCostThb: 0,
          otherCostLak: 0,
          totalCostThb: 0,
          totalCostLak: 0,
          netProfitThb: 0,
          netProfitLak: 0,
        };
      }
      return plData[key];
    };

    // Process Revenues (orders)
    if (includeRevenue) {
      for (const order of orders) {
        const key = formatDateKey(order.fx_day);
        const g = getGroupObj(key);
        const { thb, lak } = convertAmount(order.price_amount, order.currency, at(order.fx_day));
        g.orderCount += 1;
        g.revenueThb += thb;
        g.revenueLak += lak;
      }
    }

    if(includeRevenue)for(const income of incomes){
      const group=getGroupObj(formatDateKey(income.fx_day))
      const converted=convertAmount(income.amount,income.currency,at(income.fx_day))
      group.revenueThb+=converted.thb
      group.revenueLak+=converted.lak
    }
    // Process Expenses
    for (const exp of expenses) {
      if (exp.category === 'TRIP' && !includeOpex) continue;
      if (exp.category === 'CAPITAL' && !includeCapex) continue;
      if (exp.category === 'ADMIN' && !includeAdmin) continue;

      const key = formatDateKey(exp.fx_day);
      const g = getGroupObj(key);
      const { thb, lak } = convertAmount(exp.amount, exp.currency, at(exp.fx_day));

      if (exp.category === 'TRIP') {
        g.tripCostThb += thb;
        g.tripCostLak += lak;
      } else if (exp.category === 'CAPITAL') {
        g.capitalCostThb += thb;
        g.capitalCostLak += lak;
      } else if (exp.category === 'ADMIN') {
        g.adminCostThb += thb;
        g.adminCostLak += lak;
      } else {
        g.otherCostThb += thb;
        g.otherCostLak += lak;
      }

      g.totalCostThb += thb;
      g.totalCostLak += lak;
    }

    // Calculate Nets and margins
    const list = Object.values(plData).sort((a, b) => {
      return a.key.localeCompare(b.key);
    });

    let grandRevenueThb = 0;
    let grandRevenueLak = 0;
    let grandTripCostThb = 0;
    let grandTripCostLak = 0;
    let grandCapitalCostThb = 0;
    let grandCapitalCostLak = 0;
    let grandAdminCostThb = 0;
    let grandAdminCostLak = 0;
    let grandOtherCostThb = 0;
    let grandOtherCostLak = 0;
    let grandTotalCostThb = 0;
    let grandTotalCostLak = 0;
    let grandOrderCount = 0;

    for (const g of list) {
      g.netProfitThb = g.revenueThb - g.totalCostThb;
      g.netProfitLak = g.revenueLak - g.totalCostLak;

      // Add to grand totals
      grandRevenueThb += g.revenueThb;
      grandRevenueLak += g.revenueLak;
      grandTripCostThb += g.tripCostThb;
      grandTripCostLak += g.tripCostLak;
      grandCapitalCostThb += g.capitalCostThb;
      grandCapitalCostLak += g.capitalCostLak;
      grandAdminCostThb += g.adminCostThb;
      grandAdminCostLak += g.adminCostLak;
      grandOtherCostThb += g.otherCostThb;
      grandOtherCostLak += g.otherCostLak;
      grandTotalCostThb += g.totalCostThb;
      grandTotalCostLak += g.totalCostLak;
      grandOrderCount += g.orderCount;
    }

    const grandNetProfitThb = grandRevenueThb - grandTotalCostThb;
    const grandNetProfitLak = grandRevenueLak - grandTotalCostLak;

    const summary = {
      orderCount: grandOrderCount,
      revenueThb: grandRevenueThb,
      revenueLak: grandRevenueLak,
      tripCostThb: grandTripCostThb,
      tripCostLak: grandTripCostLak,
      capitalCostThb: grandCapitalCostThb,
      capitalCostLak: grandCapitalCostLak,
      adminCostThb: grandAdminCostThb,
      adminCostLak: grandAdminCostLak,
      otherCostThb: grandOtherCostThb,
      otherCostLak: grandOtherCostLak,
      totalCostThb: grandTotalCostThb,
      totalCostLak: grandTotalCostLak,
      netProfitThb: grandNetProfitThb,
      netProfitLak: grandNetProfitLak,
    };

    const renderData = {
      user: req.session.user,
      title: 'รายงานกำไร-ขาดทุน (P&L)',
      list,
      summary,

      company,
      filters: {
        start_date: start,
        end_date: end,
        group_by: groupBy,
        include_revenue: includeRevenue,
        include_opex: includeOpex,
        include_capex: includeCapex,
        include_admin: includeAdmin
      }
    };

    if (print === '1' || print === 'true') {
      res.render('expenses/pl_print', {
        layout: false,
        ...renderData
      });
    } else {
      res.render('expenses/pl', renderData);
    }

  } catch (err) {
    console.error('[Expenses.plReport]', err);
    res.status(500).send('Error generating P&L report: ' + err.message);
  }
}
