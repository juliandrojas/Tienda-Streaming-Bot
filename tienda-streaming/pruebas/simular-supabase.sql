-- ============================================================
--  SOLO PARA PRUEBAS Y DESARROLLO LOCAL. No lo corras en Supabase.
--  Crea en un PostgreSQL vacío lo mínimo que Supabase ya trae y que
--  instalar.sql necesita: usuarios, archivos, avisos y tareas.
--  Quien lo corre queda de dueño. Los roles tienen que existir antes.
-- ============================================================

-- ---------- permisos de fábrica ----------
-- Unos Supabase dan permisos de fábrica sobre todo lo que se crea en public
-- y otros no dan ninguno (así llegó el de la VPS). Se imita lo peor de los dos:
-- a los clientes se les da todo, para comprobar que instalar.sql lo quita, y al
-- servidor nada sobre las tablas, para comprobar que recibe lo que necesita.
alter default privileges in schema public
  grant all on tables to anon, authenticated;
alter default privileges in schema public
  grant all on sequences to anon, authenticated;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;

-- ---------- usuarios (auth) ----------
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  encrypted_password text,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);

create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

-- ---------- archivos (storage) ----------
create schema storage;
grant usage on schema storage to anon, authenticated, service_role;

create table storage.buckets (
  id text primary key,
  name text not null,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text
);
alter table storage.objects enable row level security;
grant all on storage.objects to anon, authenticated, service_role;

create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1 : cardinality(string_to_array(name, '/')) - 1]
$$;

-- ---------- avisos por internet (pg_net) ----------
-- No sale nada a internet: solo se apunta lo que se habría enviado.
create schema net;
create table net.enviados (id bigint generated always as identity primary key, url text);
create function net.http_get(url text, timeout_milliseconds integer default 5000)
returns bigint language sql as $$
  insert into net.enviados (url) values (url) returning id
$$;

-- ---------- tareas programadas (pg_cron) ----------
-- No se ejecutan solas: solo se apunta que quedaron programadas.
create schema cron;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(job_name text, schedule text, command text)
returns void language sql as $$
  insert into cron.job values (job_name, schedule, command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
$$;
