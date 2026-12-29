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
SELECT DATABASE() AS db_name,reason,COUNT(*) AS affected,
 SUM(period_name='BEFORE') AS before_oct,
 SUM(period_name='IN_PERIOD') AS from_oct,
 SUM(period_name='NO_DATE') AS no_date,
 (SELECT COUNT(*) FROM expenses x WHERE NOT EXISTS (SELECT 1 FROM ledger_entries y WHERE y.expense_id=x.id)) AS expenses_without_ledger,
 MIN(id) AS first_ledger_id,MAX(id) AS last_ledger_id,SUM(COUNT(*)) OVER () AS total_flagged
FROM audit GROUP BY reason ORDER BY affected DESC;

