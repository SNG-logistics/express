import {validSource} from '../constants/finance.js'
import { protectCapital } from './capitalGuard.js';
import crypto from 'crypto';
import pool from '../config/db.js';

export const VALID_CURRENCIES = ['THB', 'LAK', 'USD'];
export const EXPENSE_CATEGORIES = ['TRIP', 'CAPITAL', 'ADMIN'];
export const INCOME_CATEGORIES = ['FREIGHT', 'COD', 'SERVICE', 'CAPITAL_IN', 'OTHER_INCOME'];

export const LEDGER_CATEGORY_MAP = {
  OPENING: 'ยอดยกมา',
  DEBT_OUT: 'ชำระหนี้เดิม',
  LOAN_IN: 'รับเงินกู้',
  TRIP: 'ค่าเที่ยวรถ',
  CAPITAL: 'ซื้อของเข้าบริษัท',
  ADMIN: 'ค่าใช้จ่ายทั่วไป',
  FREIGHT: 'รายรับค่าขนส่ง',
  COD: 'รายรับเก็บเงินปลายทาง (COD)',
  SERVICE: 'รายรับค่าบริการ/จัดซื้อ',
  CAPITAL_IN: 'เงินลงทุนเข้าบริษัท',
  OTHER_INCOME: 'รายรับอื่นๆ',
  TRANSFER: 'โอน/แลกเปลี่ยนระหว่างกระเป๋า',
};

import { businessDate, validatedDate, rateCalendar, requireOpen } from './accountingDays.js';
export { businessDate, validatedDate };

export async function claimRequest(conn, requestId, userId) {
  if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId)) {
    throw Object.assign(new RangeError('กรุณาโหลดแบบฟอร์มใหม่ก่อนบันทึก'),{code:'INVALID_REQUEST_ID'});
  }
  try {
    await conn.query('INSERT INTO accounting_requests (request_id, created_by) VALUES (?, ?)', [requestId, userId]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new RangeError('บันทึกแบบฟอร์มนี้แล้ว กรุณาตรวจสอบสมุดบัญชี');
    throw err;
  }
}

function validatedAmount(value) {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value)) || Number(value) <= 0) {
    throw new RangeError('กรอกยอดบวก ทศนิยมไม่เกิน 2 ตำแหน่ง');
  }
  return Number(value);
}

export async function getLatestRates(conn = pool) {
  const [[rateTHB_LAK]] = await conn.query(
    `SELECT rate FROM exchange_rates WHERE pair = 'THB_LAK' ORDER BY created_at DESC LIMIT 1`
  );
  const [[rateUSD_THB]] = await conn.query(
    `SELECT rate FROM exchange_rates WHERE pair = 'USD_THB' ORDER BY created_at DESC LIMIT 1`
  );
  return {
    thb_lak: Number(rateTHB_LAK?.rate) || 580,
    usd_thb: Number(rateUSD_THB?.rate) || 36,
  };
}

export function convertAmount(amount, currency, rates) {
  const amt = Number(amount) || 0;
  const thbLak = Number(rates?.thb_lak) || 580;
  const usdThb = Number(rates?.usd_thb) || 36;
  const cur = String(currency || 'THB').toUpperCase();

  if (cur === 'LAK') {
    return { thb: amt / thbLak, lak: amt };
  }
  if (cur === 'USD') {
    const thb = amt * usdThb;
    return { thb, lak: thb * thbLak };
  }
  return { thb: amt, lak: amt * thbLak };
}

export async function listWalletsWithBalances(conn = pool) {
  const [rows] = await conn.query(`
    SELECT
      w.id,
      w.code,
      w.name,
      w.currency,
      w.opening_balance,
      w.is_active,
      w.notes,
      COALESCE(SUM(CASE WHEN le.entry_type IN ('INCOME', 'TRANSFER_IN') THEN le.amount ELSE 0 END), 0) AS total_in,
      COALESCE(SUM(CASE WHEN le.entry_type IN ('EXPENSE', 'TRANSFER_OUT') THEN le.amount ELSE 0 END), 0) AS total_out,
      COUNT(le.id) AS entry_count
    FROM account_wallets w
    LEFT JOIN ledger_entries le ON le.wallet_id = w.id AND le.entry_date <= ?
    WHERE w.is_active = 1
    GROUP BY w.id, w.code, w.name, w.currency, w.opening_balance, w.is_active, w.notes
    ORDER BY FIELD(w.currency, 'THB', 'LAK', 'USD'), w.id ASC
  `, [businessDate()]);

  return rows.map(w => {
    const opening = Number(w.opening_balance) || 0;
    const totalIn = Number(w.total_in) || 0;
    const totalOut = Number(w.total_out) || 0;
    return {
      ...w,
      opening_balance: opening,
      total_in: totalIn,
      total_out: totalOut,
      current_balance: Number((opening + totalIn - totalOut).toFixed(2)),
      entry_count: Number(w.entry_count) || 0,
    };
  });
}

export async function getDefaultWalletForCurrency(currency, conn = pool) {
  const cur = VALID_CURRENCIES.includes(String(currency || '').toUpperCase())
    ? String(currency).toUpperCase()
    : 'THB';
  const codeMap = { THB: 'THB_CASH', LAK: 'LAK_CASH', USD: 'USD_CASH' };
  const [[wallet]] = await conn.query(
    `SELECT * FROM account_wallets WHERE currency = ? AND is_active = 1 ORDER BY (code = ?) DESC, id ASC LIMIT 1`,
    [cur, codeMap[cur]]
  );
  return wallet || null;
}

