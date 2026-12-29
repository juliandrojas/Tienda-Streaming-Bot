-- ============================================================
--  SOLO PARA PRUEBAS Y DESARROLLO LOCAL. No lo corras en Supabase.
--  Imita el llavero de Supabase (Vault). El de verdad guarda los
--  secretos cifrados y su llave maestra fuera de la base; este no.
--  Se puede correr más de una vez.
-- ============================================================
create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role;

create schema if not exists vault;
create table if not exists vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text unique,
  description text not null default '',
  secret text not null
);
create or replace view vault.decrypted_secrets as
  select id, name, description, secret as decrypted_secret from vault.secrets;
create or replace function vault.create_secret(text, text default null, text default '')
returns uuid language sql as $$
  insert into vault.secrets (secret, name, description) values ($1, $2, $3) returning id
$$;
