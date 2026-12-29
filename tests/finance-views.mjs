import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ejs from 'ejs';
const render = (name,data) => ejs.render(readFileSync(new URL('../views/'+name+'.ejs',import.meta.url),'utf8'),data,{filename:new URL('../views/'+name+'.ejs',import.meta.url).pathname.replace(/^\/([A-Z]:)/,'')});
const today='2026-12-22';
const wallets=[{id:1,name:'Cash',currency:'THB',current_balance:100},{id:2,name:'Bank',currency:'THB',current_balance:250},{id:3,name:'USD',currency:'USD',current_balance:80}];
const cycles=[{currency:'THB',state:'CLOSED',waiting:2,payable:1},{currency:'LAK',state:'SUBMITTED'}];
for(const canWrite of [true,false]){
  const page=render('finance-overview',{today,cycles,wallets,canWrite,csrfToken:'test',daily:{trips:[],groups:{},recent:[],requestId:'test',direct:true},flows:[{currency:'THB',received:123,spent:5}]});
  assert.match(page,/350\.00/);
  assert.match(page,/80\.00/);
  assert.match(page,/123\.00/);
  assert.equal(page.includes('#spend'),canWrite);
  assert.equal(page.includes('#entry'),canWrite);
  const form=render('expenses/new',{today,cycles,wallets:canWrite?wallets:null,selectedTrip:null,activeTrips:[],flash:null,csrfToken:'test',requestId:'test'});
  assert.equal(form.includes('id="expenseWallet"'),canWrite);
  assert.equal(form.includes('currency=THB#spend'),canWrite);
  assert.ok(!form.includes('currency=LAK#spend'));
  assert.ok(form.includes('data-gated="LAK"'));
  new Function(form.match(/<script>([\s\S]*?)<\/script>/)[1]);
}

for (const selectedTrip of [null,{id:1,trip_no:'TR001'}]) {
  const html=render('expenses/new',{today,cycles:[],wallets,selectedTrip,activeTrips:[],flash:null,csrfToken:'test',requestId:'test'});
  assert.ok(html.includes("category: '" + (selectedTrip?'TRIP':'') + "'"));
  assert.match(html,/name="category" value="TRIP" required/);
  assert.match(html,/min="0.01" inputmode="decimal" name="amount"/);
}
const margin = (revenue,profit) => render('expenses/margin',{revenue,profit,digits:2});
assert.equal(margin(0,-100),'—');
assert.equal(margin(100,25),'25.00%');
assert.equal(margin(100,-120),'-120.00%');
assert.equal(margin(120,-120),'-100.00%');
console.log('Finance view checks passed');