export async function resolveWallet(walletId, currency, conn = pool) {
  if (walletId) {
    const [[wallet]] = await conn.query(
      `SELECT * FROM account_wallets WHERE id = ? AND is_active = 1 LIMIT 1`,
      [Number(walletId)]
    );
    return wallet || null;
  }
  return getDefaultWalletForCurrency(currency, conn);
}

/**
 * Compute ledger entries with accurate chronological running balance per wallet.
 * Returns { entries (newest first), wallets, summary, filters }.
 */
export async function getLedgerWithRunningBalance(filters = {}, conn = pool) {
  const wallets = await listWalletsWithBalances(conn);
  const walletMap = new Map(wallets.map(w => [Number(w.id), w]));

  const where = [];
  const params = [];

  if (filters.wallet_id) {
    where.push('le.wallet_id = ?');
    params.push(Number(filters.wallet_id));
  }
  if (filters.entry_type && ['INCOME', 'EXPENSE', 'TRANSFER_IN', 'TRANSFER_OUT'].includes(filters.entry_type)) {
    where.push('le.entry_type = ?');
    params.push(filters.entry_type);
  }
  if (filters.category && filters.category.trim() !== '') {
    where.push('le.category = ?');
    params.push(filters.category.trim());
  }
  if (filters.trip_id) {
    where.push('le.trip_id = ?');
    params.push(Number(filters.trip_id));
  }
  if (filters.start_date) {
    where.push('le.entry_date >= ?');
    params.push(filters.start_date);
  }
  if (filters.end_date) {
    where.push('le.entry_date <= ?');
    params.push(filters.end_date);
  }

  const whereStr = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const [rawRows] = await conn.query(`
    SELECT
      le.*,ex.funding_source,
      IF(ex.id IS NULL,le.counterparty,ex.paid_by) AS counterparty,
      w.name AS wallet_name,
      w.code AS wallet_code,
      t.trip_no,
      o.job_no,
      u.name AS created_by_name
    FROM (
      SELECT l.*, a.opening_balance + SUM(
        CASE WHEN l.entry_type IN ('INCOME','TRANSFER_IN') THEN l.amount ELSE -l.amount END
      ) OVER (PARTITION BY l.wallet_id ORDER BY l.entry_date, l.id) AS running_balance
      FROM ledger_entries l JOIN account_wallets a ON a.id = l.wallet_id
    ) le
    JOIN account_wallets w ON w.id = le.wallet_id
    LEFT JOIN expenses ex ON ex.id=le.expense_id
    LEFT JOIN trips t ON t.id = le.trip_id
    LEFT JOIN orders o ON o.id = le.order_id
    LEFT JOIN users u ON u.id = le.created_by
    ${whereStr}
    ORDER BY le.entry_date DESC, le.id DESC
    LIMIT 1000
  `, params);


  const summary = {
    income_thb: 0, expense_thb: 0,
    income_lak: 0, expense_lak: 0,
    income_usd: 0, expense_usd: 0,
  };

  // Aggregate the full filtered set independently of the display limit.
  const [totals] = await conn.query(`
    SELECT le.entry_type, le.currency, SUM(IF(le.category IN ('CAPITAL_IN','LOAN_IN','DEBT_OUT','OPENING'),0,le.amount)) AS total
    FROM ledger_entries le
    ${whereStr}
    GROUP BY le.entry_type, le.currency
  `, params);
  for (const row of totals) {
    const key = (row.entry_type + '_' + row.currency).toLowerCase();
    if (Object.hasOwn(summary, key)) summary[key] = Number(row.total);
  }

  const withBalance = rawRows.map(row => {
    const wid = Number(row.wallet_id);
    const amt = Number(row.amount) || 0;
    const isIn = row.entry_type === 'INCOME' || row.entry_type === 'TRANSFER_IN';
    return {
      ...row,
      amount: amt,
      is_inflow: isIn,
      running_balance: Number(row.running_balance),
      wallet_currency: walletMap.get(wid)?.currency || row.currency,
    };
  });

  return { entries: withBalance, wallets, summary };
}

function sourceOf(value) {
  if(value==null || value==='')return null
  if(!validSource(value))throw new RangeError('แหล่งเงินไม่ถูกต้อง')
  return value
}

async function validateItem(raw, conn, v2 = false) {
  const amount = validatedAmount(raw.amount);
  const entryType = raw.entry_type;
  const categories = entryType === 'INCOME' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  const category = raw.category;
  if (process.env.REVENUE_PILOT==='1' && category==='FREIGHT' && (raw.trip_id || raw.order_id))
    throw new RangeError('รับค่าขนส่งของรอบรถผ่านรายการค้างรับตามออเดอร์');
  if (!['INCOME','EXPENSE'].includes(entryType) || !(categories.includes(category) || (v2 && entryType==='INCOME' && category==='LOAN_IN'))) {
    throw new RangeError('หมวดหมู่ไม่ตรงกับประเภทรายการ');
  }
  if (!raw.wallet_id && !VALID_CURRENCIES.includes(raw.currency)) throw new RangeError('กรุณาเลือกกระเป๋า');
  const wallet = await resolveWallet(raw.wallet_id, raw.currency, conn);
  if (!wallet || (raw.currency && raw.currency !== wallet.currency)) throw new RangeError('กระเป๋าหรือสกุลเงินไม่ถูกต้อง');
  const effectiveCurrency = wallet.currency;
  const entryDate = validatedDate(raw.entry_date);
  const title = String(raw.title || '').trim();
  const description = String(raw.description || '').trim() || null;
  const counterparty = String(raw.counterparty || '').trim() || null;
  if (!title || title.length > 120 || counterparty?.length > 120) throw new RangeError('กรุณาตรวจสอบชื่อรายการและคู่ค้า (สูงสุด 120 ตัวอักษร)');
  const tripId = raw.trip_id ? Number(raw.trip_id) : null;
  const orderId = raw.order_id ? Number(raw.order_id) : null;
  if (!v2 && category === 'TRIP' && !tripId) throw new RangeError('กรุณาระบุเที่ยวรถ');
  if (raw.trip_id && (!Number.isSafeInteger(tripId) || !(await conn.query('SELECT id FROM trips WHERE id = ?', [tripId]))[0].length)) throw new RangeError('ไม่พบเที่ยวรถ');
  if (raw.order_id && (!Number.isSafeInteger(orderId) || !(await conn.query("SELECT id FROM orders WHERE id = ? AND status <> 'CANCELLED' FOR UPDATE", [orderId]))[0].length)) throw new RangeError('ไม่พบออเดอร์');
  if (orderId && tripId && !(await conn.query('SELECT 1 FROM trip_orders WHERE trip_id=? AND order_id=?', [tripId, orderId]))[0].length) throw new RangeError('ออเดอร์ไม่ได้อยู่ในเที่ยวนี้');

  return { amount, entryType, category, wallet, effectiveCurrency, entryDate, title, description, counterparty, tripId, orderId };
}

