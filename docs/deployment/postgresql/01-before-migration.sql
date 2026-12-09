\set ON_ERROR_STOP on

BEGIN;

SELECT format('CREATE ROLE %I LOGIN', name)
FROM (VALUES ('app_migration'), ('app_runtime'), ('app_replica')) AS roles(name)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name)
\gexec

-- Remove implicit connection and temporary-table privileges in the dedicated application database.
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"DBNAME" TO app_migration;
GRANT CONNECT ON DATABASE :"DBNAME" TO app_runtime, app_replica;

-- Let the bootstrap operator manage objects owned by app_migration through an explicit role switch.
GRANT app_migration TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
SET LOCAL ROLE app_migration;

-- The built-in PUBLIC routine grant must be revoked at database scope.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;

COMMIT;
