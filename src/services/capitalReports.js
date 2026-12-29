import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { createRequire } from 'node:module';
import { labels,decimal,fmt } from './capital.js';
const require = createRequire(import.meta.url);
const num=v=>Number(decimal(v));
const amountFormat='#,##0.00;[Red](#,##0.00);0.00';

export async function workbook(v) {
  const book=new ExcelJS.Workbook();
  function add(name,heads,rows,numeric) {
    const sheet=book.addWorksheet(name,{views:[{state:'frozen',ySplit:1}]});
    sheet.addRow(heads);
    sheet.addRows(rows);
    heads.forEach((h,i)=>{
      const col=sheet.getColumn(i+1);
      col.width=i===0?36:Math.max(19,h.length+6);
      if (numeric.includes(i)) col.numFmt=amountFormat;
    });
    sheet.autoFilter={from:{row:1,column:1},to:{row:1,column:heads.length}};
    sheet.getRow(1).eachCell(c=>{
      c.font={bold:true,color:{argb:'FFFFFFFF'}};
      c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF155E63'}};
    });
  }
  add('สรุป',['วันเริ่ม '+v.start+' • '+v.cycle?.state,v.currency],v.metrics.map(([k,n])=>[k,num(n)]),[1]);
  add('บัญชี',['บัญชี','ประเภท','ยอดยกมา','คงเหลือ','ตรวจล่าสุด','หลักฐาน','ก่อนปรับ','ปรับคืน'],v.wallets.map(w=>[w.name,labels[w.first?.subtype],num(w.opening),num(w.balance),w.latest?num(w.latest.value):null,w.latest?.reason,num(w.rawOpening),num(w.adjustment)]),[2,3,4,6,7]);
  add('ย้อนหลัง',['รายการ','รหัส','วันที่','หมวด','สถานะ','จำนวน','หลักฐาน','เหตุผล'],v.old.map(r=>[r.title,r.key,r.occurred,labels[r.subtype],labels[r.settlement],num(r.value),r.document_id||r.receipt_image,r.reason]),[5]);
  add('งบ',['แผนงาน','อนุมัติ','จ่ายแล้ว','รอจ่าย','เหลือ'],v.limits.map(l=>[l.name,...[l.allocated,l.paid,l.committed,l.left].map(num)]),[1,2,3,4]);
  add('ทะเบียน',['รายละเอียด','รหัส','ประเภท','หมวด','วันรายการ','จำนวน','สถานะ','อ้างอิง','ผู้ขอ','ผู้ตรวจ','ผู้อนุมัติ','วันที่จ่าย','ผู้จ่าย','หลักฐาน','หลักฐานจ่าย','เลขอ้างอิงจ่าย','เหตุผล'],
    v.records.map(r=>[r.title,r.id,labels[r.kind],labels[r.subtype],r.occurred,num(r.value),labels[r.state],r.reference_no,r.creator||r.created_by,r.verifier||r.verified_by,r.approver||r.approved_by,r.paid_on,r.paid_by,r.document_id,r.payment_document,r.payment_ref,r.reason]),[5]);
  add('ประวัติ',['เวลา','การทำรายการ','รหัส','ผู้ทำ','เหตุผล'],v.events.map(e=>[e.created_at,e.action,e.record_id,e.actor||e.actor_id,JSON.parse(e.details).reason]),[]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function pdfReport(v) {
  const doc=new PDFDocument({size:'A4',margin:40});
  const parts=[];
  const ready=new Promise((resolve,reject)=>{
    doc.on('data',p=>parts.push(p));
    doc.on('end',()=>resolve(Buffer.concat(parts)));
    doc.on('error',reject);
  });
  for (const script of ['thai','latin']) doc.registerFont(script,require.resolve('@fontsource/sarabun/files/sarabun-'+script+'-400-normal.woff'));
  let y=40;
  function text(value,x,top,size,color,width) {
    let left=x;
    for (let part of String(value).match(/[\u0e00-\u0e7f]+|[^\u0e00-\u0e7f]+/g)||[]) {
      doc.font(/[\u0e00-\u0e7f]/.test(part)?'thai':'latin').fontSize(size).fillColor(color);
      const original=part;
      while (part && doc.widthOfString(part)>x+width-left) part=part.slice(0,-1);
      doc.text(part,left,top,{lineBreak:false});
      if (part!==original) break;
      left+=doc.widthOfString(part);
    }
  }
  function heading(title) {
    if (y>722) { doc.addPage();y=40; }
    doc.rect(40,y,515,30).fill('#12565b');
    text(title,48,y+4,13,'white',500);
    y+=34;
  }
  function row(label,amount) {
    if (y>763) { doc.addPage(); y=40;heading('เงินทุน '+v.currency+' • '+v.start); }
    text(label,46,y,11,'#15374b',358);
    text(amount,410,y,11,'#12565b',143);
    doc.moveTo(40,y+20).lineTo(555,y+20).strokeColor('#d9e6e6').stroke();
    y+=23;
  }
  heading('เงินทุนและงบประมาณ  '+v.currency+'  /  '+v.start+'  /  '+v.cycle?.state);
  for (const [label,value] of v.metrics) row(label,fmt(value));
  heading('กระทบยอดบัญชี • ยอดตามบัญชี / ยอดตรวจล่าสุด');
  for (const w of v.wallets) row(w.name,fmt(w.balance)+' / '+(w.latest?fmt(w.latest.value):'-'));
  for (const w of v.wallets.filter(w=>w.adjustment)) row('ปรับยอดยกมา '+w.name,fmt(w.adjustment));
  heading('งบอนุมัติ / จ่ายแล้ว / รอจ่าย / เหลือ');
  for (const l of v.limits) row(l.name+'   '+[l.allocated,l.paid,l.committed].map(fmt).join(' / '),fmt(l.left));
  heading('รายจ่ายก่อนเริ่มรอบ • รายการซ้ำไม่นับรวม');
  for (const r of v.old) row([r.key,r.occurred,labels[r.settlement]||'รอตรวจ',r.title].join('  '),fmt(r.value));
  heading('ทะเบียนเงินทุน หนี้ และคำขอ');
  for (const r of v.records.filter(r=>!['OLD','CHECK'].includes(r.kind))) row(['#'+r.id,labels[r.kind],labels[r.subtype],labels[r.state],r.title].join('  '),fmt(r.value));
  doc.end();
  return ready;
}
