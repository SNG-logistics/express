import db from '../src/config/db.js'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import bcrypt from 'bcryptjs'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const password=randomUUID()
const [r]=await db.query("INSERT INTO users(username,name,password_hash,role,status) VALUES(?,?,?,'admin','active')",['qa'+password.slice(0,8),'QA',await bcrypt.hash(password,10)])
const server=spawn(process.execPath,['src/app.js'],{env:{...process.env,PORT:'39558',SNG_STAFF_HOST:'localhost:39558',SNG_LOCAL_ONLY:'1',NODE_ENV:'development'},stdio:'inherit'})
try{
let cookie=''
async function get(path,body){
 const resp=await fetch('http://localhost:39558'+path,{headers:{cookie},method:body?'POST':'GET',body,redirect:'manual'})
 cookie=resp.headers.getSetCookie()[0]?.split(';')[0]||cookie
 const html=await resp.text()
 console.log(path.split('?')[0],resp.status,resp.headers.get('location'))
 if(body)assert.equal(resp.status,302)
 else assert.equal(resp.status,200)
 return html
}
let login
for(let i=0;i<40;i++){try{login=await get('/login');break}catch(e){if(e.code==="ERR_ASSERTION"||i===39)throw e;await new Promise(r=>setTimeout(r,300))}}
const token=h=>h.match(/name="_csrf" value="([^"]+)"/)[1]
await get('/login',new URLSearchParams({_csrf:token(login),username:'qa'+password.slice(0,8),password}))

const filter='category=CAPITAL&paid_by='+encodeURIComponent('พี่ตุ้ย')+'&trip_id=&start_date=&end_date='
const list='/expenses?'+filter
assert(!(await get(list)).includes('/expenses/new?backdate=1'))
await db.query("UPDATE users SET role='owner' WHERE id=? AND name='QA'",[r.insertId])
cookie=''
const l=await get('/login')
await get('/login',new URLSearchParams({_csrf:token(l),username:'qa'+password.slice(0,8),password}))
assert((await get(list)).includes('/expenses/new?backdate=1'))
const f=await get('/expenses/new?backdate=1&'+filter)
assert(f.includes('name="paid_by" value="พี่ตุ้ย"'))
assert(f.includes("category: 'CAPITAL'"))
const hidden=(h,k)=>h.match(new RegExp('name="'+k+'" value="([^"]+)"'))[1]
const title='QA058-'+randomUUID()
const spend=new FormData()
for(const [k,v] of Object.entries({requestId:hidden(f,'requestId'),backdate:'1',funding_source:'KENG',wallet_id:1,category:'CAPITAL',currency:'THB',type:title,amount:'1',paid_by:'พี่ตุ้ย',expense_date:'2026-10-08'}))spend.set(k,v)
for(let i=0;i<2;i++)await get('/expenses/create?_csrf='+token(f),spend)
const [rows]=await db.query('SELECT l.id,e.funding_source,e.paid_by FROM expenses e JOIN ledger_entries l ON l.expense_id=e.id WHERE e.type=?',[title])
assert.equal(rows.length,1)
const page=await get(list)
assert(page.includes(title)&&page.includes('รอแนบสลิป')&&page.includes('/accounting/entries/'+rows[0].id))
assert(!(await get('/expenses?category=ADMIN')).includes(title))
const path='/accounting/entries/'+rows[0].id
const form=await get(path)
await get(path+'/cancel',new URLSearchParams({_csrf:token(form),reason:'QA',version:hidden(form,'version'),requestId:hidden(form,'requestId')}))
assert(!(await get(list)).includes(title))
console.log('PASS 058 Owner CAPITAL backdate, payer, pending proof, duplicate, cancellation')
}finally{server.kill();await db.query('DELETE FROM users WHERE id=? AND name=?',[r.insertId,'QA']);await db.end()}


