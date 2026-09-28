-- ============================================================================
-- The application's LOGIN role, for local and CI databases.
--
-- Creates (or repairs) `nexora_api`: a login role that is a member of the
-- `nexora_app` group role and owns nothing. The grants themselves are not here;
-- they are in database/migrations/V1050, which Flyway applies as the owner. This
-- file only makes the login exist, so it is safe to run before or after the
-- migrations and any number of times.
--
-- Run by:
--   initdb/10-nexora-app-role.sh  on a fresh volume (docker-entrypoint-initdb.d)
--   ensure-app-role.sh            against an existing volume
--
-- psql variables (both optional):
--   app_user      default nexora_api
--   app_password  default nexora_api_local_only
--
-- RDS runs this same file once per database, as the master, with the generated
-- password from the <prefix>/database/app secret: docs/operations/DATABASE_ACCESS.md
-- §2.3.
-- ============================================================================

\set ON_ERROR_STOP on

\if :{?app_user}
\else
    \set app_user nexora_api
\endif
\if :{?app_password}
\else
    \set app_password nexora_api_local_only
\endif

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexora_app') AS need_group \gset
\if :need_group
    CREATE ROLE nexora_app NOLOGIN;
\endif

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') AS need_login \gset
\if :need_login
    CREATE ROLE :"app_user" LOGIN PASSWORD :'app_password' IN ROLE nexora_app;
\else
    ALTER ROLE :"app_user" LOGIN PASSWORD :'app_password';
    GRANT nexora_app TO :"app_user";
\endif

-- Stated rather than assumed: a login that could create roles or databases, or
-- bypass row security, would not be the least-privilege role this exists to be.
ALTER ROLE :"app_user" NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT;

-- Report what now exists, so the helper's output is self-checking.
SELECT r.rolname AS login_role,
       r.rolcanlogin AS can_login,
       pg_has_role(r.rolname, 'nexora_app', 'MEMBER') AS member_of_nexora_app,
       EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relowner = r.oid) AS owns_tables
  FROM pg_roles r
 WHERE r.rolname = :'app_user';
