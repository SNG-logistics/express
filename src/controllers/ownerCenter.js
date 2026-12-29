import pool from '../config/db.js'
import {businessDate,lastClose} from '../services/accountingDays.js'
import {books,pairSQL,start} from '../services/books053.js'

export async function ownerCenter(req,res,next){
  try{
    const [[actor]]=await pool.query("SELECT role,status FROM users WHERE id=?",[req.session.user.id])
    if(actor?.status!=='active'||actor.role!=='owner')return res.sendStatus(403)
    const report=await books()
    const cutoff=await lastClose(pool)
    const [issues]=await pool.query(`SELECT l.id,l.title,l.amount,l.currency,DATE_FORMAT(l.entry_date,'%Y-%m-%d') day,
      CASE WHEN l.expense_id IS NULL THEN 'ยังไม่ผูกรายจ่าย' WHEN e.id IS NULL THEN 'ไม่พบรายจ่ายต้นทาง'
        ELSE 'ยอด สกุลเงิน หรือรอบรถไม่ตรง' END reason
      FROM ledger_entries l LEFT JOIN expenses e ON e.id=l.expense_id
      WHERE l.entry_type='EXPENSE' AND l.category<>'REVERSAL'
      AND (e.id IS NULL OR e.amount<>l.amount OR BINARY e.currency<>BINARY l.currency OR NOT(e.trip_id<=>l.trip_id))
      ORDER BY l.entry_date DESC,l.id DESC`)
    const [pairs]=await pool.query(pairSQL)
    const [corrections]=await pool.query(`SELECT c.trip_id,t.trip_no,c.reason,c.recorded_at,u.name
      FROM trip_corrections c LEFT JOIN trips t ON t.id=c.trip_id LEFT JOIN users u ON u.id=c.actor_id
      ORDER BY c.id DESC LIMIT 20`)
    res.set('Cache-Control','private,no-store')
    res.render('owner-center',{title:'ศูนย์ควบคุม Owner',cutoff,issues,pairs,corrections,today:businessDate(),...report,
      legacy:issues.filter(i=>i.day&&i.day<start).length})
  }catch(err){next(err)}
}
