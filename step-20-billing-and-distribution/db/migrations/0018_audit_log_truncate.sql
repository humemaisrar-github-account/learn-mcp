-- 0017 created the audit table after the earlier steps had removed TRUNCATE
-- from their owner. New tables get it back, so the RLS matrix check flags the
-- owner again. Revoke it on the new table to keep every business table equal.
DO $truncate$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON sales.audit_log FROM %I', current_user);
END
$truncate$;
