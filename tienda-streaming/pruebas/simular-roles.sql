-- ============================================================
--  SOLO PARA EL LABORATORIO. No lo corras en Supabase.
--  Roles que Supabase ya trae. En la base de desarrollo los crea
--  conectar-desarrollo.ps1.
-- ============================================================

-- En Supabase, "postgres" es dueño de la tienda pero NO es superusuario.
create role postgres      login createrole bypassrls;
create role anon          nologin noinherit;
create role authenticated nologin noinherit;
create role service_role  nologin noinherit bypassrls;

grant create on database plantilla to postgres;
grant usage, create on schema public to postgres;
grant usage on schema public to anon, authenticated, service_role;
