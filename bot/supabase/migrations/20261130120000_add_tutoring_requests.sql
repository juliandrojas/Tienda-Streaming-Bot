-- Migración forward-only. Aplícala ANTES de desplegar el código que la usa.

-- 1. Cada solicitud confirmada se guarda en su propia fila. Antes, la única
--    fila por contacto de public.conversations se sobrescribía cuando el
--    estudiante escribía "hola" o "inicio" después de confirmar.
create table if not exists public.tutoring_requests (
  id bigint generated always as identity primary key,
  contact text not null,
  name text,
  need text,
  material text,
  materials jsonb not null default '[]'::jsonb,
  availability text,
  scheduled_at timestamptz,
  confirmed_at timestamptz not null default now(),
  privacy_accepted_at timestamptz,
  calendar_event_id text,
  tutor_notified_at timestamptz,
  -- Identificador del mensaje de WhatsApp que confirmó la solicitud. Evita
  -- duplicados cuando Evolution API reintenta el mismo webhook.
  message_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tutoring_requests_created_at_idx on public.tutoring_requests (created_at desc);
create index if not exists tutoring_requests_scheduled_at_idx on public.tutoring_requests (scheduled_at);

alter table public.tutoring_requests enable row level security;

-- Copia las solicitudes que ya estaban confirmadas para no perderlas del panel.
-- Se asume que el tutor ya recibió el aviso de esas solicitudes.
insert into public.tutoring_requests (contact, name, need, material, materials, availability, scheduled_at, confirmed_at, calendar_event_id, tutor_notified_at, created_at, updated_at)
select c.contact, c.name, c.need, c.material, c.materials, c.availability, c.scheduled_at,
       coalesce(c.confirmed_at, c.updated_at), c.calendar_event_id, coalesce(c.confirmed_at, c.updated_at),
       coalesce(c.confirmed_at, c.updated_at), c.updated_at
from public.conversations c
where c.confirmed
  and not exists (
    select 1 from public.tutoring_requests r
    where r.contact = c.contact and r.confirmed_at = coalesce(c.confirmed_at, c.updated_at)
  );

-- 2. Versión del diálogo para el bloqueo optimista: si llegan varios mensajes
--    del mismo contacto a la vez (por ejemplo, tres fotos), ninguno pisa al otro.
alter table public.conversations add column if not exists version integer not null default 0;
