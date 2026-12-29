import {financeGuard,permissions} from '../middleware/financePolicy.js'
import { Router } from 'express';
import multer from 'multer';
import {randomUUID} from 'node:crypto';
import pool from '../config/db.js';
import {businessDate} from '../services/accountingDays.js';
import * as capital from '../services/capital.js';

const router=Router();
const upload=multer({storage:multer.memoryStorage(),limits:{files:1,fileSize:4*1024*1024,fields:30,fieldSize:4096}}).single('proof');
router.use(financeGuard.view);
router.get('/document/:id',async(req,res,next)=>{
  try {
    const [[doc]]=await pool.query('SELECT mime FROM capital_documents WHERE id=?',[req.params.id]);
    if (!doc) return res.sendStatus(404);
    const [parts]=await pool.query('SELECT content FROM capital_document_parts WHERE document_id=? ORDER BY part_no',[req.params.id]);
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="proof-'+Number(req.params.id)+'.'+doc.mime.split('/')[1]+'"'}).type(doc.mime).send(Buffer.concat(parts.map(p=>p.content)));
  } catch(err){ next(err); }
});
router.get(['/', '/report.xlsx','/report.pdf'],async(req,res,next)=>{
  let conn;
  try {
    const currency=capital.currencyOf(req.query.currency||'THB');
    conn=await pool.getConnection();
    await conn.beginTransaction();
    const view=await capital.capitalView(currency,conn);
    await conn.commit();
    conn.release();
    conn=null;
    res.set('Cache-Control','private, no-store');
    if (req.path!=='/') {
      if (!view.cycle) return res.status(400).send('ยังไม่ได้เริ่มตรวจยอด');
      const {workbook,pdfReport}=await import('../services/capitalReports.js');
      const pdf=req.path.endsWith('pdf');
      const data=await (pdf?pdfReport:workbook)(view);
      return res.attachment('capital-'+currency+'-'+view.start+(pdf?'.pdf':'.xlsx')).send(data);
    }
    const user=req.session.user;
    res.render('capital',{title:'เงินทุนและงบประมาณ',v:view,capital,manager:capital.isManager(user.role),
      writer:permissions(user).post,uid:Number(user.id),randomUUID,today:businessDate()});
  } catch(err) {
    if (conn) await conn.rollback();
    if (err instanceof RangeError) return res.status(400).send(err.message);
    next(err);
  } finally { conn?.release(); }
});
router.post('/',financeGuard.post,(req,res)=>{
  upload(req,res,async err=>{
    let currency='THB';
    try {
      currency=capital.currencyOf(req.query.currency);
      if (req.body?.action==='confirmActual') throw new RangeError('กรุณาใช้หน้าลงยอด');
      if (err) throw new RangeError('รับไฟล์หลักฐานได้ครั้งละ 1 ไฟล์ ไม่เกิน 4 MB');
      await capital.transactCapital({...req.body,currency},req.session.user,req.file);
      req.session.flash={type:'success',message:'บันทึกการทำรายการแล้ว'};
    } catch(error) {
      if (!(error instanceof RangeError)) console.error('[Capital]',error.code||error.name);
      req.session.flash={type:'error',message:error instanceof RangeError?error.message:'บันทึกไม่สำเร็จ กรุณาตรวจสอบข้อมูล'};
    }
    res.redirect('/accounting/capital?currency='+currency);
  });
});
export default router;
