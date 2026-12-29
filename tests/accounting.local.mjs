import { capitalCases } from './capitalCases.mjs';
// Run with node tests/accounting.local.mjs after migration 047 on localhost.
// Temporary tables shadow application tables for this connection only.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { clearExpenseRecords } from '../src/controllers/settingsController.js';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import pool from '../src/config/db.js';
import router from '../src/routes/accounting.js';
import { dayReport, saveDay, rateCalendar } from '../src/services/accountingDays.js';
import * as service from '../src/services/accountingService.js';
import * as legacy from '../src/controllers/expensesController.js';

assert.ok(['localhost','127.0.0.1'].includes(process.env.DB_HOST));
const conn = await pool.getConnection();
let server;
try {
  const migration = readFileSync(new URL('../database/migrate_048_accounting_requests.sql', import.meta.url), 'utf8');
  const temporary = migration.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMPORARY TABLE');
  assert.ok(temporary.includes('CREATE TEMPORARY TABLE accounting_requests'));
  await conn.query(temporary);
  const historyDDL = readFileSync(new URL('../database/migrate_049_accounting_history.sql', import.meta.url), 'utf8')
    .replace('CREATE TABLE IF NOT EXISTS','CREATE TEMPORARY TABLE');
  assert.ok(historyDDL.includes('CREATE TEMPORARY TABLE accounting_history'));
  await conn.query(historyDDL);
  const dayDDL = readFileSync(new URL('../database/migrate_050_accounting_days.sql', import.meta.url), 'utf8')
    .replace('CREATE TABLE IF NOT EXISTS','CREATE TEMPORARY TABLE');
  assert.ok(dayDDL.includes('CREATE TEMPORARY TABLE accounting_days'));
  await conn.query(dayDDL);
  const capitalDDL = readFileSync(new URL('../database/migrate_051_capital.sql', import.meta.url), 'utf8');
  for (const ddl of capitalDDL.split(';').filter(x=>x.trim())) {
    const sql = ddl.replace('CREATE TABLE IF NOT EXISTS','CREATE TEMPORARY TABLE');
    assert.ok(sql.includes('CREATE TEMPORARY TABLE capital_'));
    await conn.query(sql);
  }
  for (const table of ['expenses','account_wallets','ledger_entries']) {
    const [[schema]] = await conn.query('SHOW CREATE TABLE ' + table);
    const ddl = schema['Create Table'].replace('CREATE TABLE ', 'CREATE TEMPORARY TABLE ')
      .replace(/,\s*CONSTRAINT [^\n]+?(?=,?\n)/g, '');
    assert.ok(ddl.startsWith('CREATE TEMPORARY TABLE '));
    await conn.query(ddl);
  }
  for (const [name, fields] of Object.entries({
    trips:'id INT, trip_no TEXT, trip_date DATE, direction TEXT, status TEXT, driver_name TEXT, vehicle TEXT, created_at DATE',
    orders:'id INT, job_no TEXT, price_amount DECIMAL(12,2), price_currency TEXT, status TEXT, created_at DATETIME',
    trip_orders:'trip_id INT, order_id INT', users:'id INT, name TEXT',
    exchange_rates:'id INT AUTO_INCREMENT PRIMARY KEY,pair TEXT, rate DECIMAL(12,4), created_at TIMESTAMP'
  })) await conn.query('CREATE TEMPORARY TABLE ' + name + ' (' + fields + ')');
  await conn.query("INSERT INTO account_wallets (id,code,name,currency) VALUES (1,'THB_CASH','Thai','THB'),(2,'USD_CASH','US','USD'),(3,'LAK_CASH','Lao','LAK')");
  await conn.query("INSERT INTO trips (id,trip_no,trip_date) VALUES (1,'TR001','2026-01-01')");
  await conn.query("INSERT INTO orders VALUES (1,'JOB001',100,'THB','DELIVERED','2026-01-01 11:00:00')");
  await conn.query('INSERT INTO trip_orders VALUES (1,1)');
  pool.query = conn.query.bind(conn);
  pool.getConnection = async () => ({
    query: pool.query, beginTransaction: conn.beginTransaction.bind(conn),
    commit: conn.commit.bind(conn), rollback: conn.rollback.bind(conn), release() {}
  });
  const app = express();
  app.set('view engine','ejs');
  app.use('/css',express.static('public/css'));
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next) => {
    req.session = {user:{id:1, role:req.get('role') || 'finance'}};
    res.locals.csrfToken='test';
    res.locals.can={};
    next();
  });
  app.get('/expenses',legacy.index);
  app.get('/expenses/print',legacy.printReport);
  app.get('/expenses/pl',legacy.plReport);
  app.post('/expenses/create',legacy.create);
  app.post('/expenses/:id/delete',legacy.destroy);
  app.use('/accounting',router);
  server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const request=(path,body,role='finance')=>fetch('http://127.0.0.1:'+server.address().port+path,{
    redirect:'manual',headers:{role},method:body?'POST':'GET',body:body instanceof FormData?body:body && new URLSearchParams(body)
  });
  const item={wallet_id:1,entry_type:'INCOME',category:'FREIGHT',title:'test',amount:'100',trip_id:1,order_id:1,entry_date:'2026-01-01'};
  const batch={requestId:randomUUID()};
  for(const [index,row] of [item,{...item,entry_type:'EXPENSE',amount:30,category:'TRIP'}].entries()){
    for(const [k,v] of Object.entries(row)) batch['items['+index+']['+k+']']=v;
  }
  assert.equal((await request('/accounting/entries',batch,'accounting')).status,403);
  assert.equal((await request('/accounting/entries',batch)).status,302);
  await request('/accounting/entries',batch);
  assert.equal((await service.getLedgerWithRunningBalance({entry_type:'EXPENSE'})).entries[0].running_balance,70);
  await assert.rejects(service.createBatchEntries([item,{...item,amount:'-1'}],1,randomUUID()),RangeError);
  await assert.rejects(service.createBatchEntries([{...item,wallet_id:999}],1,randomUUID()),RangeError);
  const transfer={requestId:randomUUID(),fromWalletId:1,toWalletId:2,outAmount:36,inAmount:1,entryDate:'2026-01-02'};
  await request('/accounting/transfer',transfer);
  await assert.rejects(service.createWalletTransfer({...transfer,userId:1}),/บันทึกแบบฟอร์มนี้แล้ว/);
  const attempt = overrides => service.createWalletTransfer({...transfer,userId:1,requestId:randomUUID(),...overrides});
  await assert.rejects(attempt({}),/ยอดเงินต้นทาง/);
  await assert.rejects(attempt({entryDate:'2025-12-31',outAmount:1}),/ยอดเงินต้นทาง/);
  await assert.rejects(attempt({entryDate:'2026-01-01'}),/ยอดเงินต้นทาง/);
  await assert.rejects(attempt({entryDate:'2099-01-01'}),/ล่วงหน้า/);
  const ledger=await service.getLedgerWithRunningBalance();
  assert.equal(ledger.entries.length,4);
  assert.equal(ledger.entries[0].transfer_group_id,ledger.entries[1].transfer_group_id);
  assert.deepEqual(ledger.wallets.map(w=>w.current_balance),[34,0,1]);
  assert.equal((await service.getTripProfitReport()).summary.netProfitThb,70);
  assert.match(await (await request('/accounting')).text(),/batch-items/);
  const overview = await request('/accounting/overview');
  const funds = await request('/accounting/trip-funds');
  assert.equal(funds.status,200);
  const initialFunds = await funds.text();
  assert.match(initialFunds,/01\/10\/2026 · 0.00 บาท/);
  assert.match(initialFunds,/34,306/);
  assert.doesNotMatch(initialFunds,/E101|217,000/);
  assert.match(await (await request('/accounting/trip-funds?period=all')).text(),/217,000/);
  const oldFunds = await (await request('/accounting/trip-funds?period=old',null,'accounting')).text();
  assert.match(oldFunds,/E101/);
  assert.doesNotMatch(oldFunds,/E209/);
  const newFunds = await (await request('/accounting/trip-funds?period=new')).text();
  assert.match(newFunds,/E209/);
  assert.doesNotMatch(newFunds,/E101/);
  assert.equal((await request('/accounting/trip-funds',null,'dispatcher')).status,403);
  assert.equal(overview.status,200);
  assert.match(await overview.text(),/accounting#entry/);
  const readOnly = await request('/accounting/overview',null,'accounting');
  assert.equal(readOnly.status,200);
  assert.doesNotMatch(await readOnly.text(),/accounting#entry|expenses\/new/);
  assert.match(await (await request('/accounting?report=profit')).text(),/TR001/);
  const view=await (await request('/accounting',null,'accounting')).text();
  assert.match(view,/JOB001/);
  assert.doesNotMatch(view,/batch-items/);
  const expenseForm={requestId:randomUUID(),category:'ADMIN',type:'cost',currency:'LAK',amount:200,expense_date:'2026-01-01'};
  await request('/expenses/create',expenseForm);
  await request('/expenses/create',expenseForm);
  const [[expense]]=await conn.query("SELECT id FROM expenses WHERE currency='LAK'");
  assert.equal((await service.listWalletsWithBalances())[1].current_balance,-200);
  const confirmation = await request('/expenses/'+expense.id+'/delete',{},'admin');
  const route = confirmation.headers.get('location').split('?')[0];
  const legacyId = route.split('/').at(-1);
  const html = await (await request(route,null,'admin')).text();
  assert.match(html,/name="version"/);
  const fields = {requestId:html.match(/name="requestId" value="([^"]+)"/)[1],
    version:html.match(/name="version" value="([^"]+)"/)[1],reason:'duplicate expense'};
  assert.equal((await request(route+'/cancel',fields,'finance')).status,403);
  assert.equal((await request(route+'/cancel',fields,'admin')).headers.get('location'),'/accounting/history?entry='+legacyId);
  assert.match(await (await request('/accounting/history?entry='+legacyId,null,'accounting')).text(),/duplicate expense/);
  assert.equal((await service.listWalletsWithBalances())[1].current_balance,0);
  const post = row => service.createBatchEntries([{...item,...row}],1,randomUUID());
  await post({category:'CAPITAL',entry_type:'EXPENSE',amount:25});
  assert.equal((await service.getTripProfitReport()).summary.tripCostThb,30);
  await post({entry_date:'2099-01-01',amount:50});
  assert.equal((await service.listWalletsWithBalances())[0].current_balance,9);
  await assert.rejects(attempt({outAmount:10}),/ยอดเงินต้นทาง/);
  await attempt({outAmount:9});
  assert.equal((await service.listWalletsWithBalances())[0].current_balance,0);
  await conn.query("INSERT INTO ledger_entries(wallet_id,entry_date,entry_type,category,title,amount,currency) VALUES ?",[Array.from({length:1001},()=>[3,'2026-01-03','INCOME','SERVICE','audit',1,'LAK'])]);
  const filtered=await service.getLedgerWithRunningBalance({wallet_id:3,category:'SERVICE',start_date:'2026-01-03'});
  assert.equal(filtered.entries.length,1000);
  assert.equal(filtered.summary.income_lak,1001);
  assert.equal(filtered.summary.income_thb,0);
  // Simulate failure between deletion of the ledger rows and their source expenses.
  const failingConnection = {
    beginTransaction: conn.beginTransaction.bind(conn), rollback: conn.rollback.bind(conn),
    query(sql) {
      if (sql === 'DELETE FROM expenses') throw new Error('simulated failure');
      return conn.query(sql);
    }
  };
  await assert.rejects(clearExpenseRecords(failingConnection),/simulated failure/);
  assert.equal((await service.getLedgerWithRunningBalance()).summary.expense_thb,55);
  assert.equal((await service.getTripProfitReport()).summary.tripCostThb,30);
  await clearExpenseRecords(conn);
  assert.equal((await conn.query("SELECT * FROM expenses"))[0].length,0);
  assert.equal((await service.getLedgerWithRunningBalance({entry_type:'EXPENSE'})).entries.length,0);
  assert.equal((await service.getTripProfitReport()).summary.tripCostThb,0);
  assert.deepEqual((await service.listWalletsWithBalances()).map(w=>w.current_balance),[55,1001,2]);
  const editForm = async id => ({requestId:randomUUID(),version:(await service.entryDetails(id)).version,reason:'correction'});
  const [{ledger_id:id,expense_id:expenseId}]=await post({category:'TRIP',entry_type:'EXPENSE',amount:12});
  const stalePayer = await editForm(id);
  await conn.query("UPDATE expenses SET paid_by='Driver' WHERE id=?", [expenseId]);
  assert.equal((await service.entryDetails(id)).rows[0].counterparty,'Driver');
  await assert.rejects(service.changeEntry(id,'CANCEL',stalePayer,1),/ข้อมูลเปลี่ยน/);
  const edit = {...item,...await editForm(id),category:'TRIP',title:'Fuel',amount:14};
  await assert.rejects(service.changeEntry(id,'EDIT',{...edit,reason:' '},1),RangeError);
  await service.changeEntry(id,'EDIT',edit,1);
  await assert.rejects(service.changeEntry(id,'EDIT',{...edit,requestId:randomUUID()},1),/ข้อมูลเปลี่ยน/);
  assert.equal(Number((await conn.query('SELECT amount FROM expenses WHERE id=?',[expenseId]))[0][0].amount),14);
  assert.equal((await service.getTripProfitReport()).summary.tripCostThb,14);
  await service.changeEntry(id,'CANCEL',await editForm(id),1);
  const audit=(await service.history(id,1)).events;
  assert.deepEqual(audit.map(r=>r.action),['CANCEL','EDIT','CREATE']);
  assert.equal(Number(audit[1].before.amount),12);
  assert.equal(Number(audit[1].after.amount),14);
  assert.equal((await service.getTripProfitReport()).summary.tripCostThb,0);
  const pairId=ledger.entries[0].id;
  assert.match(await (await request('/accounting/entries/'+pairId,null,'manager')).text(),/name="outAmount"/);
  const pairForm=await editForm(pairId);
  await assert.rejects(service.changeEntry(pairId,'EDIT',{...pairForm,entry_date:'2026-01-02',outAmount:1000,inAmount:1},1),/เงินไม่พอ/);
  await service.changeEntry(pairId,'EDIT',{...pairForm,entry_date:'2026-01-02',outAmount:35,inAmount:2},1);
  assert.deepEqual((await service.listWalletsWithBalances()).map(w=>w.current_balance),[56,1001,3]);
  await service.changeEntry(pairId,'CANCEL',await editForm(pairId),1);
  assert.deepEqual((await service.listWalletsWithBalances()).map(w=>w.current_balance),[91,1001,1]);
  assert.deepEqual((await service.history(ledger.entries[1].id,1)).events.map(e=>e.action),['CANCEL','EDIT','CREATE']);
  const incomeId=ledger.entries.at(-1).id;
  await assert.rejects(service.changeEntry(incomeId,'CANCEL',await editForm(incomeId),1),/เงินไม่พอ/);
  assert.equal((await service.history(incomeId,1)).events.length,1);
  const first='2026-01-01', second='2026-01-02';
  const form = async day => ({day,version:(await dayReport(day)).version});
  await assert.rejects(saveDay(await form(first),1,true),/อัตราแลกเปลี่ยนจริง/);
  await conn.query("INSERT INTO exchange_rates(pair,rate,created_at) VALUES ('USD_THB',33,'2026-01-01 12:00:00'),('USD_THB',39,'2026-01-03 12:00:00')");
  assert.equal((await rateCalendar())(first).usd_thb,33);
  assert.equal((await rateCalendar())('2025-12-31').usd_thb_date,null);
  const quote={...await form(first),thb_lak:'600',usd_thb:'34'};
  assert.equal((await request('/accounting/days/rates',quote,'finance')).status,403);
  await request('/accounting/days/rates',quote,'admin');
  assert.equal((await rateCalendar())(second).usd_thb,34);
  await saveDay({...await form(second),thb_lak:'620',usd_thb:'35'},1,false);
  assert.equal((await rateCalendar())('2026-01-03').usd_thb,39);
  const openHtml=await (await request('/accounting/days?day='+first,null,'admin')).text();
  assert.match(openHtml,/counted\[w1\]/);
  assert.doesNotMatch(await (await request('/accounting/days?day='+first,null,'accounting')).text(),/counted\[w1\]/);
  const stale=await form(first);
  await post({wallet_id:2,amount:2,category:'SERVICE'});
  await post({wallet_id:3,amount:620,category:'TRIP',entry_type:'EXPENSE',entry_date:second});
  const profit=await service.getTripProfitReport();
  assert.equal(profit.summary.extraIncomeThb,68);
  assert.equal(profit.summary.tripCostThb,1);
  await assert.rejects(saveDay(stale,1,true),/ข้อมูลเปลี่ยน/);
  for (const url of ['/expenses','/expenses/print','/expenses/pl?start_date=2026-01-01&end_date=2026-01-03','/expenses/pl?start_date=2026-01-01&end_date=2026-01-03&print=1']) {
    const response=await request(url);
    assert.equal(response.status,200,url);
    assert.match(await response.text(),/580/);
  }
  const actual={w1:'99.90',w2:'2',w3:'0'};
  const close={...await form(first),counted:actual};
  await assert.rejects(saveDay(close,1,true),/เหตุผล/);
  const closeBody={day:first,version:close.version,note:'cash discrepancy','counted[w1]':'99.90','counted[w2]':'2','counted[w3]':'0'};
  assert.equal((await request('/accounting/days/close',closeBody,'manager')).status,302);
  const frozen=await dayReport(first);
  assert.equal(frozen.wallets[0].difference,'-0.10');
  assert.equal(Number((await dayReport(second)).wallets[0].opening),100);
  assert.match(await (await request('/accounting/days?day='+first,null,'accounting')).text(),/cash discrepancy/);
  await assert.rejects(post({amount:1}),/ปิดบัญชี/);
  await assert.rejects(attempt({entryDate:first,outAmount:1}),/ปิดบัญชี/);
  await assert.rejects(service.changeEntry(incomeId,'CANCEL',await editForm(incomeId),1),/ปิดบัญชี/);
  await assert.rejects(saveDay(quote,1,false),/ปิดบัญชี/);
  await assert.rejects(clearExpenseRecords(conn),/ปิดยอด/);
  await assert.rejects(saveDay(await form('2026-01-03'),1,true),/กรุณาปิดยอดวันที่/);
  const [later]=await post({amount:1,entry_date:second});
  await assert.rejects(service.changeEntry(later.ledger_id,'EDIT',{...item,...await editForm(later.ledger_id)},1),/ปิดบัญชี/);
  assert.deepEqual((await dayReport(first)).wallets,frozen.wallets);
  await capitalCases(conn,request);
  if (process.env.TEST_CAPITAL_CHROME === '1') {
    const {execFile}=await import('node:child_process');
    const {promisify}=await import('node:util');
    const {resolve}=await import('node:path');
    const {stdout}=await promisify(execFile)('C:/Program Files/Google/Chrome/Application/chrome.exe',[
      '--headless','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check',
      '--user-data-dir='+resolve('tmp/capital-browser-test'),'--dump-dom',
      'http://127.0.0.1:'+server.address().port+'/accounting/capital'
    ],{windowsHide:true,timeout:30000});
    assert.match(stdout,/ยื่นขอใช้เงิน/);
    assert.match(stdout,/name="requestId"/);
    assert.match(stdout,/multipart\/form-data/);
    console.log('Chrome capital page passed');
  }
  console.log('Accounting integration passed');
} finally {
  server?.close();
  conn.destroy();
  await pool.end();
}
