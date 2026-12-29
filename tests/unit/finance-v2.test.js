import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize,money} from '../../src/services/financeV2.js';

function row(category,kind='INCOME',amount='10.05',extra={}){
  return {source:'L',day:'2026-01-01',category,kind,amount,currency:'THB',wallet_id:'1',...extra};
}
function run(rows,trips=[]){
  return summarize(rows,[{id:1,currency:'THB',opening_balance:'1.01'}],trips,'2026-01-02');
}
test('V2 separates cash, investments, COD, loans, transfers, profit and currencies',()=>{
  const rows=[row('FREIGHT'),row('CAPITAL_IN'),row('LOAN_IN'),row('COD'),row('ADMIN','EXPENSE'),
    row('TRANSFER','TRANSFER_IN','9.99',{transfer_group_id:'X'}),
    row('TRANSFER','TRANSFER_OUT','9.99',{transfer_group_id:'X'}),
    row('SERVICE','INCOME','0.02',{currency:'USD',wallet_id:'2'}),
    row('OTHER_INCOME','INCOME','100000.00',{currency:'LAK',wallet_id:'3'}),
    row('FREIGHT','INCOME','10.05',{source:'P'}),row('TRIP','EXPENSE','10.05',{source:'E'})];
  const s=run(rows);
  assert.deepEqual(s.THB,{received:4020n,paid:1005n,balance:3116n,investment:1005n,freight:1005n,cost:0n,profit:0n});
  assert.equal(s.USD.balance,2n);
  assert.equal(s.LAK.balance,10000000n);
  assert.equal(money(-12345678901234567890n),'-123,456,789,012,345,678.90');
  assert.ok(rows[0].alerts.includes('unlinked'));
  assert.deepEqual(rows[5].alerts,[]);
});
test('V2 flags duplicates and bad transfers without silently deleting entries',()=>{
  const rows=[row('TRIP','EXPENSE'),row('TRIP','EXPENSE'),row('TRANSFER','TRANSFER_OUT'),row('SERVICE','INCOME','1.00',{mismatch:1})];
  assert.equal(run(rows).THB.cost,2010n);
  assert.ok(rows.slice(0,2).every(r=>r.alerts.includes('duplicate')));
  assert.deepEqual(rows[2].alerts,['transfer']);
  assert.deepEqual(rows[3].alerts,['mismatch']);
});
test('V2 linked costs do not depend on order count or multiply by it',()=>{
  for(const orders_count of [0,4]){
    const trips=[{id:7,orders_count}];
    const rows=[row('TRIP','EXPENSE','10.00',{trip_id:'7'}),row('FREIGHT','INCOME','12.00',{trip_id:'7'})];
    assert.equal(run(rows,trips).THB.profit,200n);
    const g=trips[0].sums.THB;
    assert.equal(g.income-g.cost,200n);
    assert.equal(g.items.length,1);
  }
});
