import pool from '../config/db.js';
import { withTransaction, WorkflowError } from '../services/orderWorkflowService.js';

export async function addPayment(req, res) {
    const { id } = req.params; // order_id
    const { type, amount, note } = req.body;
    if(process.env.REVENUE_PILOT==='1' && String(type||'fee').trim().toLowerCase()==='freight'){
      return res.redirect(303,'/accounting/v2/entry?order_id='+encodeURIComponent(id));
    }

    if (process.env.REVENUE_PILOT==='1' && !['fee','customs'].includes(type||'fee'))
      return res.redirect(303,'/orders/'+encodeURIComponent(id));
    try {
        const numAmount = Number(amount);
        if (!numAmount || numAmount <= 0) {
            req.session.flash = { type: 'error', message: 'Invalid amount' };
            return res.redirect(`/orders/${id}`);
        }

        await withTransaction(async conn => {
          const [[order]] = await conn.query('SELECT status FROM orders WHERE id=? FOR UPDATE',[id]);
          if (!order || order.status === 'CANCELLED') throw new WorkflowError('ไม่สามารถลงเงินให้พัสดุที่ยกเลิกแล้ว');
          await conn.query(
            `INSERT INTO payments (order_id, type, method, amount, status, ref_no)
       VALUES (?, ?, 'cash', ?, 'PAID', ?)`
            , [id, type || 'fee', numAmount, note || '']
          );
        });

        req.session.flash = { type: 'success', message: 'Expense added successfully' };
        res.redirect(`/orders/${id}`);
    } catch (err) {
        console.error(err);
        req.session.flash = { type: 'error', message: 'Failed to add expense: ' + err.message };
        res.redirect(`/orders/${id}`);
    }
}

export async function deletePayment(req, res) {
    const { id, paymentId } = req.params;
    try {
        if(process.env.REVENUE_PILOT==='1'){
          const [[p]]=await pool.query('SELECT type FROM payments WHERE id=? AND order_id=?',[paymentId,id]);
          if(p?.type==='freight') return res.redirect(303,'/accounting/v2/history');
        }
        await pool.query('DELETE FROM payments WHERE id = ? AND order_id = ?', [paymentId, id]);
        req.session.flash = { type: 'success', message: 'Expense removed' };
        res.redirect(`/orders/${id}`);
    } catch (err) {
        console.error(err);
        req.session.flash = { type: 'error', message: 'Failed to remove expense: ' + err.message };
        res.redirect(`/orders/${id}`);
    }
}
