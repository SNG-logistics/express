import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import pool from '../src/config/db.js';
import {cancelOrder} from '../src/services/parcelCancellation.js';
import {requireLogin,requireRole} from '../src/middleware/auth.js';
import trips from '../src/routes/trips.js';
import {validateScan} from '../src/services/tripLoading.js';

assert.ok(['localhost','127.0.0.1'].includes(process.env.DB_HOST));
const conn=await pool.getConnection();
let server;
try {
  const query=conn.query.bind(conn);
  const schema={
    orders:'id INT PRIMARY KEY, job_no TEXT, status VARCHAR(40), trip_id INT, updated_at DATETIME',
    trips:'id INT PRIMARY KEY, trip_no TEXT, status VARCHAR(40), notes TEXT, direction TEXT, settled_at DATETIME',
    trip_orders:'trip_id INT, order_id INT',
    order_status_logs:'id INT AUTO_INCREMENT PRIMARY KEY,order_id INT,from_status TEXT,to_status TEXT,note TEXT,action_by INT,action_at DATETIME',
    delivery_offers:'id INT,order_id INT,status TEXT',space_bookings:'trip_id INT,status TEXT',
    payments:'order_id INT',billing_items:'order_id INT',ledger_entries:'order_id INT',cod_settlements:'order_id INT'
  };
  for(const [table,fields] of Object.entries(schema)) await query('CREATE TEMPORARY TABLE '+table+' ('+fields+') ENGINE=InnoDB');
  pool.query=query;
  pool.getConnection=async()=>({query,beginTransaction:conn.beginTransaction.bind(conn),commit:conn.commit.bind(conn),rollback:conn.rollback.bind(conn),release(){}});
  await query("INSERT INTO trips(id,trip_no,status,direction) VALUES (1,'A','LOADING','TH_TO_LA'),(2,'B','PLANNED','TH_TO_LA'),(3,'C','DEPARTED','TH_TO_LA')");
  await query("INSERT INTO orders(id,job_no,status,trip_id) VALUES (1,'X','ON_TRUCK',1),(2,'Y','RECEIVED_WH_TH',1),(3,'Z','NEW',NULL),(4,'T','RECEIVED_WH_TH',2),(5,'W','ON_TRUCK',3),(6,'K','ON_TRUCK',1)");
  await query('INSERT INTO trip_orders VALUES (1,1),(1,2),(2,4),(3,5),(1,6)');
  const app=express();
  app.set('view engine','ejs');
  app.use(express.urlencoded({extended:true}));
  app.use((req,res,next)=>{req.session={user:{id:42,role:req.get('role'),username:'tester'}};next()});
  app.use(trips);
  // Avoid loading the live customer messaging integration during local tests.
  app.post('/orders/:id/cancel',requireLogin,requireRole(['admin']),cancelOrder);
  server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  async function post(path,data={},role='admin'){
    const res=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{role},redirect:'manual',body:new URLSearchParams({cancel_reason:'test',...data})});
    return res.status;
  }
  const value=async sql=>Object.values((await query(sql))[0][0])[0];
  const status=id=>value('SELECT status FROM orders WHERE id='+id);
  for(const path of ['/orders/3/cancel','/trips/1/cancel']) assert.equal(await post(path,{},'dispatcher'),403);
  await post('/trips/1/update-status',{status:'CANCELLED'},'dispatcher');
  assert.equal(await value('SELECT status FROM trips WHERE id=1'),'LOADING');
  await post('/orders/3/cancel',{cancel_reason:' '});
  assert.equal(await status(3),'NEW');
  await post('/orders/3/cancel',{},'owner');
  await post('/orders/3/cancel');
  assert.equal(await status(3),'CANCELLED');
  assert.equal(await value('SELECT COUNT(*) FROM order_status_logs WHERE order_id=3'),1);
  await post('/orders/5/cancel',{trip_id:3});
  assert.equal(await status(5),'ON_TRUCK');
  await post('/orders/6/cancel',{trip_id:1});
  assert.equal(await status(6),'CANCELLED');
  assert.equal(await value('SELECT COUNT(*) FROM trip_orders WHERE order_id=6'),0);
  const all={cancel_mode:'all',expected_orders:'1,2'};
  await post('/trips/1/cancel',{...all,expected_orders:'1'});
  assert.equal(await status(1),'ON_TRUCK');
  await query('INSERT INTO billing_items VALUES (2)');
  await post('/trips/1/cancel',all);
  assert.equal(await status(1),'ON_TRUCK');
  assert.equal(await value('SELECT COUNT(*) FROM trip_orders WHERE trip_id=1'),2);
  await query('DELETE FROM billing_items WHERE order_id=2');
  await post('/trips/1/cancel',all);
  assert.equal(await status(1),'CANCELLED');
  assert.equal(await status(2),'CANCELLED');
  assert.equal(await value('SELECT status FROM trips WHERE id=1'),'CANCELLED');
  await post('/trips/2/cancel',{cancel_mode:'return'});
  assert.equal(await status(4),'RECEIVED_WH_TH');
  assert.equal(await value('SELECT trip_id FROM orders WHERE id=4'),null);
  assert.equal(await value('SELECT COUNT(*) FROM order_status_logs WHERE action_by=42'),5);
  await query("ALTER TABLE orders ADD direction TEXT, ADD screening_status TEXT, ADD actual_weight INT, ADD declared_weight INT, ADD weight_kg INT");
  await query("ALTER TABLE trips ADD max_weight INT, ADD vehicle TEXT, ADD driver_name TEXT");
  await query("ALTER TABLE space_bookings ADD total_weight_kg INT");
  await query("UPDATE orders SET direction='TH_TO_LA', actual_weight=10");
  await query("INSERT INTO trips(id,trip_no,status,direction,max_weight,vehicle,driver_name) VALUES (7,'D','LOADING','TH_TO_LA',10,'V','D'),(8,'E','LOADING','TH_TO_LA',10,'V','D')");
  await post('/trips/7/orders',{order_ids:4});
  assert.equal(await value('SELECT trip_id FROM orders WHERE id=4'),7);
  await post('/trips/8/orders',{order_ids:4});
  assert.equal(await value('SELECT trip_id FROM orders WHERE id=4'),7,'duplicate booking');
  await post('/trips/3/orders/retroactive',{order_ids:4,reason:'test'});
  assert.equal(await value('SELECT trip_id FROM orders WHERE id=4'),7);
  await post('/trips/7/orders/4/detach');
  await post('/trips/8/orders',{order_ids:4});
  assert.equal(await value('SELECT trip_id FROM orders WHERE id=4'),8);
  const [[parcel]]=await query('SELECT * FROM orders WHERE id=4');
  await validateScan(conn,parcel,8);
  await validateScan(conn,parcel,8,true);
  assert.equal(await value('SELECT COUNT(*) FROM trip_orders WHERE trip_id=8 AND order_id=4'),1);
  await assert.rejects(validateScan(conn,parcel,7),/ถอดจากรอบเดิม/);
  await query("INSERT INTO space_bookings VALUES (7,'ACTIVE',1)");
  await assert.rejects(validateScan(conn,{...parcel,id:3,trip_id:null},7),/น้ำหนัก/);
  await query("UPDATE space_bookings SET status='CANCELLED' WHERE trip_id=7");
  await validateScan(conn,{...parcel,id:3,trip_id:null},7);
  assert.equal(await value('SELECT COUNT(*) FROM trip_orders WHERE trip_id=7 AND order_id=3'),1);
  await query('DELETE FROM trip_orders WHERE trip_id=7 AND order_id=3');
  await query('INSERT INTO trip_orders VALUES (7,4)');
  await post('/trips/7/update-status',{status:'DEPARTED'});
  assert.equal(await value('SELECT status FROM trips WHERE id=7'),'LOADING');
  assert.equal(await status(4),'RECEIVED_WH_TH');
  await query('DELETE FROM trip_orders WHERE trip_id=7 AND order_id=4');
  await query("UPDATE orders SET status='ON_TRUCK' WHERE id=4");
  await post('/trips/8/update-status',{status:'DEPARTED'});
  assert.equal(await value('SELECT status FROM trips WHERE id=8'),'DEPARTED');
  console.log('Admin cancellation, reassignment and stale manifest checks passed');
} finally {
  server?.close();
  conn.destroy();
  await pool.end();
}
