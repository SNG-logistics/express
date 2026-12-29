-- Optional: set @review_job_no in this session to include a specific order.
SELECT t.trip_no,t.status AS trip_status,o.job_no,o.status AS order_status,
 CASE WHEN NOT (o.trip_id <=> t.id) THEN 'REVIEW_LINK'
 WHEN o.status IN ('RETURN_TO_SENDER','RETURNED','CLOSED','CANCELLED','CUSTOMS_REJECTED','SCREENING_FAILED','DELIVERED','COD_COLLECTED','COD_REMITTED') THEN 'KEEP'
 WHEN t.status='AT_BORDER' AND o.status IN ('CUSTOMS_HOLD','CUSTOMS_CLEARANCE','PENDING_CUSTOMS') THEN 'HOLD'
 WHEN o.status IN ('NEW','RECEIVED_WH_TH','RECEIVED_WH_LA','READY_TO_LOAD') THEN 'REVIEW_LOAD'
 ELSE 'CHECK_PROGRESS' END AS review
FROM trips t JOIN trip_orders j ON j.trip_id=t.id JOIN orders o ON o.id=j.order_id
WHERE o.job_no=@review_job_no OR (t.status IN ('DEPARTED','AT_BORDER') AND
 (NOT(o.trip_id <=> t.id) OR (t.status='DEPARTED' AND o.status NOT IN ('ON_TRUCK','ON_TRUCK_BORDER'))
 OR (t.status='AT_BORDER' AND o.status NOT IN ('CROSSING_BORDER','CUSTOMS_CLEARED','CLEARED'))))
ORDER BY t.id,o.id;
