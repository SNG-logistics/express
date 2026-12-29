-- SNG 053-D2 | SELECT only | MariaDB 10.11
SELECT '053-D2' AS diagnostic, DATABASE() AS db_name;
WITH audit AS (
 SELECT l.id,l.currency,l.category,
 CASE WHEN l.entry_date IS NULL THEN 'NO_DATE' WHEN l.entry_date<'2026-10-01' THEN 'BEFORE' ELSE 'IN_PERIOD' END AS period_name,
 CASE WHEN l.expense_id IS NULL THEN 'NO_LINK'
 WHEN e.id IS NULL THEN 'MISSING_EXPENSE'
 ELSE CONCAT_WS('+',IF(e.amount<>l.amount,'AMOUNT',NULL),
 IF(BINARY e.currency<>BINARY l.currency,'CURRENCY',NULL),
 IF(NOT(e.trip_id<=>l.trip_id),'TRIP',NULL)) END AS reason
 FROM ledger_entries l LEFT JOIN expenses e ON e.id=l.expense_id
 WHERE l.entry_type='EXPENSE' AND (e.id IS NULL OR e.amount<>l.amount OR BINARY e.currency<>BINARY l.currency OR NOT(e.trip_id<=>l.trip_id))
)
SELECT period_name,reason,currency,category,COUNT(*) AS affected,
 MIN(id) AS first_ledger_id,MAX(id) AS last_ledger_id,SUM(COUNT(*)) OVER () AS total_flagged
FROM audit GROUP BY period_name,reason,currency,category ORDER BY affected DESC;
SELECT COUNT(*) AS expenses_without_ledger FROM expenses e
WHERE NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.expense_id=e.id);
SELECT l.id,l.entry_date,l.counterparty,l.currency,l.amount,
 IF(COALESCE(l.receipt_image,'')='',0,1) AS legacy_slip,
 (SELECT COUNT(*) FROM finance_proofs p WHERE p.source='L' AND p.source_id=l.id) AS proof_count
FROM ledger_entries l WHERE l.category='CAPITAL_IN' ORDER BY l.entry_date,l.id;
