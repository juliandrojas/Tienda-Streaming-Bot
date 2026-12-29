-- ============================================================
--  DATOS INVENTADOS para la base de desarrollo.
--  Nadie de aquí existe: los correos @example.com no reciben nada.
-- ============================================================

-- La primera persona que se registra queda de administradora.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-000000000001', 'admin@example.com', '{"nombre":"Admin de prueba"}');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-000000000002', 'ana@example.com',   '{"nombre":"Ana de prueba"}'),
  ('00000000-0000-4000-8000-000000000003', 'beto@example.com',  '{"nombre":"Beto de prueba"}');

insert into public.productos (nombre, tipo, precio, nota, orden) values
  ('Cine Demo · Pantalla',        'pantalla',  5000, 'Producto inventado', 1),
  ('Series Demo · Pantalla',      'pantalla',  8000, 'Producto inventado', 2),
  ('Cine Demo · Cuenta completa', 'cuenta',   20000, 'Producto inventado', 3);

-- 5 pantallas de Cine, 3 de Series y 2 cuentas completas
insert into public.inventario (producto_id, correo, clave, extra, credenciales)
select p.id, c.correo, c.clave, c.extra, c.correo || ' / ' || c.clave
  from (values ('Cine Demo · Pantalla', 'cine', 5), ('Series Demo · Pantalla', 'series', 3),
               ('Cine Demo · Cuenta completa', 'completa', 2)) as d(producto, prefijo, cuantas)
  join public.productos p on p.nombre = d.producto
 cross join lateral (
   select d.prefijo || n || '@example.com' as correo, 'clave-falsa-' || n as clave,
          case when p.tipo = 'pantalla' then 'Perfil ' || n end as extra
     from generate_series(1, d.cuantas) as n) as c;
