import pool from '../config/db.js';

// Reference register only. Positive amounts are potential advances, not revenue.
const register = [
  [101,'05-01',50000],[206,'10-06',100000],[217,'10-07',-15274],
  [221,'10-16',-16626],[223,'10-25',-20953],[230,'11-07',-16550],
  [237,'11-15',-19197],[242,'11-27',-13200],[249,'12-04',-13947],
  [250,'12-06',-16947],[208,'12-09',17000],[209,'12-14',50000]
];

export function compareRegister(records) {
  const byId = new Map(records.map(r => [Number(r.id), r]));
  let advances = 0, costs = 0, low = 0, lowDate = '';
  const rows = register.map(([id, date, amount]) => {
    const actual = byId.get(id);
    const day = '2026-' + date;
    const legacy = day < '2026-10-01';
    const matched = actual && actual.day === day && actual.currency === 'THB'
      && Number(actual.satang) === Math.abs(amount) * 100;
    if (!legacy) {
      if (amount > 0) advances += amount;
      else costs -= amount;
      if (advances - costs < low) {
        low = advances - costs;
        lowDate = day;
      }
    }
    return {id, day, amount, legacy, balance:legacy ? null : advances - costs,
      status: !actual ? 'ไม่พบในบัญชี' : matched ? 'ข้อมูลตรง · รอหลักฐาน' : 'ข้อมูลไม่ตรง',
      matched:Boolean(matched)};
  });
  return {rows, advances, costs, low, lowDate};
}

export async function tripFunds(req,res,next) {
  try {
    const [records] = await pool.query(
      "SELECT id, DATE_FORMAT(expense_date,'%Y-%m-%d') AS day, currency, amount * 100 AS satang FROM expenses WHERE id IN (?)",
      [register.map(([id]) => id)]);
    const period = ['old','all'].includes(req.query.period) ? req.query.period : 'new';
    res.set('Cache-Control','private, no-store');
    res.render('trip-funds',{title:'เงินวิ่งรถ',period,...compareRegister(records)});
  } catch (error) { next(error); }
}
