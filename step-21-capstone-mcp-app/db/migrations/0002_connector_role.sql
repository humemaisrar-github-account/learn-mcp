-- The role the Worker uses through Hyperdrive. It logs in, cannot bypass
-- row-level security, and holds only the rights the tools need: read the
-- catalog and orders, create and approve orders, record deliveries, save the
-- playbook and append to the audit log. Nothing can delete or update history.
--
-- Set this role's password in your Neon project once, by hand:
--   ALTER ROLE stockroom_step21_connector WITH PASSWORD '<choose one>';
-- Never put that password in this file or in git.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_step21_connector') THEN
    CREATE ROLE stockroom_step21_connector LOGIN NOBYPASSRLS;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA inventory TO stockroom_step21_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA inventory TO stockroom_step21_connector;
GRANT INSERT, UPDATE ON inventory.purchase_orders TO stockroom_step21_connector;
GRANT INSERT, UPDATE ON inventory.purchase_order_lines TO stockroom_step21_connector;
GRANT INSERT, UPDATE ON inventory.company_playbook TO stockroom_step21_connector;
GRANT INSERT ON inventory.stock_movements TO stockroom_step21_connector;
GRANT INSERT ON inventory.audit_log TO stockroom_step21_connector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA inventory TO stockroom_step21_connector;
