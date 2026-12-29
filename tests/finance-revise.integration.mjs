import assert from 'node:assert/strict';
import express from 'express';
import session from 'express-session';
import csrf from 'csurf';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import pool from '../src/config/db.js';
import router from '../src/routes/financeV2.js';
import {report} from '../src/services/financeV2.js';
import {businessDate,createBatchEntries} from '../src/services/accountingService.js';

assert.match(process.env.DB_NAME,/^sng_v2_check_\d+_\d+$/);
assert.equal(process.env.DB_HOST,'localhost');
assert.equal((await pool.query('SELECT DATABASE() db'))[0][0].db,process.env.DB_NAME);
const app=express();
app.set('view engine','ejs');
app.set('trust proxy',1);
app.use(express.urlencoded({extended:true}));
app.use(session({secret:randomUUID(),resave:false,saveUninitialized:false,name:'sng.sid',
  cookie:{secure:true,httpOnly:true,sameSite:'lax'}}));
app.get('/fixture',(req,res)=>{req.session.user={role:'admin',id:1};res.sendStatus(200);});
app.use(csrf());
app.use((req,res,next)=>{Object.assign(res.locals,{csrfToken:req.csrfToken(),lang:'th'});next();});
app.use('/accounting/v2',router);
app.use((err,req,res,next)=>err.code==='EBADCSRFTOKEN'?res.sendStatus(403):next(err));
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
const root='/accounting/v2';
let cookie='';
const send=(path,opts={})=>fetch(base+path,{...opts,redirect:'manual',
  headers:{'X-Forwarded-Proto':'https','X-Forwarded-Host':'sngexprees.com',cookie,...opts.headers}});
async function login(){
  const value=(await send('/fixture')).headers.get('set-cookie');
  for(const key of ['Secure','HttpOnly','SameSite=Lax']) assert.ok(value.includes(key));
  assert.doesNotMatch(value,/Domain=/i);
  cookie=value.split(';')[0];
}
try{
  await login();
  const [item]=await createBatchEntries([{entry_date:businessDate(),entry_type:'EXPENSE',category:'ADMIN',
    title:'before',amount:'1.25',wallet_id:1,currency:'THB'}],1,randomUUID(),null,true);
  const id=item.ledger_id;
  const path=root+'/revise/'+id;
  const before=await report();
  const get=async page=>{
    const res=await send(root+'/'+page);
    assert.equal(res.status,200);
    const html=await res.text();
    const ids=[...html.matchAll(/name="requestId" value="([^"]+)"/g)].map(m=>m[1]);
    assert.ok(ids.length>=2);
    assert.equal(new Set(ids).size,ids.length);
    for(const uuid of ids)assert.match(uuid,/^[a-f0-9-]{36}$/);
    return html;
  };
  await get('entry');
  async function tab(){
    const html=await get('history');
    const form=html.split('action="'+path+'"')[1].split('</form>')[0];
    const fields=Object.fromEntries([...form.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
    assert.ok(fields._csrf && fields.revision && fields.requestId);
    for(const k of ['title','trip_id','reason','action']) assert.ok(form.includes('name="'+k+'"'));
    return {...fields,action:'edit',title:'first edit',reason:'test reason',trip_id:''};
  }
  const post=data=>send(path,{method:'POST',body:new URLSearchParams(data)});
  const a=await tab(),b=await tab();
  assert.notEqual(a.requestId,b.requestId);
  assert.equal((await post({...a,requestId:'function randomUUID(options) {}'})).status,422);
  assert.equal((await post({...a,_csrf:'bad'})).status,403);
  const results=await Promise.all([post(a),post(a)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[303,422]);
  const conflict=await post({...b,title:'second edit'});
  assert.equal(conflict.status,409);
  assert.match(await conflict.text(),/first edit/);
  const audit=async()=> (await pool.query("SELECT * FROM accounting_history WHERE ledger_id=? AND action='EDIT'",[id]))[0];
  const changes=await audit();
  assert.equal(changes.length,1);
  assert.equal(JSON.parse(changes[0].before_data).title,'before');
  assert.equal(JSON.parse(changes[0].after_data).title,'first edit');
  const c=await tab();
  c.title='retained draft';
  const original=pool.getConnection.bind(pool);
  pool.getConnection=async()=>{
    const conn=await original();
    const query=conn.query.bind(conn);
    conn.query=(sql,...args)=>{
      if(sql.includes('INSERT INTO accounting_history')) throw new Error('simulated audit failure');
      return query(sql,...args);
    };
    return conn;
  };
  try{assert.equal((await post(c)).status,500);}finally{pool.getConnection=original;}
  const [[mirror]]=await pool.query('SELECT l.title,e.type FROM ledger_entries l JOIN expenses e ON e.id=l.expense_id WHERE l.id=?',[id]);
  assert.deepEqual(mirror,{title:'first edit',type:'first edit'});
  assert.equal((await audit()).length,1);
  assert.equal((await pool.query('SELECT request_id FROM accounting_requests WHERE request_id IN (?)',[[b.requestId,c.requestId]]))[0].length,0);
  cookie='';
  let submit,destination;
  const span={},link={},button={value:'edit'};
  const notice={querySelector:key=>key==='span'?span:link};
  const form={dataset:{revise:id,actor:'1'},getAttribute:()=>path,querySelectorAll:()=>[button],
    querySelector:()=>notice,addEventListener:(name,handler)=>{submit=handler;}};
  vm.runInNewContext(readFileSync('public/finance-revise.js','utf8'),{
    document:{documentElement:{lang:'th'},querySelectorAll:()=>[form]},location:{assign:v=>{destination=v;}},
    URLSearchParams,FormData:class{constructor(){return new URLSearchParams(c);}},fetch:send});
  const click=()=>submit({preventDefault(){},submitter:button});
  await click();
  assert.equal(link.href,'/login');
  assert.equal(button.disabled,false);
  await login();
  assert.equal((await post(c)).status,403);
  await Promise.all([click(),click()]);
  assert.equal(destination,root+'/history?audit='+id);
  const after=await report();
  assert.equal(after.rows.find(r=>r.source==='L' && Number(r.id)===id).title,c.title);
  assert.deepEqual(after.sums,before.sums);
  assert.equal(after.rows.length,before.rows.length);
  assert.equal((await audit()).length,2);
  console.log('PASS rendered forms, session rotation, CSRF, concurrent duplicate, stale tab, audit rollback, totals');
}finally{server.close();await pool.end();}
