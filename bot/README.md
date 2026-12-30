# Kazu Bot — tutorías y tienda por WhatsApp

Este proyecto es un bot inicial para WhatsApp conectado a **Evolution API**. Guía a cada persona de forma ordenada: contacto → necesidad → material → recomendación → tarifa → disponibilidad → confirmación. Las preguntas de sí o no se responden con un número o con la palabra. Registra adjuntos y avisa al tutor cuando se confirma una solicitud.

## Documentación

- [Guía para principiantes](docs/GUIA-PARA-PRINCIPIANTES.md): explicación de WhatsApp, webhooks y cada paso del bot.
- [Despliegue con Vercel](docs/DESPLIEGUE-VERCEL.md): arquitectura recomendada, base de datos y variables de entorno.

## Cómo funciona, en lenguaje simple

WhatsApp no llama directamente a nuestro código. Evolution API mantiene la conexión con WhatsApp y, ante cada mensaje, hace una petición HTTP a la ruta `POST /webhook/evolution` de este proyecto. A eso se le llama **webhook**. En Vercel esa ruta se reescribe a una función serverless en `api/webhook/evolution.js`.

El servidor identifica al contacto, lee en qué paso está y guarda el avance en Supabase. Después pide a Evolution API que envíe la siguiente pregunta. Así, cada número puede estar en una etapa distinta sin mezclarse con los demás, incluso después de reiniciar o desplegar una actualización.

Un contacto nuevo siempre recibe primero la bienvenida con el aviso de tratamiento de datos (o el menú, si está encendido; ver abajo). `inicio`, `hola` o `menu` reinician una conversación sin borrar las solicitudes ya confirmadas. Se ignoran los grupos, los estados de WhatsApp (`status@broadcast`), las listas de difusión, los canales y los mensajes enviados por tu propio número, para prevenir bucles.

Si Evolution API falla al enviar una respuesta, el diálogo vuelve al paso anterior y el reintento lo procesa de nuevo. Si llegan varios mensajes del mismo contacto a la vez (por ejemplo, tres fotos), cada uno se aplica sobre el anterior gracias a un número de versión en la tabla `conversations`.

## Menú: tienda o tutorías

