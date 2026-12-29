// Local-only regression. The input is a user-supplied visible ledger export, not a DB restore.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import ejs from 'ejs';
import fs from 'node:fs';
import {Readable} from 'node:stream';
import 'dotenv/config';

assert.equal(process.env.NODE_ENV,'development');
assert.equal(process.env.DB_HOST,'127.0.0.1');
assert.equal(process.env.DB_PORT,'3306');
assert.match(process.env.DB_NAME,/^sng_v2_check_\d+_\d+$/);
const records=JSON.parse(execFileSync('tar',['-xOf',process.argv[2],'ledger-visible-raw.json'],{encoding:'utf8'}));
const original=records.find(r=>r.id===258);
assert.equal(original?.amount,'+17,000.00 THB');
assert.equal(original.typeCategory.trim().split(/\s+/).at(-1),'เงินลงทุนเข้าบริษัท');
const {default:pool}=await import('../src/config/db.js');
const {default:router}=await import('../src/routes/financeV2.js');
const {report}=await import('../src/services/financeV2.js');
const {checkFiles,storeProofs,proofTransaction,reviewProof,proofList,references,digest}=await import('../src/services/financeProofs.js');
const {createBatchEntries,createWalletTransfer,revisePosting}=await import('../src/services/accountingService.js');
const db=await pool.getConnection();
try{
  const query=async(sql,args)=>(await db.query(sql,args))[0];
  const [local]=await query('SELECT DATABASE() db,@@datadir dir');
  assert.equal(local.db,process.env.DB_NAME);
  assert.match(local.dir,/xampp[\\/]mysql[\\/]data/i);
  const [wallet]=await query('SELECT id FROM account_wallets WHERE name=? AND currency=?',[original.wallet,'THB']);
  const [user]=await query('SELECT id FROM users WHERE name=?',[original.recordedBy]);
  assert.ok(wallet && user);
  const pair=await query(`SELECT wallet_id,entry_type,amount,DATE_FORMAT(entry_date,'%Y-%m-%d') day
    FROM ledger_entries WHERE transfer_group_id=(SELECT transfer_group_id FROM ledger_entries
    WHERE entry_type='TRANSFER_OUT' ORDER BY id DESC LIMIT 1) ORDER BY id`);
  assert.deepEqual(pair.map(r=>r.entry_type),['TRANSFER_OUT','TRANSFER_IN']);
  // Every table written by these services is shadowed for this single connection.
  for(const table of ['ledger_entries','accounting_history','expenses','accounting_requests','finance_proofs','finance_proof_parts','finance_proof_reviews']){
    await db.query('CREATE TEMPORARY TABLE ?? LIKE ??',['local_'+table,table]);
    await db.query('ALTER TABLE ?? RENAME TO ??',['local_'+table,table]);
    assert.match((await query('SHOW CREATE TABLE ??',[table]))[0]['Create Table'],/CREATE TEMPORARY TABLE/);
  }
  const connection={query:db.query.bind(db),beginTransaction:db.beginTransaction.bind(db),
    rollback:db.rollback.bind(db),commit:db.commit.bind(db),release(){}};
  pool.getConnection=async()=>connection;
  pool.query=connection.query;
  const values=r=>{
    assert.equal(r.wallet,original.wallet);
    assert.equal(r.tripOrder,'– / –');
    const [title,counterparty]=r.description.split(/\n\n/);
    const category=new Map([['เงินลงทุนเข้าบริษัท','CAPITAL_IN'],['รายรับอื่นๆ','OTHER_INCOME'],['ค่าใช้จ่ายทั่วไป','ADMIN']]).get(r.typeCategory.split(/\s+/).at(-1));
    assert.ok(category);
    return {title,counterparty,entry_date:r.date,wallet_id:wallet.id,category,currency:'THB',
      entry_type:r.amount.startsWith('+')?'INCOME':'EXPENSE',amount:r.amount.split(' ')[0].slice(1).replaceAll(',','')};
  };
  const item=values(original);
  await query('INSERT INTO ledger_entries SET ?', [{...item,id:original.id,created_by:user.id}]);
  const render=(page,query={})=>new Promise((resolve,reject)=>{
    const req={method:'GET',url:'/'+page,query,session:{user:{id:user.id,role:'admin'}}};
    const res={locals:{lang:'th'},set(){},render(view,data){
      ejs.renderFile('views/'+view+'.ejs',{...this.locals,...data,csrfToken:randomUUID()}).then(resolve,reject);
    }};
    router.handle(req,res,reject);
  });
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const tokens=async()=>[...(await render('entry')).matchAll(/name="requestId" value="([^"]+)"/g)].map(m=>m[1]);
  const ids=[...await tokens(),...await tokens()];
  assert.equal(new Set(ids).size,4);
  ids.forEach(id=>assert.match(id,uuid));
  const edit=async()=>{
    const form=(await render('history')).split('action="/accounting/v2/revise/258"')[1].split('</form>')[0];
    const fields=Object.fromEntries([...form.matchAll(/name="(requestId|revision|title)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
    assert.match(fields.requestId,uuid);
    return {...fields,action:'edit',trip_id:'',reason:'local regression'};
  };
  const revise=b=>revisePosting('258',b,user.id,true);
  const a=await edit(),b=await edit(),stale=await edit();
  assert.equal(a.revision,'0');
  assert.equal(a.title,item.title);
  assert.equal(await revise(a),false);
  assert.equal((await query('SELECT count(*) n FROM accounting_history'))[0].n,0);
  await assert.rejects(revise(a),/บันทึกแบบฟอร์มนี้แล้ว/);
  await assert.rejects(revise({...b,revision:''}),{code:'INVALID_REVISION'});
  assert.equal(await revise({...b,title:original.description}),true);
  await assert.rejects(revise(stale),{code:'REVISION_CONFLICT'});
  const current=await edit();
  assert.equal(current.revision,'1');
  assert.equal(await revise({...current,title:item.title}),true);
  assert.equal(await revise(await edit()),false);
  assert.equal((await query('SELECT COUNT(*) n FROM accounting_history'))[0].n,2);
  const sums=async()=>(await report()).sums;
  const first=await sums();
  assert.equal(first.THB.balance,1700000n);
  assert.equal(first.THB.investment,1700000n);
  assert.equal(first.THB.profit,0n);
  const income=values(records.find(r=>r.id===335)),expense=values(records.find(r=>r.id===180));
  assert.equal(income.amount,'11400.00');
  assert.equal(expense.amount,'17000.00');
  await createBatchEntries([income],user.id,ids[0],null,true);
  await assert.rejects(createBatchEntries([income],user.id,ids[0],null,true),/บันทึกแบบฟอร์มนี้แล้ว/);
  const [out]=await createBatchEntries([expense],user.id,ids[2],null,true);
  const after=await sums();
  assert.equal(after.THB.balance,1140000n);
  assert.equal(after.THB.profit,-560000n);
  const transfer={fromWalletId:pair[0].wallet_id,toWalletId:pair[1].wallet_id,outAmount:pair[0].amount,
    inAmount:pair[1].amount,entryDate:pair[0].day,userId:user.id,requestId:ids[1]};
  await createWalletTransfer(transfer);
  await assert.rejects(createWalletTransfer(transfer),/บันทึกแบบฟอร์มนี้แล้ว/);
  const moved=await sums();
  assert.equal(moved.THB.balance,after.THB.balance-100n);
  assert.equal(moved.LAK.balance,after.LAK.balance+65000n);
  assert.equal(moved.THB.profit,after.THB.profit);
  const [event]=await query('SELECT CAST(MAX(id) AS CHAR) revision FROM accounting_history WHERE ledger_id=?',[out.ledger_id]);
  const cancel={action:'cancel',revision:event.revision,reason:'local regression',requestId:ids[3]};
  await revisePosting(out.ledger_id,cancel,user.id,true);
  await assert.rejects(revisePosting(out.ledger_id,cancel,user.id,true),/บันทึกแบบฟอร์มนี้แล้ว/);
  const final=await sums();
  assert.equal(final.THB.balance,moved.THB.balance+1700000n);
  assert.equal(final.THB.profit,1140000n);
  assert.equal(final.THB.investment,1700000n);
  assert.equal((await query('SELECT amount FROM ledger_entries WHERE id=258'))[0].amount,'17000.00');
  console.log('PASS: UUID, #258, no-op, duplicate, stale revision, income, expense, investment, transfer, cancel');
  if(process.argv[3]){
    const files=checkFiles(['image/jpeg','image/png','application/pdf'].map((mimetype,i)=>({
      mimetype,buffer:fs.readFileSync(process.argv[3+i])
    })));
    const auditState=async()=>JSON.stringify(await Promise.all(['ledger_entries','expenses','accounting_history','account_wallets'].map(t=>query('SELECT * FROM ?? ORDER BY id',[t]))));
    const baseline=await auditState();
    const row=references.find(r=>r.id==='258');
    assert.equal(references.length,257);
    assert.equal(references.filter(r=>r.excelRow).length,50);
    assert.equal(row.amount,'17000.00');
    const without=()=>render('history',{scope:'legacy',missingProof:'1',ref:'258'});
    assert.match(await without(),/attach\/R\/258/);
    const attach=(id,set,target=row)=>proofTransaction(id,user.id,c=>storeProofs(c,target,set,user.id));
    const firstId=randomUUID();
    await attach(firstId,[files[0]]);
    await assert.rejects(attach(firstId,[files[0]]),/บันทึกแบบฟอร์มนี้แล้ว/);
    await assert.rejects(attach(randomUUID(),[files[1],files[0]]),/ไฟล์ซ้ำ/);
    assert.equal((await proofList()).length,1);
    await attach(randomUUID(),files.slice(1));
    await assert.rejects(attach(randomUUID(),[files[2]],{...row,source:'L'}),/ไฟล์ซ้ำ/);
    const docs=await proofList();
    assert.equal(docs.length,3);
    for(const f of docs){
      assert.equal(f.day,original.date);
      assert.ok(f.uploaded_name && f.uploaded);
      const parts=await query('SELECT content FROM finance_proof_parts WHERE proof_id=? ORDER BY part_no',[f.id]);
      assert.equal(digest(Buffer.concat(parts.map(p=>p.content))),files.find(x=>x.mime===f.mime).hash);
    }
    assert.doesNotMatch(await without(),/attach\/R\/258/);
    assert.match(await render('history',{missingProof:'1',ref:'258'}),/attach\/L\/258/);
    const approve=()=>proofTransaction(randomUUID(),user.id,c=>reviewProof(c,docs[0].id,{revision:'0',decision:'VERIFIED'},user.id));
    await approve();
    await assert.rejects(approve(),/ผู้ตรวจ/);
    assert.equal((await proofList())[0].reviews.length,1);
    assert.match(await render('proofs'),/ตรวจแล้ว/);
    const upload=async(role,values)=>{
      const body=new FormData();
      body.append('requestId',randomUUID());
      for(const value of values) body.append('proof',new Blob([value.buffer],{type:value.mime}),'sample');
      const payload=new Request('http://localhost:3000/accounting/v2/attach/R/258',{method:'POST',body});
      const bytes=Buffer.from(await payload.arrayBuffer());
      return new Promise((resolve,reject)=>{
        const req=Object.assign(Readable.from([bytes]),{method:'POST',url:'/attach/R/258',
          headers:{'content-type':payload.headers.get('content-type'),'content-length':String(bytes.length)},
          session:{user:{id:user.id,role}},get:()=> 'application/json'});
        const res={locals:{lang:'th'},set(){},status(n){this.code=n;return this;},type(){return this;},
          send(){resolve(this.code);},render(){resolve(this.code);},json(v){resolve(v);}};
        router.handle(req,res,reject);
      });
    };
    assert.equal(await upload('accounting',files),403);
    assert.equal(await upload('finance',files),422);
    assert.equal((await proofList()).length,3);
    // Isolate a second multipart upload run in a new set of connection-local tables.
    for(const table of ['finance_proof_parts','finance_proof_reviews','finance_proofs']){
      await db.query('ALTER TABLE ?? RENAME TO ??',[table,'first_'+table]);
      await db.query('CREATE TEMPORARY TABLE ?? LIKE ??',[table,'first_'+table]);
    }
    assert.deepEqual(await upload('finance',files),{saved:true,ref:'R258'});
    assert.equal((await proofList()).length,3);
    assert.equal(await auditState(),baseline);
    assert.deepEqual(await sums(),final);
    console.log('PASS: 3 formats, multi-file, file hashes, upload rollback, duplicate request, cross-entry duplicate, date, review revision, missing proof filter, unchanged rows/history and THB/LAK/USD');
  }
}finally{db.destroy();await pool.end();}
