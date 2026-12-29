// All financial writers acquire wallet locks before checking the cutover.
export async function protectCapital(conn,currency,date,kind,id) {
  const [[cycle]]=await conn.query('SELECT state,DATE_FORMAT(starts,\'%Y-%m-%d\') AS starts FROM capital_cycles WHERE currency=? FOR UPDATE',[currency]);
  if (!cycle) return;
  if (id) {
    const [[record]]=await conn.query('SELECT id FROM capital_records WHERE ledger_id=? LIMIT 1',[id]);
    if (record) throw new RangeError('รายการที่อนุมัติแล้วไม่สามารถเปลี่ยนหรือลบโดยตรง');
  }
  if (cycle.state==='REVIEW') return;
  if (date<cycle.starts) throw new RangeError('ยอดเดิมถูกล็อก กรุณาขออนุมัติปรับปรุงในหน้าเงินทุน');
  if (['EXPENSE','CAPITAL_IN','LOAN_IN'].includes(kind)) throw new RangeError('กรุณายื่นขอเบิกหรือรับทุนผ่านหน้าเงินทุนและงบประมาณ');
}

export async function protectReset(conn) {
  if(process.env.REVENUE_PILOT==='1'){
    const [[linked]]=await conn.query('SELECT 1 FROM revenue_items LIMIT 1');
    if(linked)throw new RangeError('มีประวัติรายได้รอบรถ ห้ามล้างข้อมูลที่เกี่ยวข้อง');
  }
  const [[row]]=await conn.query('SELECT currency FROM capital_cycles LIMIT 1');
  if (row) throw new RangeError('ไม่สามารถล้างข้อมูลที่เกี่ยวข้องกับการตรวจสอบเงินทุน');
}