Con `SHOP_MENU=si`, el bot pregunta primero si la persona quiere la **tienda** o una **tutoría**. En la tienda muestra las secciones, los productos con precio y si están disponibles o agotados, y el enlace para comprar en la página. Si además enciendes las cuentas (ver [Saldo y recargas](#saldo-y-recargas)), cada cliente ve su saldo y manda sus comprobantes; con [Compras y renovaciones](#compras-y-renovaciones), también compra desde el bot. Vacío o `no`, el bot solo atiende tutorías.

Para encenderlo:

1. La base de la tienda ([`instalar.sql`](../tienda-streaming/base-de-datos/instalar.sql)) y la del bot ([`schema.sql`](supabase/schema.sql)) deben estar en el mismo proyecto de Supabase. Si la tienda ya estaba instalada, vuelve a ejecutar `instalar.sql`: agrega la función `bot_catalogo()` y no borra datos.
2. Abre la página de la tienda una vez con la cuenta de administrador: así queda guardada su dirección, que es el enlace que envía el bot. Se guarda solo el dominio, sin carpetas: la tienda debe abrir en la raíz (`https://tienda.ejemplo.com`, no `https://ejemplo.com/tienda/`).
3. Define `SHOP_MENU=si` y reinicia o vuelve a desplegar el bot.

Cosas que conviene saber:

- `menú`, `inicio` y `hola` llevan al menú desde cualquier punto. Una tutoría sin confirmar se descarta, como siempre; las confirmadas se conservan.
- Cada conversación guarda en qué flujo está (`flow`). Las de tutorías no llevan esa marca, así que las que estén a medias al encender el menú continúan donde iban.
- El panel `/admin/` y las copias solo incluyen tutorías, no a quien miró la tienda.
- Si la tienda no responde, el cliente recibe un aviso, el error queda en `webhook_errors` y las tutorías siguen funcionando.

### Saldo y recargas

Se enciende en el panel de la tienda, en **Mi marca → Funciones extra → Saldo y recargas por WhatsApp**. Apagado, la opción no aparece en el bot ni en la página.

1. El cliente entra a la página, abre **Mi plata**, toca **Conectar mi WhatsApp** y recibe un código de 8 números. Sirve una vez y vence en 10 minutos.
2. En el bot elige **Tienda → Mi saldo y recargas**, escribe el código y confirma que la cuenta es suya.
3. Desde ahí ve su saldo y sus últimas recargas. Para recargar escribe el monto, manda la foto del comprobante y la referencia, y confirma.
4. La recarga queda **pendiente** en el panel, con la foto. El saldo solo sube cuando el administrador la aprueba: el bot nunca abona ni usa el lector automático.

Con `SHOP_NOTIFY_NUMBER`, ese número recibe un WhatsApp por cada recarga nueva, sin la foto.

Reglas: un WhatsApp por cuenta y una cuenta por WhatsApp (para cambiarlo, el cliente lo desconecta en la página); 5 códigos malos en una hora obligan a esperar; máximo 3 recargas pendientes por cliente hechas desde el bot; la foto debe ser una imagen de hasta 6 MB, no un PDF, y una foto ya usada se rechaza. Al cliente todavía no se le avisa cuando se aprueba: lo consulta en el bot.

### Compras y renovaciones

Se encienden aparte, en **Mi marca → Funciones extra → Compras y renovaciones por WhatsApp**, y necesitan encendido también **Saldo y recargas por WhatsApp**. Apagadas, el bot muestra el catálogo y envía a la página.

**Comprar:** el cliente elige un producto, ve el total con su descuento y cómo queda su saldo, y confirma. Compra una unidad por vez. El bot responde con el número del pedido y un enlace a **Mis compras** (`https://tu-tienda/?ver=compras`), donde entra con su cuenta para ver los datos. **Las claves nunca se envían por WhatsApp.** Si el producto se activa en el correo del cliente, el bot lo pide antes de cobrar y lo deja en el chat del panel.

**Renovar:** el bot muestra las cuentas a las que les quedan 7 días o menos y las que vencieron hace 7 días o menos. Pedir la renovación **no cobra**: queda en el panel, en **Vencen**, y al aprobarla se descuenta el saldo y se suman los días del producto. Se cobra el precio que el cliente aceptó, sin el descuento por monto.

Con `SHOP_NOTIFY_NUMBER`, ese número recibe un aviso por cada compra y cada renovación pedida. Al cliente todavía no se le avisa cuando se aprueba o se rechaza.

Sobre los cobros:

- Cada resumen con "¿Lo compro?" tiene un identificador propio, y la base cobra una sola vez por identificador. Repetir el mensaje, responder "1" dos veces o volver a responder después de una falla no cobra de nuevo.
- Si cambia el precio, se agota, falta saldo o la tienda se cierra antes de confirmar, no se cobra y el bot lo explica.
- La lógica está en [`src/purchase.js`](src/purchase.js) y en las funciones `bot_cotizar`, `bot_comprar`, `bot_renovables` y `bot_pedir_renovacion` de `instalar.sql`.

Para probarlo sin WhatsApp, usa `npm run chat` en `tienda-streaming/pruebas` (ver el [README principal](../README.md#probar-la-tienda)).

## Modo ensayo

Con `BOT_TEST_NUMBERS=573001112233,573004445566` el bot solo les contesta a esos números. A los demás no les responde ni guarda nada en su base, así que se puede probar con un número que ya usan tus estudiantes o clientes. Evolution sí guarda los mensajes que llegan.

Los números llevan indicativo. Si alguno está mal escrito, el bot no enciende y dice por qué, en vez de contestarle a todo el mundo. Vacío, el bot atiende a todos.

## Instalación local

1. Instala [Node.js 24 o superior](https://nodejs.org/) (Node 20 ya no tiene soporte).
2. En la carpeta del proyecto ejecuta:

   ```bash
   npm install
   ```

3. Crea un proyecto en Supabase, ejecuta [`supabase/schema.sql`](supabase/schema.sql) en su SQL Editor y copia su URL y clave `service_role`. Luego copia `.env.example` como `.env`, completa las credenciales de Evolution API y Supabase, y ajusta la tarifa.
4. Comprueba la lógica sin conectarte a WhatsApp:

   ```bash
   npm test
   ```

5. Inicia el bot:

   ```bash
   npm start
   ```

6. Visita `http://localhost:3000/health`; debe mostrar `{"ok":true}`. El panel queda en `http://localhost:3000/admin/`.

### Con Docker

`docker compose up -d --build` construye la imagen del bot con el [`Dockerfile`](Dockerfile) (Node 24, dependencias instaladas al construir). El contenedor solo recibe `src/` y `public/`: los `.env`, las llaves y los datos locales no entran en la imagen. Las variables se leen de `.env.bot`.

## Conectar Evolution API

Para que Evolution API pueda llegar a tu computador, la URL del webhook debe ser pública y usar HTTPS. Para desarrollo puedes exponer el puerto 3000 con Cloudflare Tunnel o ngrok; para producción usa un dominio/servidor con HTTPS.

En tu instancia de Evolution API configura el evento de mensajes entrantes (`MESSAGES_UPSERT`) apuntando a:

```
https://TU-DOMINIO/webhook/evolution
```

El formato de eventos puede variar algo entre versiones. El bot acepta el formato habitual con `data.key` y también el formato directo con `key`. El envío usa `POST /message/sendText/{instancia}`, con cabecera `apikey`, como documenta Evolution API.

Si WhatsApp identifica al contacto con un ID privado (`…@lid`), el bot usa el número real que Evolution envía en `remoteJidAlt` o `senderPn`. Si Evolution no lo envía, el aviso al tutor indica que debe responder desde el chat del bot.

Al confirmar, el bot reenvía al tutor los archivos del estudiante (hasta 10) con `POST /chat/getBase64FromMediaMessage` y `POST /message/sendMedia`. Si alguno falla, el tutor recibe un aviso para revisarlo en el chat del bot. No hace falta activar *Webhook Base64* en Evolution; el webhook acepta cuerpos de hasta 4 MB.

## Dónde modificar el comportamiento

- `src/conversation.js`: mensajes, preguntas y reglas de cada etapa de las tutorías.
- `src/menu.js`: menú inicial y paso de un flujo a otro.
- `src/shop.js`: textos y pasos de la tienda.
- `src/purchase.js`: textos y pasos de las compras y renovaciones.
- `.env`: tarifa y credenciales de Evolution API; nunca publiques este archivo.
- `src/evolution.js`: adaptación a una versión distinta de Evolution API.

## Despliegue en Vercel

El bot usa Supabase en local y en producción para que el estado sobreviva entre reinicios y funciones serverless. Consulta la [guía de Vercel](docs/DESPLIEGUE-VERCEL.md) para importar el repositorio de GitHub, definir variables y configurar Evolution API.

## Operación: panel, calendario, seguridad y copias

- El panel está en `/admin/` y muestra las últimas 100 solicitudes. Requiere `ADMIN_USERNAME` y `ADMIN_PASSWORD`; el navegador solicitará las credenciales.
- Define `WEBHOOK_SECRET` y configura exactamente el mismo valor en el encabezado `x-webhook-secret` que Evolution API envía al webhook. Es la única forma de autenticación: la firma HMAC se eliminó porque Evolution no la usa y no funcionaba en Vercel. Sin esta variable el servidor no inicia y Vercel rechaza el webhook como configuración incompleta. El secreto se revisa antes de leer el cuerpo.
- Tras 10 intentos fallidos de acceso al panel desde una misma IP, se bloquea 15 minutos. Las contraseñas pueden contener `:`. En Vercel el bloqueo vive en cada instancia activa de la función, así que usa una contraseña larga.
- Solo se aceptan sesiones de una hora completas dentro de la jornada y fuera del horario laboral, que no se crucen con otra tutoría ya confirmada. `TUTOR_START_HOUR` y `TUTOR_END_HOUR` deben ser horas enteras; un valor inválido detiene el arranque con un mensaje claro.
- Para crear un evento de una hora automáticamente al confirmar, configura `GOOGLE_CALENDAR_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_REFRESH_TOKEN`. El calendario debe estar compartido con la cuenta que autorizó el token. Sin estas variables, la agenda sigue funcionando y el panel marcará el evento como pendiente.
- Los fallos del webhook se guardan en `webhook_errors` sin secretos, cuerpos de mensajes ni números de teléfono (se reemplazan por `[número]`). Vercel ejecuta una copia diaria a las 6:00 UTC en `request_backups`; el botón del panel permite crear una adicional. Configura `CRON_SECRET` en Vercel. En Docker, el servidor hace la misma tarea cada 24 horas.

Aplica `supabase/migrations/20260918110000_add_operations_tables.sql`, `supabase/migrations/20261130120000_add_tutoring_requests.sql` y `supabase/migrations/20261230160000_grant_service_role.sql` si la base ya existe, o ejecuta `supabase/schema.sql` en una instalación nueva. **Aplica la migración de `tutoring_requests` antes de desplegar el código nuevo:** sin esa tabla, las confirmaciones fallan.

Cada solicitud confirmada se guarda como una fila propia en `tutoring_requests`. La tabla `conversations` solo guarda el diálogo en curso, así que si el estudiante escribe *hola* o *inicio* después de confirmar, su solicitud anterior se conserva.

## Antes de usarlo con clientes

Supabase almacena por contacto el nombre, necesidad, material, metadatos de los adjuntos, horario, confirmación y fechas, además del estado que permite reanudar el diálogo. Define `TUTOR_NOTIFY_NUMBER` para recibir las solicitudes confirmadas y ajusta `TUTOR_START_HOUR`/`TUTOR_END_HOUR` si tu jornada cambia. Los archivos permanecen en WhatsApp y se reenvían al tutor; la base solo conserva sus metadatos. Los comprobantes de la tienda sí se guardan, en la carpeta privada `comprobantes`.

### Datos personales (Ley 1581 de 2012)

- La bienvenida informa para qué se usan los datos y que escribir el nombre equivale a autorizar el tratamiento (autorización por conducta inequívoca, Decreto 1377 de 2013). La fecha queda en `tutoring_requests.privacy_accepted_at`. Define `PRIVACY_POLICY_URL` con el enlace a tu política de tratamiento de datos; es recomendable tener una publicada.
- Retención automática (tarea diaria): `processed_messages` y `request_backups` se borran a los 30 días; `webhook_errors` y los diálogos de `conversations` sin actividad, a los 90. Las solicitudes confirmadas se conservan, salvo que definas `REQUEST_RETENTION_DAYS`.
- Para atender una solicitud de supresión de un estudiante, ejecuta en el SQL Editor de Supabase (reemplaza el número):

  ```sql
  delete from public.tutoring_requests where contact = '573000000000@s.whatsapp.net';
  delete from public.conversations where contact = '573000000000@s.whatsapp.net';
  -- Solo si usas las cuentas de la tienda: desconecta su WhatsApp.
  delete from public.vinculos_whatsapp where contacto = '573000000000@s.whatsapp.net';
  delete from public.intentos_codigo_whatsapp where contacto = '573000000000@s.whatsapp.net';
  ```

  Las copias de `request_backups` que lo incluyan desaparecen solas en 30 días.

Documentación útil: [webhooks de Evolution API](https://docs.evolutionfoundation.com.br/en/evolution-api/configuration/webhooks) y [envío de texto](https://github.com/evolution-foundation/evolution-docs/blob/main/docs/05-Endpoints/00-send-plain-text.md).
