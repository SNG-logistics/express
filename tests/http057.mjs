import db from '../src/config/db.js'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import bcrypt from 'bcryptjs'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const password=randomUUID()
const [r]=await db.query("INSERT INTO users(username,name,password_hash,role,status) VALUES(?,?,?,'admin','active')",['qa'+password.slice(0,8),'QA',await bcrypt.hash(password,10)])
const server=spawn(process.execPath,['src/app.js'],{env:{...process.env,PORT:'39556',SNG_STAFF_HOST:'localhost:39556',SNG_LOCAL_ONLY:'1',NODE_ENV:'development'},stdio:'inherit'})
try{
let cookie=''
async function get(path,body){
 const resp=await fetch('http://localhost:39556'+path,{headers:{cookie},method:body?'POST':'GET',body,redirect:'manual'})
 cookie=resp.headers.getSetCookie()[0]?.split(';')[0]||cookie
 const html=await resp.text()
 console.log(path.split('?')[0],resp.status,resp.headers.get('location'))
 if(body)assert.equal(resp.status,path==='/login'?302:403)
 else assert.equal(resp.status,200)
 return html
}
let login
for(let i=0;i<40;i++){try{login=await get('/login');break}catch(e){if(e.code==="ERR_ASSERTION"||i===39)throw e;await new Promise(r=>setTimeout(r,300))}}
const token=h=>h.match(/name="_csrf" value="([^"]+)"/)[1]
await get('/login',new URLSearchParams({_csrf:token(login),username:'qa'+password.slice(0,8),password}))

const page=await get('/accounting/days')
assert(!page.includes('/accounting/owner'))
assert.equal((await fetch('http://localhost:39556/accounting/owner',{headers:{cookie},redirect:'manual'})).status,403)
assert(!page.includes('name="first"'))
for(const path of ['/accounting/days/close','/accounting/days/reopen']){
 await get(path,new URLSearchParams({_csrf:token(page)}))
}
await db.query("UPDATE users SET role='owner' WHERE id=? AND name='QA'",[r.insertId])
cookie=''
const l=await get('/login')
await get('/login',new URLSearchParams({_csrf:token(l),username:'qa'+password.slice(0,8),password}))
const owner=await get('/accounting/days')
assert(owner.includes('/accounting/owner'))
assert((await get('/accounting/owner')).includes('ศูนย์ควบคุม Owner'))
for(const path of ['/expenses/pl','/expenses/print?category=CAPITAL','/expenses/export?category=CAPITAL','/accounting/overview','/accounting/funds'])await get(path)
assert(owner.includes('name="first"')||owner.includes('ไม่มีรอบที่ปิด'))
console.log('PASS accounting days owner panel')
}finally{server.kill();await db.query('DELETE FROM users WHERE id=? AND name=?',[r.insertId,'QA']);await db.end()}


