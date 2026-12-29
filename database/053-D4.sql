-- 053-D4. Read only. Candidate IDs are not confirmed duplicates.
SELECT l.id AS ledger_id, l.entry_date AS day, l.category, l.title,
       l.amount, l.currency, l.trip_id, l.wallet_id,
       CASE WHEN l.trip_id IS NULL THEN 'NONE' WHEN t.id IS NULL THEN 'MISSING'
            WHEN t.trip_date < '2026-10-01' THEN 'OLD' ELSE t.status END AS trip_state,
       IF(COALESCE(l.receipt_image,'')='',0,1) AS slip,
       (SELECT COUNT(*) FROM finance_proofs p WHERE p.source='L' AND p.source_id=l.id) AS proofs,
       (SELECT GROUP_CONCAT(DISTINCT h.action ORDER BY h.action)
        FROM accounting_history h WHERE h.ledger_id=l.id) AS history_actions,
       (SELECT GROUP_CONCAT(x.id ORDER BY x.id)
        FROM ledger_entries x WHERE x.id<>l.id AND x.entry_type='EXPENSE'
          AND x.entry_date=l.entry_date AND x.amount=l.amount
          AND BINARY x.currency=BINARY l.currency) AS same_day_ledger_ids,
       (SELECT GROUP_CONCAT(e.id ORDER BY e.id)
        FROM expenses e WHERE e.expense_date=l.entry_date AND e.amount=l.amount
          AND BINARY e.currency=BINARY l.currency) AS same_day_expense_ids,
       (SELECT GROUP_CONCAT(e.id ORDER BY e.id)
        FROM expenses e WHERE COALESCE(l.receipt_image,'')<>''
          AND BINARY e.receipt_image=BINARY l.receipt_image) AS same_slip_expense_ids
FROM ledger_entries l LEFT JOIN trips t ON t.id=l.trip_id
WHERE l.entry_type='EXPENSE' AND l.expense_id IS NULL
  AND l.entry_date>='2026-10-01'
ORDER BY l.id;
