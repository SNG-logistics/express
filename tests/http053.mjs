import db from '../src/config/db.js'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import bcrypt from 'bcryptjs'
assert.equal(process.env.DB_NAME,'sng_053_qa')
const password=randomUUID()
const [r]=await db.query("INSERT INTO users(username,name,password_hash,role,status) VALUES(?,?,?,'admin','active')",['qa'+password.slice(0,8),'QA',await bcrypt.hash(password,10)])
const server=spawn(process.execPath,['src/app.js'],{env:{...process.env,PORT:'39531',SNG_STAFF_HOST:'localhost:39531',SNG_LOCAL_ONLY:'1',NODE_ENV:'development'},stdio:'inherit'})
try{
let cookie=''
async function get(path,body){
 const resp=await fetch('http://localhost:39531'+path,{headers:{cookie},method:body?'POST':'GET',body,redirect:'manual'})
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
for(const path of ['overview','funds','?mode=in','?mode=out','?mode=fund','trips','due','?mode=history','profit','history','entries/3','file/1'])await get('/accounting/'+path)
const form=await get('/expenses/new')
for(const code of ['KENG','TUI','FREIGHT'])assert(form.includes('value="'+code+'"'))
await get('/expenses')
const h=await get('/accounting/?mode=in')
const data=new FormData()
const name='HTTP-'+randomUUID()
const requestId=h.match(/name="requestId" value="([^"]+)"/)[1]
data.set('requestId',requestId)
for(const [k,v] of Object.entries({entry_date:'2026-10-06',category:'SERVICE',wallet_id:1,title:name,amount:'25'})) data.set('items[0]['+k+']',v)
data.set('_csrf',token(h))
const post='/accounting/entries'
await get(post,data)
await get(post,data)
const [rows]=await db.query('SELECT id FROM ledger_entries WHERE title=?',[name])
assert.equal(rows.length,1)
const id=rows[0].id
const url='/accounting/entries/'+id
const edit=await get(url)
const hidden=(h,k)=>h.match(new RegExp('name="'+k+'" value="([^"]+)"'))[1]
const spend=new FormData()
const expenseTitle='source-'+randomUUID()
for(const [k,v] of Object.entries({requestId:hidden(form,'requestId'),funding_source:'TUI',wallet_id:1,category:'ADMIN',currency:'THB',type:expenseTitle,amount:'1',paid_by:'QA',expense_date:'2026-10-08'}))spend.set(k,v)
await get('/expenses/create?_csrf='+token(form),spend)
const [[linked]]=await db.query('SELECT l.id,e.funding_source,e.paid_by FROM expenses e JOIN ledger_entries l ON l.expense_id=e.id WHERE e.type=?',[expenseTitle])
assert.equal(linked.funding_source,'TUI')
assert.equal(linked.paid_by,'QA')
const spendUrl='/accounting/entries/'+linked.id
const spendEdit=await get(spendUrl)
await get(spendUrl+'/cancel',new URLSearchParams({_csrf:token(spendEdit),reason:'QA',version:hidden(spendEdit,'version'),requestId:hidden(spendEdit,'requestId')}))
assert.equal((await db.query('SELECT id FROM expenses WHERE type=?',[expenseTitle]))[0].length,0)
const change=new FormData()
for(const [k,v] of Object.entries({entry_date:'2026-10-07',category:'SERVICE',wallet_id:1,title:name,amount:'50',reason:'QA',version:hidden(edit,'version'),requestId:hidden(edit,'requestId')}))change.set(k,v)
change.set('_csrf',token(edit))
await get(url+'/edit',change)
assert.equal((await db.query('SELECT amount FROM ledger_entries WHERE id=?',[id]))[0][0].amount,'50.00')
const cancel=await get(url)
await get(url+'/cancel',new URLSearchParams({_csrf:token(cancel),reason:'QA',version:hidden(cancel,'version'),requestId:hidden(cancel,'requestId')}))
assert.equal((await db.query('SELECT id FROM ledger_entries WHERE id=?',[id]))[0].length,0)
}finally{server.kill();await db.query('DELETE FROM users WHERE id=? AND name=?',[r.insertId,'QA']);await db.end()}


