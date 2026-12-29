import assert from 'node:assert/strict';
import test from 'node:test';
import {portalHosts,createSessions} from '../../src/middleware/portalHosts.js';
import session from 'express-session';
import {EventEmitter} from 'node:events';

const prod = portalHosts({NODE_ENV:'production'});
const staff='sngexprees.com', mem='mem.'+staff;
function route(host,path,method='GET',origin) {
  const req={headers:{host,origin},path:path.split('?')[0],originalUrl:path,url:path,method};
  const res={locals:{},set(){},sendStatus:s=>s,redirect:(s,url)=>[s,url]};
  let result;
  const out=prod.route(req,res,()=>{result=req.url});
  return out ?? result;
}
test('canonical hosts, clean aliases, old GET bookmarks and query encoding',()=>{
  assert.deepEqual(route(staff,'/member/register?invite=a%2Bb'),[302,'https://'+mem+'/member/register?invite=a%2Bb']);
  assert.deepEqual(route('member.'+staff,'/track/A?lang=lo'),[302,'https://'+mem+'/track/A?lang=lo']);
  for(const p of ['login','register','account','verify/resend','orders/A/sticker','quote-requests/1/quotation','quote-requests/1/accept','horoscope']){
    assert.equal(route(mem,'/'+p),'/member/'+p);
  }
  assert.equal(route(mem,'/login','POST','https://'+mem),'/member/login');
  assert.equal(route(staff,'/orders/new'),'/orders/new');
});
test('untrusted hosts, sensitive paths, cross-site writes, APIs and staff sockets',()=>{
  for (const p of ['/admin','/accounting/v2/history','/settings','/staff','/trips','/api/customers','/api/public/private','/webhooks/test','/uploads/expenses/a.jpg','/finance-v2.js','/diagnosis.txt']) {
    for (const method of ['GET','POST']) assert.equal(route(mem,p,method),404,p);
  }
  assert.equal(route(mem,'/member/../admin'),400);
  assert.equal(route(mem+'.invalid','/'),421);
  assert.equal(route('member.'+staff,'/login','POST'),403);
  assert.equal(route(staff,'/orders','POST','https://'+mem),403);
  assert.equal(route(mem,'/api/public/shipping-quote','GET','https://'+staff),403);
  for (const host of [mem,staff]) assert.equal(prod.staffSocket({headers:{host,origin:'https://'+staff}}),host===staff);
  assert.equal(prod.staffSocket({headers:{host:staff,origin:'https://'+mem}}),false);
});
test('sessions use distinct host-only secure cookies and signing secrets',async()=>{
  const middleware=createSessions(new session.MemoryStore(),'test-session-secret',true);
  async function load(customerPortal,cookie=''){
    const req={customerPortal,originalUrl:'/',headers:{cookie},connection:{encrypted:true}};
    const res=Object.assign(new EventEmitter(),{getHeader(){},setHeader(k,v){this.header=v},writeHead(){},end(){}});
    await new Promise((resolve,reject)=>middleware(req,res,err=>err?reject(err):resolve()));
    const seen=req.session.user;
    req.session.user={role:'staff'};
    await new Promise(resolve=>req.session.save(resolve));
    res.writeHead(200);
    return {seen,cookie:String(res.header)};
  }
  const a=await load(false);
  assert.match(a.cookie,/^__Host-sng.staff=/);
  assert.match(a.cookie,/HttpOnly; Secure; SameSite=Lax/);
  assert.doesNotMatch(a.cookie,/Domain=/i);
  const b=await load(true,a.cookie.split(';')[0].replace('sng.staff','sng.customer'));
  assert.equal(b.seen,undefined);
  assert.match(b.cookie,/^__Host-sng.customer=/);
});
