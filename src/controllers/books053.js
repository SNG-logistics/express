import multer from 'multer'
import pool from '../config/db.js'
import {books} from '../services/books053.js'
import {digest,checkFiles,storeProofs} from '../services/financeProofs.js'
const upload=multer({limits:{files:1,fileSize:5242880,fields:220,fieldSize:4096}}).single('proof')
export function slip(req,res,next){
  upload(req,res,err=>{
    try{
      if(err) return res.status(400).send('ตรวจไฟล์และขนาดไม่เกิน 5 MB')
      if(req.file){
        const files=checkFiles([req.file])
        req.saveSlip=(db,data)=>storeProofs(db,{source:'L',id:Array.isArray(data)?data[0].ledger_id:data.id,day:req.body.entry_date||req.body.items[0].entry_date},files,req.session.user.id)
      }
      next()
    }catch(error){res.status(400).send('เลือก JPG PNG หรือ PDF ไม่เกิน 5 MB')}
  })
}
export async function evidence(req,res,next){
  try{
    const [[f]]=await pool.query('SELECT mime,digest,size_bytes FROM finance_proofs WHERE id=?',[req.params.id])
    if(!f)return res.sendStatus(404)
    const [parts]=await pool.query('SELECT content FROM finance_proof_parts WHERE proof_id=? ORDER BY part_no',[req.params.id])
    const data=Buffer.concat(parts.map(p=>p.content))
    if(data.length!==f.size_bytes||digest(data)!==f.digest)return res.sendStatus(409)
    res.set({'X-Content-Type-Options':'nosniff','Cache-Control':'private,no-store'}).attachment('proof-'+f.digest.slice(0,10)+'.'+f.mime.split('/')[1]).type(f.mime).send(data)
  }catch(err){next(err)}
}
export async function dashboard(req,res,next){
  try{
    const page=req.path.slice(1)
    const title={overview:'ภาพรวมการเงิน',funds:'เงินลงทุนพี่ตุ้ยและพี่เก่ง',trips:'ต้นทุนต่อรอบรถ',due:'ลูกหนี้และยอดค้างรับ',profit:'สรุปกำไร–ขาดทุน'}[page]
    const report=await books()
    if(page==='trips'&&req.query.trip_id){
      if(!/^[1-9]\d*$/.test(req.query.trip_id))return res.sendStatus(400)
      report.trips=report.trips.filter(t=>String(t.id)===req.query.trip_id)
    }
    res.render('books053',{page,title,...report})
  }catch(err){next(err)}
}
