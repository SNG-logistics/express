import {sync,preview,confirmReceipt,incident,installed} from '../services/revenuePilot.js';
import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {checkFiles,storeProofs,ensureProofTables,proofTransaction,proofList,reviewProof,references,legacy,digest} from '../services/financeProofs.js';
import path from 'node:path';
import multer from 'multer';
import pool from '../config/db.js';
import {requireLogin,requireRole,ROLES_FINANCE,ROLES_FINANCE_VIEW,normalizeRole} from '../middleware/auth.js';
import {createBatchEntries,createWalletTransfer,revisePosting,businessDate} from '../services/accountingService.js';
import {report,money,cents,missingTables} from '../services/financeV2.js';

const router=Router();
const root='/accounting/v2';
const folder=path.resolve('private/finance');
const upload=multer({limits:{files:5,fileSize:5242880,fields:16,fieldSize:4096}}).array('proof',5);
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
router.use(requireLogin,requireRole(ROLES_FINANCE_VIEW),(req,res,next)=>{
  res.set('Cache-Control','private, no-store');
  const role=normalizeRole(req.session.user.role);
  res.locals.manager=['admin','owner','manager'].includes(role);
  res.locals.writer=res.locals.manager || role==='finance';
  next();
});
router.get('/proof/:name', (req,res,next)=>{
  if(!/^[a-f0-9-]{36}\.(png|jpg|pdf)$/.test(req.params.name)) return res.sendStatus(404);
  res.download(path.join(folder,req.params.name),err=>{if(err) next(err);});
});
router.get('/',(req,res)=>res.redirect(root+'/overview'));
router.get('/form-token',requireRole(ROLES_FINANCE),(req,res)=>{
  res.json({csrf:res.locals.csrfToken,actor:String(req.session.user.id)});
});
function unavailable(res,missing){
  const message=res.locals.lang==='lo'?'ຂໍ້ມູນບໍ່ຄົບ ປິດການບັນທຶກແລະສົ່ງອອກ':'ข้อมูลไม่ครบ ปิดการบันทึกและส่งออก กรุณาแจ้งผู้ดูแลระบบ';
  return res.status(503).type('text').send(message+' · '+missing.map(n=>'FIN-SCHEMA-'+n).join(', '));
}
router.post('*',requireRole(ROLES_FINANCE),wrap(async(req,res,next)=>{
  const missing=await missingTables();
  if(missing.length) return unavailable(res,missing);
  next();
}));
router.get('/file/:id',wrap(async(req,res)=>{
  if(!/^[1-9]\d*$/.test(req.params.id)) return res.sendStatus(404);
  const [[f]]=await pool.query('SELECT mime,digest,size_bytes FROM finance_proofs WHERE id=?',[req.params.id]);
  if(!f) return res.sendStatus(404);
  const [parts]=await pool.query('SELECT content FROM finance_proof_parts WHERE proof_id=? ORDER BY part_no',[req.params.id]);
  const data=Buffer.concat(parts.map(p=>p.content));
  if(data.length!==f.size_bytes||digest(data)!==f.digest) throw new Error('Evidence integrity check failed');
  res.set('X-Content-Type-Options','nosniff').attachment('proof-'+req.params.id+'.'+f.mime.split('/')[1]).type(f.mime).send(data);
}));
router.post('/attach/:source/:id',upload,wrap(async(req,res)=>{
  const {source,id}=req.params;
  if(!/^[1-9]\d*$/.test(id)) throw new RangeError('ID');
  const list=source==='R'?references:(await report()).rows;
  const row=list?.find(r=>r.source===source && String(r.id)===id);
  if(!row || !row.day) throw new RangeError('ไม่พบรายการ');
  const files=checkFiles(req.files);
  const actor=req.session.user.id;
  await ensureProofTables();
  await proofTransaction(req.body.requestId,actor,async db=>{
    if(source!=='R'){
      const tables={L:'ledger_entries',E:'expenses',C:'cod_settlements',P:'payments',K:'capital_records',I:'financial_investment_transactions',B:'financial_old_balances'};
      const [[locked]]=await db.query('SELECT id FROM ?? WHERE id=? FOR UPDATE',[tables[source],id]);
      if(!locked) throw new RangeError('ไม่พบรายการ');
    }
    await storeProofs(db,row,files,actor);
  });
  if(req.get('Accept')==='application/json') return res.json({saved:true,ref:source+id});
  res.redirect(303,req.body.returnTo==='overview'?root+'/overview':root+'/proofs?ref='+source+id);
}));
router.post('/review/:id',wrap(async(req,res)=>{
  if(!/^[1-9]\d*$/.test(req.params.id)) throw new RangeError('ID');
  const actor=req.session.user.id;
  await proofTransaction(req.body.requestId,actor,db=>reviewProof(db,req.params.id,req.body,actor));
  res.redirect(303,root+'/proofs');
}));
router.post('/pilot/:action',wrap(async(req,res)=>{
  const actor=req.session.user.id;
  const action=req.params.action;
  if(action==='receive')await confirmReceipt(req.body,actor);
  else if(action==='apply')await sync('BACKFILL',actor,req.body);
  else if(action==='switch' && res.locals.manager)await sync('SWITCH',actor,req.body);
  else throw new RangeError('ไม่มีสิทธิ์ดำเนินการ');
  req.session.flash={type:'success',message:'บันทึกแล้ว'};
  res.redirect(303,action==='switch'?'/trips':root+(action==='receive'?'/history':'/trips'));
}));
router.get('/:page',wrap(async(req,res,next)=>{
  const page=req.params.page;
  if(!['overview','entry','trips','history','proofs'].includes(page)) return next();
  const data=await report();
  if(data.pilot){
    data.pilot.filter=String(req.query.order_id||'');
    if(page==='trips' && req.query.preview==='1')data.pilot.plan=await preview();
  }
  if (process.env.NODE_ENV==='development' && process.env.SNG_FOUNDING_ONLY==='1' &&
      ['overview','history'].includes(page)) {
    [data.founding] = await pool.query(
      "SELECT legacy_id, DATE_FORMAT(founded_on,'%d/%m/%Y') AS day, currency, amount FROM founding_records ORDER BY founded_on"
    );
  }
  if(data.missing.length){
    console.warn('[finance-v2] missing tables',data.missing.join(','));
    if(data.blocked || req.query.csv==='1') return unavailable(res,data.missing);
    res.locals.writer=false;
    res.locals.manager=false;
  }
  const q=Object.fromEntries(['from','to','kind','category','trip_id','alert','scope','missingProof','ref','keng','tui'].map(k=>[k,typeof req.query[k]==='string'?req.query[k]:'']));
  const tripFrom = (page==='trips' && !q.from) ? '2026-10-01' : q.from;
  if(page==='trips' && tripFrom){
    data.trips = data.trips.filter(t => !t.day || t.day >= tripFrom);
  }
  const files=['overview','history','proofs'].includes(page)?await proofList().catch(()=>[]):[];
  if(page==='proofs'){
    const list=files.filter(f=>(!q.ref || f.source+f.source_id===q.ref)&&
      (req.query.pending!=='1'||!f.reviews.length)).map(f=>({...f,requestId:randomUUID()}));
    return res.render('finance-proofs',{root,title:'SNG EXPRESS · V2',list});
  }
  if(page==='history' && q.scope==='legacy') data.rows=references.map(r=>({...r}));
  const counts=new Map();
  const proofsByRef=new Map();
  for(const f of files){
    const key=f.source+f.source_id;
    counts.set(key,(counts.get(key)||0)+1);
    const list=proofsByRef.get(key)||[];
    list.push(f);
    proofsByRef.set(key,list);
  }
  for(const row of data.rows){
    const key=row.source+row.id;
    row.proofFiles=proofsByRef.get(key)||[];
    row.proofCount=row.proofFiles.length+(row.receipt_image?1:0);
  }
  const ledgerCapitalRows=data.rows
    .filter(r=>r.source==='L' && r.category==='CAPITAL_IN' && !r.cancelled)
    .map(r=>({...r,requestId:randomUUID(),attachmentId:randomUUID(),revision:String(r.revision ?? 0)}));
  let expenseFoundingRows=[];
  if(page==='overview'){
    const [expRows]=await pool.query(`
      SELECT 'E' AS source, e.id, DATE_FORMAT(e.expense_date,'%Y-%m-%d') AS day,
        e.category, e.type AS title, e.amount, COALESCE(e.currency,'THB') AS currency,
        e.wallet_id, e.paid_by AS counterparty, e.description, e.receipt_image
      FROM expenses e
      WHERE e.category <> 'TRIP' AND e.trip_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.expense_id = e.id AND l.category = 'CAPITAL_IN')
      ORDER BY e.expense_date DESC, e.id DESC
    `);
    expenseFoundingRows=expRows
      .map(r=>{
        const proofFiles=proofsByRef.get('E'+r.id)||[];
        const hasReceipt=typeof r.receipt_image==='string' && r.receipt_image.trim()!=='';
        return {...r,proofFiles,proofCount:proofFiles.length+(hasReceipt?1:0),attachmentId:randomUUID(),fromExpenses:true};
      })
      .filter(r=>r.proofCount>0);
  }
  const capitalRows=[...ledgerCapitalRows,...expenseFoundingRows]
    .sort((a,b)=>(b.day||'').localeCompare(a.day||'') || Number(b.id)-Number(a.id));
  const capitalSumMap=new Map();
  for(const r of capitalRows){
    const cur=r.currency||'THB';
    const entry=capitalSumMap.get(cur)||{total:0n,ledger:0n,expenses:0n,count:0};
    const amt=cents(r.amount);
    entry.total+=amt;
    if(r.source==='L') entry.ledger+=amt;
    else entry.expenses+=amt;
    entry.count++;
    capitalSumMap.set(cur,entry);
  }
  const capitalTotals=[...capitalSumMap.entries()].map(([currency,s])=>({
    currency,amount:money(s.total),ledger:money(s.ledger),expenses:money(s.expenses),count:s.count
  }));
  const filtered=data.rows.filter(r=>(!q.from || r.day>=q.from) && (!q.to || r.day<=q.to)
    && (!q.kind || r.kind===q.kind) && (!q.category || r.category===q.category)
    && (!q.trip_id || String(r.trip_id)===q.trip_id) && (!q.alert || r.alerts.length)
    && (!data.pilot?.filter || String(r.order_id)===data.pilot.filter)
    && (!q.missingProof || !r.proofCount) && (!q.keng || r.excelRow) && (!q.tui || r.tui)
    && (!q.ref || q.ref===String(r.id) || q.ref===r.source+r.id));
  if(page==='history' && req.query.csv==='1'){
    const fields=['source','id','day','kind','category','title','amount','currency','wallet_id','trip_id','order_id','counterparty','description','created_by','cancelled','alerts','payment_id','receipt_method','proofCount','excelRow','excelDate','reviewPair'];
    const cell=v=>'"'+String(v??'').replace(/^[\s]*[=+@-]/,"'$&").replaceAll('"','""')+'"';
    return res.attachment('sng-v2.csv').type('text/csv').send('\uFEFF'+[fields.join(','),...filtered.map(r=>fields.map(f=>cell(f==='alerts'?r.alerts.map(a=>'FIN-'+r.source+r.id+'-'+a):r[f])).join(','))].join('\r\n'));
  }
  const events=page==='history' && /^[1-9]\d*$/.test(req.query.audit||'')?
    (await pool.query('SELECT h.*,u.name actor FROM accounting_history h LEFT JOIN users u ON u.id=h.actor_id WHERE ledger_id=? ORDER BY h.id DESC',[req.query.audit]))[0]:[];
  const index=Math.max(1,parseInt(req.query.p,10)||1);
  const visible=filtered.slice((index-1)*50,index*50);
  const forms=visible.map(row=>({...row,requestId:randomUUID(),attachmentId:randomUUID(),revision:String(row.revision ?? 0)}));
  res.render('finance-v2',{...data,page,q,events,index,count:filtered.length,filtered:forms,
    capitalRows,capitalTotals,
    root,money,legacy,entryId:randomUUID(),transferId:randomUUID(),actorId:String(req.session.user.id),title:'SNG EXPRESS · V2'});
}));
router.post('/transfer',requireRole(ROLES_FINANCE),wrap(async(req,res)=>{
  await createWalletTransfer({...req.body,userId:req.session.user.id});
  res.redirect(303,root+'/history');
}));
router.post('/entry',requireRole(ROLES_FINANCE),upload,wrap(async(req,res)=>{
  const b=req.body;
  if(installed() && b.category==='FREIGHT')throw new RangeError('กรุณาเลือกรายการค้างรับตามออเดอร์');
  if(!b.wallet_id || !b.currency || b.entry_date>businessDate()) throw new RangeError('ตรวจวันที่ กระเป๋า และสกุลเงิน');
  const files=req.files?.length?checkFiles(req.files):[];
  if(files.length) await ensureProofTables();
  const actor=req.session.user.id;
  const canOverrideClosed=['admin','owner'].includes(normalizeRole(req.session.user.role));
  await createBatchEntries([{...b,order_id:null}],actor,b.requestId,null,true,
    files.length?(db,[row])=>storeProofs(db,{source:'L',id:row.ledger_id,day:b.entry_date},files,actor):null,
    canOverrideClosed);
  req.session.flash={type:'success',message:res.locals.lang==='lo'?'ບັນທຶກແລ້ວ':'บันทึกแล้ว'};
  if(req.get('Accept')==='application/json') return res.json({saved:true});
  res.redirect(303,b.returnTo==='overview'?root+'/overview':root+'/history');
}));
router.post('/revise/:id',requireRole(ROLES_FINANCE),wrap(async(req,res)=>{
  if(!/^[1-9]\d*$/.test(req.params.id)) throw new RangeError('ID');
  const canOverrideClosed=['admin','owner'].includes(normalizeRole(req.session.user.role));
  const changed=await revisePosting(req.params.id,req.body,req.session.user.id,res.locals.manager,canOverrideClosed);
  if(req.get('Accept')==='application/json') return res.json({saved:true,changed});
  if(!changed) req.session.flash={type:'success',message:res.locals.lang==='lo'?'ຂໍ້ມູນບໍ່ປ່ຽນແປງ':'ไม่มีข้อมูลเปลี่ยนแปลง'};
  res.redirect(303,req.body.returnTo==='overview'?root+'/overview':root+'/history?audit='+req.params.id);
}));
router.use(async(err,req,res,next)=>{
  if(res.headersSent) return next(err);
  const id=installed() ? await incident(err,req.session.user.id,req.path) : 'FIN-'+randomUUID();
  console.error(err.incident||id,req.session.user.id,req.method,req.path,err.code||err.name);
  if(err.code==='REVISION_CONFLICT'){
    const c=err.current;
    const message=(res.locals.lang==='lo'?'ຂໍ້ມູນປ່ຽນແລ້ວ ກະລຸນາກວດສະບັບລ່າສຸດ':'ข้อมูลเปลี่ยนแล้ว กรุณาเทียบกับฉบับล่าสุดก่อนแก้ไขใหม่')+
      ' · #'+c.id+' · '+c.previous+' → '+c.revision+' · '+c.action+' · '+c.actor+' · '+c.time+
      ' · '+c.title+' · '+(res.locals.lang==='lo'?'ຖ້ຽວລົດ':'รอบรถ')+' '+(c.trip||'—')+' · '+id;
    return res.status(409).type('text').send(message);
  }
  const invalid=err instanceof RangeError || err instanceof multer.MulterError;
  const isAdmin=['admin','owner'].includes(normalizeRole(req.session?.user?.role));
  const detail=isAdmin && err?.code ? ` (${err.code})` : '';
  const message=res.locals.lang==='lo'?'ກະລຸນາກວດຂໍ້ມູນ':invalid?err.message:'ตรวจสอบรายการก่อนลองอีกครั้ง';
  res.status(invalid?422:500).type('text').send(message+detail+' · Incident ID '+id);
});
export default router;
