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
- `GUIA-INSTALACION.html`, `MANUAL-DE-USO.html` y `GUIA-EXTRAS.html`: documentación; se abren en el navegador.

## Probar el bot

```bash
cd bot
npm ci
npm test
```

La configuración y el despliegue están en [`bot/README.md`](bot/README.md). Si se despliega en Vercel desde este repositorio, el directorio raíz del proyecto (*Root Directory*) debe ser `bot`.

## Secretos

Nunca se versionan archivos `.env` con valores reales, llaves (`*.key`), datos locales (`data/`) ni códigos QR. La plantilla de variables es [`bot/.env.example`](bot/.env.example).

## Estado

Fase 0: los dos proyectos están juntos, pero todavía no están conectados entre sí. La tienda tiene fallos de seguridad pendientes de corregir antes de conectarla al bot.
