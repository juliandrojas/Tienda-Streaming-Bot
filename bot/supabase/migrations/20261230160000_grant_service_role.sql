-- El bot entra con service_role. No todos los Supabase le dan permiso de fábrica
-- sobre las tablas nuevas: sin esto, el bot recibe un error 403 y no contesta.
grant select, insert, update, delete on public.conversations, public.processed_messages,
  public.webhook_errors, public.request_backups, public.tutoring_requests to service_role;