/**
 * Atomic batch creation of INCOME or EXPENSE rows.
 * For EXPENSE rows, also inserts into `expenses` so existing OPEX/CAPEX/ADMIN
 * reports, trip pages, and print views stay 100% consistent.
 */
export async function createBatchEntries(items, userId, requestId, receiptImage = null, v2 = false, beforeCommit = null) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new RangeError('กรุณาเพิ่มรายการอย่างน้อย 1 รายการ');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await claimRequest(conn, requestId, userId);
    // Serialize batches and transfers in wallet ID order, including default wallets.
    await conn.query('SELECT id FROM account_wallets WHERE is_active=1 ORDER BY id FOR UPDATE');
    await requireOpen(conn, items.map(item => item.entry_date));
    const created = [];

    for (const raw of items) {
      const { amount, entryType, category, wallet, effectiveCurrency, entryDate, title, description, counterparty, tripId, orderId } = await validateItem(raw, conn, v2);
      await protectCapital(conn,effectiveCurrency,entryDate,entryType==='EXPENSE'?'EXPENSE':category);
      if (entryType==='EXPENSE' && wallet.code.startsWith('ADV_')) {
        const [[{remaining}]]=await conn.query(`
          SELECT ? + COALESCE(SUM(IF(entry_type IN ('INCOME','TRANSFER_IN'),amount,-amount)),0)
            - ? AS remaining FROM ledger_entries WHERE wallet_id=? AND entry_date<=?`,
          [wallet.opening_balance,amount,wallet.id,entryDate]);
        const [[{lowest}]]=await conn.query(`
          SELECT MIN(balance) lowest FROM (
            SELECT ? + SUM(IF(entry_type IN ('INCOME','TRANSFER_IN'),amount,-amount))
              OVER (ORDER BY entry_date,id) AS balance FROM ledger_entries
            WHERE wallet_id=? AND entry_date>?
          ) later`,[remaining,wallet.id,entryDate]);
        if (Number(remaining)<0 || Number(lowest)<0) throw new RangeError('เงินที่เบิกไว้ไม่พอจ่าย');
      }
      let expenseId = null;
      if (entryType === 'EXPENSE') {
        const [expResult] = await conn.query(`
          INSERT INTO expenses
            (category, type, description, amount, currency, wallet_id, paid_by, expense_date, trip_id, receipt_image, created_by, funding_source)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          category,
          title,
          description,
          amount,
          effectiveCurrency,
          wallet.id,
          counterparty,
          entryDate,
          tripId,
          receiptImage,
          userId, sourceOf(raw.funding_source),
        ]);
        expenseId = expResult.insertId;
      }

      const [leResult] = await conn.query(`
        INSERT INTO ledger_entries
          (wallet_id, entry_date, entry_type, category, title, description, amount, currency,
           trip_id, order_id, expense_id, counterparty, receipt_image, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        wallet.id,
        entryDate,
        entryType,
        category,
        title,
        description,
        amount,
        effectiveCurrency,
        tripId,
        orderId,
        expenseId,
        counterparty,
        receiptImage,
        userId,
      ]);

      await recordChange(conn, 'CREATE', userId, null, null, await readEntry(conn, leResult.insertId));
      created.push({
        ledger_id: leResult.insertId,
        expense_id: expenseId,
        entry_type: entryType,
        amount,
        currency: effectiveCurrency,
        wallet_id: wallet.id,
      });
    }

    if (created.length === 0) {
      throw new RangeError('กรุณากรอกยอดเงินมากกว่า 0 อย่างน้อย 1 รายการ');
    }

    if(beforeCommit) await beforeCommit(conn,created);
    await conn.commit();
    return created;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function createWalletTransfer({ fromWalletId, toWalletId, outAmount, inAmount, entryDate, description, userId, requestId }, holder = null) {
  const srcId = Number(fromWalletId);
  let dstId = Number(toWalletId);
  const outAmt = validatedAmount(outAmount);
  const inAmt = validatedAmount(inAmount);

  if (!Number.isSafeInteger(srcId) || srcId <= 0 || (!holder && (!Number.isSafeInteger(dstId) || dstId <= 0 || srcId === dstId))) {
    throw new RangeError('กรุณาเลือกกระเป๋าต้นทางและปลายทางให้แตกต่างกัน');
  }
  if (!Number.isFinite(outAmt) || outAmt <= 0 || !Number.isFinite(inAmt) || inAmt <= 0) {
    throw new RangeError('จำนวนเงินโอนออกและรับเข้าต้องมากกว่า 0');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const dateVal = validatedDate(entryDate);
    const today = businessDate();
    if (dateVal > today) throw new RangeError('ไม่สามารถโอนเงินล่วงหน้าได้');
    await claimRequest(conn, requestId, userId);
    if (holder) {
      const [accounts] = await conn.query('SELECT id,code,currency,is_active FROM account_wallets ORDER BY id FOR UPDATE');
      const source = accounts.find(w => Number(w.id) === srcId && w.is_active);
      if (!source || source.code.startsWith('ADV_')) throw new RangeError('เลือกบัญชีบริษัทที่ให้เบิกเงิน');
      const code = 'ADV_' + crypto.createHash('sha256').update(source.currency + ':' + holder.normalize().toLowerCase()).digest('hex').slice(0,24);
      const existing = accounts.find(w => w.code === code);
      if (existing) dstId = Number(existing.id);
      else {
        const [added] = await conn.query('INSERT INTO account_wallets(code,name,currency) VALUES (?,?,?)',
          [code, 'เงินที่ ' + holder + ' ถือ', source.currency]);
        dstId = added.insertId;
      }
    }
    const [locked] = await conn.query(
      'SELECT * FROM account_wallets WHERE id IN (?, ?) AND is_active=1 ORDER BY id FOR UPDATE',
      [srcId, dstId]
    );
    await requireOpen(conn, [dateVal]);
    for (const wallet of locked) await protectCapital(conn,wallet.currency,dateVal,'TRANSFER');
    const fromWallet = locked.find(w => Number(w.id) === srcId);
    const toWallet = locked.find(w => Number(w.id) === dstId);
    if (!fromWallet || !toWallet) {
      throw new RangeError('ไม่พบกระเป๋าเงินที่เลือก');
    }

    if (fromWallet.currency === toWallet.currency && outAmt !== inAmt) throw new RangeError('ยอดโอนสกุลเดียวกันต้องเท่ากัน');
    // A backdated transfer must be covered on its date and after every later posting.
    const [[{ covered }]] = await conn.query(`
      SELECT LEAST(
        COALESCE(SUM(IF(entry_date <= ?, delta, 0)), 0),
        COALESCE(MIN(IF(entry_date > ?, running, NULL)), COALESCE(SUM(delta), 0))
      ) + CAST(? AS DECIMAL(20,2)) >= CAST(? AS DECIMAL(20,2)) AS covered
      FROM (
        SELECT entry_date, delta, SUM(delta) OVER (ORDER BY entry_date,id) AS running
        FROM (
          SELECT id, entry_date, CASE WHEN entry_type IN ('INCOME','TRANSFER_IN') THEN amount ELSE -amount END AS delta
          FROM ledger_entries WHERE wallet_id=? AND entry_date <= ?
        ) movements
      ) balances
    `, [dateVal, dateVal, fromWallet.opening_balance, outAmt, srcId, today]);
    if (!Number(covered)) throw new RangeError('ยอดเงินต้นทางไม่พอสำหรับการโอนในวันที่เลือก');
    const groupId = crypto.randomBytes(12).toString('hex');
    const desc = description ? String(description).trim() : null;

    await conn.query(`
      INSERT INTO ledger_entries
        (wallet_id, entry_date, entry_type, category, title, description, amount, currency,
         counterparty, transfer_group_id, created_by)
      VALUES (?, ?, 'TRANSFER_OUT', 'TRANSFER', ?, ?, ?, ?, ?, ?, ?)
    `, [
      fromWallet.id,
      dateVal,
      `โอนออกไป ${toWallet.name}`,
      desc,
      outAmt,
      fromWallet.currency,
      toWallet.name,
      groupId,
      userId,
    ]);

    await conn.query(`
      INSERT INTO ledger_entries
        (wallet_id, entry_date, entry_type, category, title, description, amount, currency,
         counterparty, transfer_group_id, created_by)
      VALUES (?, ?, 'TRANSFER_IN', 'TRANSFER', ?, ?, ?, ?, ?, ?, ?)
    `, [
      toWallet.id,
      dateVal,
      `รับโอนจาก ${fromWallet.name}`,
      desc,
      inAmt,
      toWallet.currency,
      fromWallet.name,
      groupId,
      userId,
    ]);

    const pair = await readTransfer(conn, groupId);
    for (const row of pair) await recordChange(conn, 'CREATE', userId, null, null, row);
    await conn.commit();
    return { groupId, fromWallet, toWallet, outAmount: outAmt, inAmount: inAmt };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Real Profit per Trip: connects order revenues (via trip_orders) and extra
 * ledger income against actual trip expenses (expenses.category='TRIP' / trip_id).
 */
export async function getTripProfitReport({ startDate = '', endDate = '', tripId = '' } = {}, conn = pool) {
  const at = await rateCalendar(conn);
  const rates = at(businessDate());
  let estimated = false;
  function convert(value, currency, date) {
    const fx = at(date);
    if ((currency === 'USD' && !fx.usd_thb_date) || (currency === 'LAK' && !fx.thb_lak_date)) estimated = true;
    return convertAmount(value,currency,fx);
  }
  const where = [];
  const params = [];

  if (tripId) {
    where.push('t.id = ?');
    params.push(Number(tripId));
  }
  if (startDate) {
    where.push('COALESCE(t.trip_date, DATE(t.created_at)) >= ?');
    params.push(startDate);
  }
  if (endDate) {
    where.push('COALESCE(t.trip_date, DATE(t.created_at)) <= ?');
    params.push(endDate);
  }

  const whereStr = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const [trips] = await conn.query(`
    SELECT
      t.id, t.trip_no, t.trip_date, DATE_FORMAT(COALESCE(t.trip_date,t.created_at),'%Y-%m-%d') AS fx_day, t.direction, t.status, t.driver_name, t.vehicle
    FROM trips t
    ${whereStr}
    ORDER BY COALESCE(t.trip_date, DATE(t.created_at)) DESC, t.id DESC

  `, params);

  if (trips.length === 0) {
    return {
      rates,
      rows: [],
      summary: {
        tripCount: 0, orderCount: 0,
        orderRevenueThb: 0, extraIncomeThb: 0, totalRevenueThb: 0,
        tripCostThb: 0, netProfitThb: 0, marginPct: 0,
      },
    };
  }

  const tripIds = trips.map(t => t.id);

  // Order revenue per trip
  const [orderRows] = await conn.query(`
    SELECT
      to2.trip_id,
      COUNT(DISTINCT o.id) AS order_count,
      o.price_currency AS currency,
      COALESCE(SUM(o.price_amount), 0) AS revenue
    FROM trip_orders to2
    JOIN orders o ON o.id = to2.order_id
    JOIN trips active_trip ON active_trip.id=to2.trip_id AND COALESCE(active_trip.status,'') <> 'CANCELLED'
    WHERE to2.trip_id IN (?)
      AND o.status NOT IN ('CANCELLED','CUSTOMS_REJECTED', 'RETURN_TO_SENDER')
    GROUP BY to2.trip_id, o.price_currency
  `, [tripIds]);

  // Trip expenses from expenses table
  const [expenseRows] = await conn.query(`
    SELECT
      e.trip_id,
      e.currency, DATE_FORMAT(COALESCE(e.expense_date,e.created_at),'%Y-%m-%d') AS fx_day,
      COALESCE(SUM(e.amount), 0) AS cost
    FROM expenses e
    WHERE e.trip_id IN (?) AND e.category = 'TRIP'
    GROUP BY e.trip_id, e.currency, fx_day
  `, [tripIds]);

  // Extra income recorded in ledger_entries linked to trip
  const [extraIncomeRows] = await conn.query(`
    SELECT
      le.trip_id,
      le.currency, DATE_FORMAT(le.entry_date,'%Y-%m-%d') AS fx_day,
      COALESCE(SUM(le.amount), 0) AS income
    FROM ledger_entries le
    WHERE le.trip_id IN (?)
      AND le.entry_type = 'INCOME' AND le.category IN ('SERVICE','OTHER_INCOME')
    GROUP BY le.trip_id, le.currency, fx_day
  `, [tripIds]);

  const map = new Map();
  for (const t of trips) {
    map.set(t.id, {
      ...t,
      orderCount: 0,
      orderRevenueThb: 0,
      orderRevenueLak: 0,
      extraIncomeThb: 0,
      totalRevenueThb: 0,
      tripCostThb: 0,
      tripCostLak: 0,
      netProfitThb: 0,
      marginPct: 0,
    });
  }

  for (const r of orderRows) {
    const entry = map.get(r.trip_id);
    if (!entry) continue;
    const conv = convert(r.revenue, r.currency, entry.fx_day);
    entry.orderCount += Number(r.order_count) || 0;
    entry.orderRevenueThb += conv.thb;
    entry.orderRevenueLak += conv.lak;
  }

  for (const r of extraIncomeRows) {
    const entry = map.get(r.trip_id);
    if (!entry) continue;
    const conv = convert(r.income, r.currency, r.fx_day);
    entry.extraIncomeThb += conv.thb;
  }

  for (const r of expenseRows) {
    const entry = map.get(r.trip_id);
    if (!entry) continue;
    const conv = convert(r.cost, r.currency, r.fx_day);
    entry.tripCostThb += conv.thb;
    entry.tripCostLak += conv.lak;
  }

  const rows = [];
  const summary = {
    tripCount: trips.length,
    orderCount: 0,
    orderRevenueThb: 0,
    extraIncomeThb: 0,
    totalRevenueThb: 0,
    tripCostThb: 0,
    netProfitThb: 0,
    marginPct: 0,
  };

  for (const entry of map.values()) {
    entry.totalRevenueThb = entry.orderRevenueThb + entry.extraIncomeThb;
    entry.netProfitThb = entry.totalRevenueThb - entry.tripCostThb;
    entry.marginPct = entry.totalRevenueThb > 0
      ? (entry.netProfitThb / entry.totalRevenueThb) * 100
      : 0;
    rows.push(entry);

    summary.orderCount += entry.orderCount;
    summary.orderRevenueThb += entry.orderRevenueThb;
    summary.extraIncomeThb += entry.extraIncomeThb;
    summary.totalRevenueThb += entry.totalRevenueThb;
    summary.tripCostThb += entry.tripCostThb;
  }

  summary.netProfitThb = summary.totalRevenueThb - summary.tripCostThb;
  summary.marginPct = summary.totalRevenueThb > 0
    ? (summary.netProfitThb / summary.totalRevenueThb) * 100
    : 0;

  return { rates, rows, summary, estimated };
}

const snapshotSQL = `
  SELECT l.*, e.funding_source, (SELECT MAX(p.id) FROM finance_proofs p WHERE p.source='L' AND p.source_id=l.id) proof_id, DATE_FORMAT(l.entry_date,'%Y-%m-%d') AS entry_date,
    IF(e.id IS NULL,l.counterparty,e.paid_by) AS counterparty
  FROM ledger_entries l LEFT JOIN expenses e ON e.id=l.expense_id`;

async function readEntry(conn, id) {
  const [[row]] = await conn.query(snapshotSQL + ' WHERE l.id=?', [id]);
  if (!row) throw new RangeError('ไม่พบรายการ หรือรายการถูกยกเลิกแล้ว');
  return row;
}

async function readTransfer(conn, group) {
  const [rows] = await conn.query(snapshotSQL + " WHERE transfer_group_id=? ORDER BY FIELD(entry_type,'TRANSFER_OUT','TRANSFER_IN')", [group]);
  if (rows.length !== 2 || rows[0].entry_type !== 'TRANSFER_OUT' || rows[1].entry_type !== 'TRANSFER_IN') {
    throw new RangeError('ข้อมูลคู่โอนไม่ครบ กรุณาตรวจสอบสมุดบัญชี');
  }
  return rows;
}

async function recordChange(conn, action, actor, reason, before, after) {
  await conn.query(
    'INSERT INTO accounting_history (ledger_id,action,actor_id,reason,before_data,after_data) VALUES (?,?,?,?,?,?)',
    [(before || after).id, action, actor, reason, before && JSON.stringify(before), after && JSON.stringify(after)]
  );
}

export async function entryDetails(id, conn = pool) {
  if (!/^[1-9]\d*$/.test(String(id))) throw new RangeError('เลขรายการไม่ถูกต้อง');
  const row = await readEntry(conn, id);
  const rows = row.entry_type.startsWith('TRANSFER_') ? await readTransfer(conn, row.transfer_group_id) : [row];
  const [[{ revision }]] = await conn.query('SELECT MAX(id) AS revision FROM accounting_history WHERE ledger_id IN (?)', [rows.map(r => r.id)]);
  const version = crypto.createHash('sha256').update(JSON.stringify([rows, revision])).digest('hex');
  return { rows, version };
}

export async function history(ledgerId, page, conn = pool) {
  const params = [];
  if (ledgerId) {
    if (!/^[1-9]\d*$/.test(String(ledgerId))) throw new RangeError('เลขรายการไม่ถูกต้อง');
    params.push(ledgerId);
  }
  params.push((page - 1) * 50);
  const [rows] = await conn.query(`
    SELECT h.*, (SELECT MAX(p.id) FROM finance_proofs p WHERE p.source='L' AND p.source_id=h.ledger_id) linked_proof,u.name AS actor FROM accounting_history h LEFT JOIN users u ON u.id=h.actor_id
    ${ledgerId ? 'WHERE h.ledger_id=?' : ''}
    ORDER BY h.id DESC LIMIT 51 OFFSET ?`, params);
  return { more: rows.length > 50, events: rows.slice(0,50).map(r => ({
    ...r, before: JSON.parse(r.before_data), after: JSON.parse(r.after_data)
  })) };
}

// Preserve existing expense overdrafts, but do not allow a correction to
// increase a shortfall or leave a previously covered transfer unfunded.
async function shortfalls(conn, ids) {
  const [rows] = await conn.query(`
    SELECT l.id,l.wallet_id,l.entry_type,
      w.opening_balance + SUM(CASE WHEN l.entry_type IN ('INCOME','TRANSFER_IN') THEN l.amount ELSE -l.amount END)
      OVER (PARTITION BY l.wallet_id ORDER BY l.entry_date,l.id) AS balance
    FROM ledger_entries l JOIN account_wallets w ON w.id=l.wallet_id
    WHERE l.wallet_id IN (?) AND l.entry_date <= ?
    ORDER BY l.wallet_id,l.entry_date,l.id`, [ids, businessDate()]);
  const result = new Map();
  for (const row of rows) {
    const balance = Math.min(0, Number(row.balance));
    result.set('wallet'+row.wallet_id, balance);
    if (row.entry_type === 'TRANSFER_OUT') result.set('transfer'+row.id, balance);
  }
  return result;
}

// V2 never rewrites amounts. Correct an incorrect posting by reversing it.
async function protectReceipt(conn,id){

  const [[receipt]]=await conn.query('SELECT payment_id FROM revenue_receipts WHERE ledger_id=? FOR UPDATE',[id]);
  if(receipt)throw new RangeError('รายการรับเงินจริงผูกกับ Payment ห้ามแก้ไขโดยตรง');
}
export async function revisePosting(id, input, actor, manager) {
  if(typeof input.revision!=='string' || !/^(0|[1-9]\d{0,19})$/.test(input.revision))
    throw Object.assign(new RangeError('ไม่พบรุ่นข้อมูลที่ถูกต้อง กรุณาเปิดรายการใหม่'),{code:'INVALID_REVISION'});
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await claimRequest(conn,input.requestId,actor);
    await protectReceipt(conn,id);
    await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
    const [[row]]=await conn.query(snapshotSQL+' WHERE l.id=? FOR UPDATE',[id]);
    if (!row || row.transfer_group_id || row.category==='REVERSAL' ||
        !['INCOME','EXPENSE'].includes(row.entry_type)) throw new RangeError('รายการนี้ปรับไม่ได้');
    const [[latest]]=await conn.query(`SELECT CAST(h.id AS CHAR) id,actor_id,action,recorded_at FROM accounting_history h
      WHERE ledger_id=? ORDER BY h.id DESC LIMIT 1 FOR UPDATE`,[id]);
    const revision=String(latest?.id||0);
    const [[cancelled]]=await conn.query("SELECT id FROM accounting_history WHERE ledger_id=? AND action='CANCEL' LIMIT 1 FOR UPDATE",[id]);
    if(cancelled || revision!==input.revision){
      throw Object.assign(new RangeError('ข้อมูลเปลี่ยนแล้ว'),{code:'REVISION_CONFLICT',current:{
        id:row.id,previous:typeof input.revision==='string' && /^\d+$/.test(input.revision)?input.revision:'?',
        revision,action:latest?.action||'—',actor:latest?'User #'+latest.actor_id:'—',
        time:latest?.recorded_at?.toISOString()||'—',title:row.title,trip:row.trip_id
      }});
    }
    const reason=String(input.reason||'').trim();
    if(!reason || reason.length>500) throw new RangeError('กรุณาระบุเหตุผล');
    await requireOpen(conn,[row.entry_date,businessDate()]);
    await protectCapital(conn,row.currency,row.entry_date,row.entry_type==='EXPENSE'?'EXPENSE':row.category,id);
    if((await conn.query('SELECT id FROM capital_records WHERE ledger_id=? UNION ALL SELECT id FROM financial_investment_transactions WHERE ledger_id=? UNION ALL SELECT id FROM financial_old_balances WHERE ledger_id=?',[id,id,id]))[0].length)
      throw new RangeError('รายการผูกกับบัญชีทุน');
    if(input.action==='cancel' && manager){
      const isCapitalIn = row.category==='CAPITAL_IN';
      const before=isCapitalIn?null:await shortfalls(conn,[row.wallet_id]);
      const [result]=await conn.query(`INSERT INTO ledger_entries
        (wallet_id,entry_date,entry_type,category,title,description,amount,currency,created_by)
        VALUES (?,?,?,'REVERSAL',?,?,?,?,?)`,
        [row.wallet_id,businessDate(),row.entry_type==='INCOME'?'EXPENSE':'INCOME','#'+id,reason,row.amount,row.currency,actor]);
      if(!isCapitalIn){
        for(const [key,value] of await shortfalls(conn,[row.wallet_id]))
          if(value<(before.get(key)||0)) throw new RangeError('ยอดเงินไม่พอสำหรับกลับรายการ');
      }
      const reversal=await readEntry(conn,result.insertId);
      await recordChange(conn,'CREATE',actor,reason,null,reversal);
      await recordChange(conn,'CANCEL',actor,reason,row,reversal);
    } else {
      const link=input.action==='link' && !row.trip_id && input.trip_id && row.entry_type==='EXPENSE';
      if(!link && !(manager && input.action==='edit')) throw new RangeError('ไม่อนุญาตให้แก้ไข');
      const trip=input.trip_id||null;
      if(trip && (!/^[1-9]\d*$/.test(trip) || !(await conn.query('SELECT id FROM trips WHERE id=?',[trip]))[0].length)) throw new RangeError('ไม่พบรอบรถ');
      if(process.env.REVENUE_PILOT==='1' && row.category==='FREIGHT' && trip && String(trip)!==String(row.trip_id))
        throw new RangeError('ตรวจการผูกรับเงินผ่านออเดอร์ก่อน');
      const title=link?row.title:String(input.title||'').trim();
      if(!title || title.length>120) throw new RangeError('ตรวจรายละเอียด');
      if(!link && row.category==='CAPITAL_IN'){
        const newDate=input.entry_date?validatedDate(input.entry_date):row.entry_date;
        await requireOpen(conn,[newDate]);
        const newAmount=input.amount!==undefined && input.amount!==''?validatedAmount(input.amount):Number(row.amount);
        const wallet=input.wallet_id?await resolveWallet(input.wallet_id,null,conn):{id:row.wallet_id,currency:row.currency};
        if(!wallet) throw new RangeError('กระเป๋าหรือสกุลเงินไม่ถูกต้อง');
        const counterparty=input.counterparty!==undefined?(String(input.counterparty||'').trim()||null):row.counterparty;
        const description=input.description!==undefined?(String(input.description||'').trim()||null):row.description;
        if(counterparty?.length>120 || description?.length>500) throw new RangeError('ข้อความยาวเกินกำหนด');
        const unchanged=title===row.title &&
          String(newDate)===String(row.entry_date) &&
          newAmount===Number(row.amount) &&
          String(wallet.id)===String(row.wallet_id) &&
          wallet.currency===row.currency &&
          String(counterparty??'')===String(row.counterparty??'') &&
          String(description??'')===String(row.description??'');
        if(unchanged){
          await conn.commit();
          return false;
        }
        await conn.query(
          'UPDATE ledger_entries SET entry_date=?,amount=?,wallet_id=?,currency=?,title=?,counterparty=?,description=? WHERE id=?',
          [newDate,newAmount,wallet.id,wallet.currency,title,counterparty,description,id]
        );
        await recordChange(conn,'EDIT',actor,reason,row,await readEntry(conn,id));
      } else {
        if(title===row.title && String(trip??'')===String(row.trip_id??'')){
          // Consume this request once, without rewriting either record or adding a history event.
          await conn.commit();
          return false;
        }
        await conn.query('UPDATE ledger_entries SET title=?,trip_id=? WHERE id=?',[title,trip,id]);
        if(row.expense_id){
          const [update]=await conn.query('UPDATE expenses SET type=?,trip_id=? WHERE id=? AND amount=? AND currency=? AND trip_id <=> ?',[title,trip,row.expense_id,row.amount,row.currency,row.trip_id]);
          if(!update.affectedRows) throw new RangeError('ข้อมูลรายจ่ายไม่ตรง');
        }
        await recordChange(conn,'EDIT',actor,reason,row,await readEntry(conn,id));
      }
    }
    await conn.commit();
    return true;
  } catch(error){await conn.rollback();throw error;}
  finally {conn.release();}
}

export async function changeEntry(id, action, input, userId, attach = null) {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500) throw new RangeError('กรุณาระบุเหตุผลไม่เกิน 500 ตัวอักษร');
  if (!['EDIT','CANCEL'].includes(action)) throw new RangeError('คำสั่งไม่ถูกต้อง');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await claimRequest(conn, input.requestId, userId);
    await protectReceipt(conn,id);
    await conn.query('SELECT id FROM account_wallets ORDER BY id FOR UPDATE');
    if (!/^[1-9]\d*$/.test(String(id))) throw new RangeError('เลขรายการไม่ถูกต้อง');
    // Lock the legacy expense before taking a snapshot so trip settlements cannot
    // change its payer between version verification and the mirrored update.
    await conn.query(`SELECT e.id FROM expenses e JOIN ledger_entries l ON l.expense_id=e.id
      WHERE l.id=? FOR UPDATE`, [id]);
    const { rows, version } = await entryDetails(id, conn);
    for(const part of rows){
      const [[last]]=await conn.query('SELECT action FROM accounting_history WHERE ledger_id=? ORDER BY id DESC LIMIT 1',[part.id])
      if(part.category==='REVERSAL'||last?.action==='CANCEL')throw new RangeError('รายการกลับบัญชีหรือยกเลิกแล้ว ห้ามแก้ไขซ้ำ')
    }
    if (version !== input.version) throw new RangeError('ข้อมูลเปลี่ยนแล้ว กรุณาเปิดรายการใหม่');
    await requireOpen(conn, [...rows.map(r => r.entry_date), ...(action === 'EDIT' ? [input.entry_date] : [])]);
    for (const part of rows) {
      const kind = part.entry_type==='EXPENSE' ? 'EXPENSE' : part.category;
      await protectCapital(conn,part.currency,part.entry_date,kind,part.id);
      if (action==='EDIT') await protectCapital(conn,part.currency,input.entry_date,kind);
    }
    const [row, incoming] = rows;
    if(action==='EDIT' && row.entry_type==='INCOME'){
      if(row.category==='CAPITAL_IN'){
        if(input.category!=='CAPITAL_IN'||!['พี่ตุ้ย','พี่เก่ง'].includes(input.counterparty)||(!row.proof_id&&!attach)) throw new RangeError('ตรวจผู้ลงทุนและสลิป')
      }else if(!['SERVICE','OTHER_INCOME'].includes(input.category))throw new RangeError('ไม่สามารถเปลี่ยนประเภทเป็นทุนหรือค่าขนส่ง')
    }
    const ids = rows.map(r => r.wallet_id);
    if (!incoming && action === 'EDIT') {
      if (!Number.isSafeInteger(Number(input.wallet_id)) || Number(input.wallet_id) < 1) throw new RangeError('กรุณาเลือกกระเป๋า');
      ids.push(Number(input.wallet_id));
    }
    const before = await shortfalls(conn, ids);
    if (row.entry_type === 'EXPENSE') {
      const [[expense]] = await conn.query('SELECT id FROM expenses WHERE id=? FOR UPDATE', [row.expense_id]);
      if (!expense) throw new RangeError('ไม่พบรายจ่ายต้นฉบับ');
    }
    if (action === 'CANCEL') {
      await conn.query('DELETE FROM ledger_entries WHERE id IN (?)', [rows.map(r => r.id)]);
      if (row.entry_type === 'EXPENSE') await conn.query('DELETE FROM expenses WHERE id=?', [row.expense_id]);
    } else if (incoming) {
      const date = validatedDate(input.entry_date);
      if (date > businessDate()) throw new RangeError('ไม่สามารถโอนเงินล่วงหน้าได้');
      const out = validatedAmount(input.outAmount);
      const received = validatedAmount(input.inAmount);
      if (row.currency === incoming.currency && out !== received) throw new RangeError('ยอดโอนสกุลเดียวกันต้องเท่ากัน');
      for (const part of rows) {
        await conn.query('UPDATE ledger_entries SET amount=?,entry_date=?,description=? WHERE id=?',
          [part === row ? out : received, date, String(input.description || '').trim() || null, part.id]);
      }
    } else {
      const v = await validateItem({ ...input, currency: undefined, entry_type: row.entry_type }, conn);
      await protectCapital(conn,v.effectiveCurrency,v.entryDate,v.entryType==='EXPENSE'?'EXPENSE':v.category);
      const values = [v.category,v.title,v.description,v.amount,v.effectiveCurrency,v.wallet.id,v.counterparty,v.entryDate,v.tripId];
      await conn.query(`UPDATE ledger_entries SET category=?,title=?,description=?,amount=?,currency=?,
        wallet_id=?,counterparty=?,entry_date=?,trip_id=?,order_id=? WHERE id=?`, [...values,v.orderId,row.id]);
      if (row.entry_type === 'EXPENSE') {
        await conn.query(`UPDATE expenses SET category=?,type=?,description=?,amount=?,currency=?,
          wallet_id=?,paid_by=?,expense_date=?,trip_id=?,funding_source=? WHERE id=?`, [...values,sourceOf(input.funding_source ?? row.funding_source),row.expense_id]);
      }
    }
    for (const [key, balance] of await shortfalls(conn, ids)) {
      if (balance < (before.get(key) || 0)) throw new RangeError('การเปลี่ยนแปลงทำให้เงินไม่พอ กรุณาตรวจสอบรายการที่เกี่ยวข้อง');
    }
    if (attach && action==='EDIT') await attach(conn,row);
    for (const original of rows) {
      const updated = action === 'EDIT' ? await readEntry(conn, original.id) : null;
      await recordChange(conn, action, userId, reason, original, updated);
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
