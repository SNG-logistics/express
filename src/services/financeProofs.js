import {createHash} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import pool from '../config/db.js';
import {claimRequest} from './accountingService.js';

import {withPayers} from './legacyPayers.js';
const snapshot='private/finance/legacy-20261224.json';
export const legacy=withPayers(process.env.NODE_ENV==='development' && process.env.SNG_FOUNDING_ONLY!=='1' && existsSync(snapshot)
  ?JSON.parse(readFileSync(snapshot,'utf8')):{rows:[],summary:{}});
export const references=legacy.rows.map(r=>({
  id:r.id,source:'R',kind:r.type==='รายรับ'?'INCOME':'EXPENSE',day:r.date,category:r.category,
  amount:r.signed_amount.replace(/^-/,''),
  currency:r.currency,tui:r.tui,title:r.description,alerts:[],excelRow:r.excelRow,excelDate:r.excelDate,
  reviewPair:r.reviewPair,wallet:r.wallet
}));
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const types=[
  ['89504e470d0a1a0a','image/png'],['ffd8ff','image/jpeg'],['255044462d','application/pdf']
];
export function checkFiles(files){
  if(!files?.length || files.length>5) throw new RangeError('เลือก 1–5 ไฟล์');
  return files.map(({buffer,mimetype})=>{
    const mime=types.find(([prefix])=>buffer.subarray(0,8).toString('hex').startsWith(prefix))?.[1];
    if(!mime || mimetype!==mime || buffer.length>5242880 ||
      (mime==='application/pdf' && !buffer.subarray(-2048).includes('%%EOF')) ||
      (mime==='image/png' && !buffer.subarray(-16).includes('IEND')) ||
      (mime==='image/jpeg' && !buffer.subarray(-64).includes(Buffer.from('ffd9','hex'))))
      throw new RangeError('JPG / PNG / PDF ≤ 5 MB');
    return {buffer,mime,hash:digest(buffer)};
  });
}
async function actorName(db,id){
  const [[actor]]=await db.query('SELECT name FROM users WHERE id=?',[id]);
  if(!actor) throw new RangeError('ไม่พบผู้ใช้');
  return actor.name;
}
let proofTablesReady = false;
export async function ensureProofTables(db = pool) {
  if (proofTablesReady) return;
  await db.query(`CREATE TABLE IF NOT EXISTS finance_proofs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source CHAR(1) NOT NULL,
    source_id BIGINT UNSIGNED NOT NULL,
    transaction_day DATE NOT NULL,
    digest CHAR(64) NOT NULL UNIQUE,
    mime VARCHAR(40) NOT NULL,
    size_bytes INT UNSIGNED NOT NULL,
    uploaded_by BIGINT UNSIGNED NOT NULL,
    uploaded_name VARCHAR(180) NOT NULL,
    uploaded_at DATETIME(6) NOT NULL,
    INDEX proof_target(source,source_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS finance_proof_parts (
    proof_id BIGINT UNSIGNED NOT NULL,
    part_no INT UNSIGNED NOT NULL,
    content MEDIUMBLOB NOT NULL,
    PRIMARY KEY(proof_id,part_no),
    FOREIGN KEY(proof_id) REFERENCES finance_proofs(id)
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS finance_proof_reviews (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    proof_id BIGINT UNSIGNED NOT NULL,
    decision ENUM('VERIFIED','RETURNED') NOT NULL,
    note VARCHAR(500) NOT NULL,
    reviewer_id BIGINT UNSIGNED NOT NULL,
    reviewer_name VARCHAR(180) NOT NULL,
    reviewed_at DATETIME(6) NOT NULL,
    INDEX review_order(proof_id,id),
    FOREIGN KEY(proof_id) REFERENCES finance_proofs(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  proofTablesReady = true;
}

export async function storeProofs(db,row,files,actor){
  const name=await actorName(db,actor);
  for(const f of files){
    let result;
    try{
      [result]=await db.query(`INSERT INTO finance_proofs
        (source,source_id,transaction_day,digest,mime,size_bytes,uploaded_by,uploaded_name,uploaded_at)
        VALUES (?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6))`,
        [row.source,row.id,row.day,f.hash,f.mime,f.buffer.length,actor,name]);
    }catch(e){
      if(e.code==='ER_DUP_ENTRY') throw new RangeError('พบไฟล์ซ้ำ ไม่ได้บันทึกชุดนี้ / ໄຟລ໌ຊ້ຳ');
      throw e;
    }
    const chunk=256*1024;
    for(let i=0;i<f.buffer.length;i+=chunk){
      await db.query('INSERT INTO finance_proof_parts(proof_id,part_no,content) VALUES (?,?,?)',
        [result.insertId,i/chunk,f.buffer.subarray(i,i+chunk)]);
    }
  }
}
export async function proofTransaction(requestId,actor,fn){
  const db=await pool.getConnection();
  try{
    await db.beginTransaction();
    await claimRequest(db,requestId,actor);
    await fn(db);
    await db.commit();
  }catch(e){await db.rollback();throw e;}
  finally{db.release();}
}
export async function reviewProof(db,id,input,actor){
  const [[proof]]=await db.query('SELECT id FROM finance_proofs WHERE id=? FOR UPDATE',[id]);
  if(!proof) throw new RangeError('ไม่พบหลักฐาน');
  const [[latest]]=await db.query('SELECT CAST(MAX(id) AS CHAR) version FROM finance_proof_reviews WHERE proof_id=?',[id]);
  if(String(latest.version??0)!==input.revision) throw new RangeError('มีผู้ตรวจไปแล้ว กรุณาเปิดใหม่');
  const note=String(input.note||'').trim();
  if(!['VERIFIED','RETURNED'].includes(input.decision)||note.length>500||(!note&&input.decision==='RETURNED'))
    throw new RangeError('กรุณาระบุผลและเหตุผลเมื่อส่งกลับ');
  await db.query(`INSERT INTO finance_proof_reviews
    (proof_id,decision,note,reviewer_id,reviewer_name,reviewed_at) VALUES (?,?,?,?,?,UTC_TIMESTAMP(6))`,
    [id,input.decision,note,actor,await actorName(db,actor)]);
}
export async function proofList(){
  const [files]=await pool.query(`SELECT id,source,source_id,mime,uploaded_name,
    DATE_FORMAT(transaction_day,'%Y-%m-%d') day,
    DATE_FORMAT(DATE_ADD(uploaded_at,INTERVAL 7 HOUR),'%Y-%m-%d %H:%i:%s') uploaded
    FROM finance_proofs ORDER BY id DESC`);
  const [reviews]=await pool.query(`SELECT CAST(id AS CHAR) revision,proof_id,decision,note,reviewer_name,
    DATE_FORMAT(DATE_ADD(reviewed_at,INTERVAL 7 HOUR),'%Y-%m-%d %H:%i:%s') reviewed
    FROM finance_proof_reviews ORDER BY finance_proof_reviews.id DESC`);
  const map=new Map(files.map(f=>[String(f.id),Object.assign(f,{reviews:[]})]));
  for(const r of reviews) map.get(String(r.proof_id))?.reviews.push(r);
  return files;
}
