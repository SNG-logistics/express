SELECT r.id reversal_id,o.id original_id,o.category original_category,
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
WHERE r.category='REVERSAL'
