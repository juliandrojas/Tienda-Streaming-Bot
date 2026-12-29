# Tienda de streaming + bot de WhatsApp

Repositorio unido de dos proyectos que hoy funcionan por separado. El objetivo es que un solo bot de WhatsApp venda por la tienda y coordine tutorías.

## Estructura

| Carpeta | Qué contiene | Tecnología |
| --- | --- | --- |
| [`bot/`](bot/) | Bot de WhatsApp que coordina tutorías | Node.js 24 o superior, Evolution API, Supabase |
| [`tienda-streaming/`](tienda-streaming/) | Tienda, panel de administración, base de datos y funciones (versión 2.0) | HTML/JS, Supabase |

Dentro de `tienda-streaming/`:

- `tienda/`: página que ven los clientes.
- `panel/`: panel de administración.
- `base-de-datos/instalar.sql`: tablas y funciones de la base de datos.
- `funciones/`: funciones de Supabase y reenviador de correo.
- `pruebas/`: pruebas automáticas y tienda de desarrollo en tu equipo.
- `GUIA-INSTALACION.html`, `MANUAL-DE-USO.html` y `GUIA-EXTRAS.html`: documentación; se abren en el navegador.

## Probar el bot

```bash
cd bot
npm ci
npm test
```

La configuración y el despliegue están en [`bot/README.md`](bot/README.md). Si se despliega en Vercel desde este repositorio, el directorio raíz del proyecto (*Root Directory*) debe ser `bot`.

## Probar la tienda

Necesitas Node.js 24 o superior y PostgreSQL instalado (se probó con la versión 19). Si PostgreSQL no está en `C:\Program Files\PostgreSQL`, indica su carpeta `bin` en la variable `PG_BIN`. No hay que instalar nada más.

```powershell
cd tienda-streaming/pruebas
npm test
```

Las pruebas encienden un PostgreSQL temporal y lo borran al terminar: no tocan ninguna base tuya. Tardan varios minutos.

Para ver la tienda y el panel en tu equipo con datos inventados, crea en PostgreSQL una base vacía llamada `bot-shop-streaming` y, dentro de `tienda-streaming/pruebas`:

1. `.\conectar-desarrollo.ps1`, solo la primera vez: crea un usuario limitado a esa base.
2. `npm run desarrollo`: carga la tienda. Repítelo cuando cambie `instalar.sql`; no borra datos.
3. `npm run servidor`: abre `http://localhost:8787/tienda/` y `http://localhost:8787/panel/`. Las personas de prueba están al inicio de `servidor-local.js`.

Este servidor imita solo una parte de Supabase: antes de publicar hay que ensayar en un proyecto de Supabase de prueba.

## Secretos

Nunca se versionan archivos `.env` con valores reales, llaves (`*.key`), datos locales (`data/`) ni códigos QR. La plantilla de variables es [`bot/.env.example`](bot/.env.example).

## Estado

Los dos proyectos están juntos, pero todavía no están conectados entre sí. La revisión de seguridad de la tienda está hecha y probada en local; falta ensayarla en un proyecto de Supabase de prueba antes de publicarla o conectarla al bot.
