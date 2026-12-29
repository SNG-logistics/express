// Only count a standalone payer name on the final line of a legacy expense.
export function withPayers({rows,summary,...meta}){
 const marked=rows.map(r=>({...r,tui:r.type==='รายจ่าย' && !r.excelRow &&
   r.signed_amount.startsWith('-') && r.description?.trim().split('\n').at(-1).trim()==='พี่ตุ้ย'}));
 const tuiRows=marked.filter(r=>r.tui);
 const totals=Object.fromEntries(Object.entries(summary).map(([unit,s])=>{
   const cents=tuiRows.filter(r=>r.currency===unit).reduce((n,r)=>n-BigInt(r.signed_amount.replace('.','')),0n);
   return [unit,{...s,tui:String(cents/100n)+'.'+String(cents%100n).padStart(2,'0')}];
 }));
 return {...meta,rows:marked,summary:totals,tuiRows};
}
