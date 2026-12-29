SELECT DATABASE(),VERSION();
SELECT enabled FROM revenue_control WHERE id=1;
SELECT counterparty,currency,SUM(amount) gross_before_reversals FROM ledger_entries WHERE category='CAPITAL_IN' GROUP BY counterparty,currency;
SELECT expense_id,COUNT(*) FROM ledger_entries WHERE expense_id IS NOT NULL GROUP BY expense_id HAVING COUNT(*)>1;
SELECT l.id,l.expense_id FROM ledger_entries l LEFT JOIN expenses e ON e.id=l.expense_id WHERE l.entry_type='EXPENSE' AND l.category<>'REVERSAL' AND (e.id IS NULL OR e.amount<>l.amount OR BINARY e.currency<>BINARY l.currency OR NOT(e.trip_id<=>l.trip_id));
SELECT e.id FROM expenses e LEFT JOIN ledger_entries l ON e.id=l.expense_id WHERE l.id IS NULL;
SELECT p.id FROM finance_proofs p LEFT JOIN finance_proof_parts f ON f.proof_id=p.id GROUP BY p.id,p.size_bytes HAVING COALESCE(SUM(OCTET_LENGTH(f.content)),0)<>p.size_bytes;
SELECT o.id FROM orders o LEFT JOIN trip_orders j ON j.order_id=o.id AND j.trip_id=o.trip_id WHERE o.trip_id IS NOT NULL AND o.status<>'CANCELLED' GROUP BY o.id HAVING COUNT(j.order_id)<>1;

SELECT * FROM (SELECT r.id reversal_id,o.id original_id,o.category original_category,
       r.amount,r.currency,o.counterparty,
       CASE
         WHEN o.id IS NULL OR o.category='REVERSAL' OR o.id>=r.id THEN 'BAD_REFERENCE'
         WHEN NOT ((r.entry_type='EXPENSE' AND o.entry_type='INCOME')
                OR (r.entry_type='INCOME' AND o.entry_type='EXPENSE')) THEN 'BAD_DIRECTION'
         WHEN r.expense_id IS NOT NULL OR r.trip_id IS NOT NULL
           OR r.wallet_id<>o.wallet_id OR r.amount<>o.amount
           OR BINARY r.currency<>BINARY o.currency THEN 'BAD_VALUES'
         WHEN EXISTS (SELECT 1 FROM ledger_entries x WHERE x.category='REVERSAL'
                 AND x.title=r.title AND x.id<>r.id) THEN 'DUPLICATE'
         WHEN NOT EXISTS (SELECT 1 FROM accounting_history h WHERE h.ledger_id=o.id
                 AND h.action='CANCEL' AND JSON_VALID(h.after_data)
                 AND JSON_UNQUOTE(JSON_EXTRACT(h.after_data,'$.id'))=CAST(r.id AS CHAR)
                 AND h.id=(SELECT MAX(z.id) FROM accounting_history z WHERE z.ledger_id=o.id))
           THEN 'CHECK_HISTORY'
         ELSE 'MATCHED' END AS pair_status
FROM ledger_entries r
LEFT JOIN ledger_entries o ON o.id=CAST(IF(r.title REGEXP '^#[1-9][0-9]*$',SUBSTRING(r.title,2),NULL) AS UNSIGNED)
WHERE r.category='REVERSAL') pairs WHERE pair_status<>'MATCHED';
