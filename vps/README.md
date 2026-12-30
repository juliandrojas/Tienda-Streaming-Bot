# La tienda y el bot en tu propia VPS

Instala en un solo servidor la base de datos, la tienda, el panel, el bot y WhatsApp, sin usar Supabase en la nube. Usa los programas libres de Supabase ([versión para servidor propio](https://supabase.com/docs/guides/self-hosting/docker), `self-hosted/v0.8.7`).

**Al terminar, todo queda privado.** Solo lo abres tú, desde tu equipo. Primero se ensaya con datos inventados y después se abre al público.

> Las órdenes se probaron con programas simulados (`bash vps/pruebas/probar.sh`), todavía no en una VPS de verdad.

## Qué necesitas

- Una VPS con Ubuntu 22.04 o superior, o Debian 12 o superior, y 8 GB de memoria. Supabase recomienda 80 GB de disco. Lo mejor es que esté vacía; si ya tiene otras cosas, lee [Si la VPS ya tiene otras cosas](#si-la-vps-ya-tiene-otras-cosas).
- Un número de WhatsApp que no esté conectado a otro bot. Para el ensayo, lo mejor es que **no** sea el principal; si lo es, usa el modo ensayo (paso 5). Evolution se conecta como WhatsApp Web, no por la vía oficial, y WhatsApp puede bloquear el número.
- Para abrir al público, un dominio y un servicio de correo (SMTP).

La IP, las contraseñas y las llaves no se escriben en este repositorio, que es público, ni en chats.

## Si la VPS ya tiene otras cosas

La tienda se instala al lado y no las toca:

- `asegurar.sh` las detecta y te las muestra antes de preguntar. En ese caso solo deja la entrada con llave y agrega memoria de respaldo: no actualiza el sistema, no enciende el cortafuegos y no reinicia Docker. Eso queda pendiente para cuando retires lo anterior.
- `instalar` se detiene sin cambiar nada si otro programa usa uno de sus puertos (3000, 8000, 8081, 8787 y 8788) o si hay menos de 4 GB de memoria disponible.
- Las copias solo guardan y detienen la tienda y su bot. **Lo anterior no queda copiado.**
- `publicar` necesita los puertos 80 y 443. Si otro programa los usa, se detiene.

Dos bots con el mismo número contestarían doble: ensaya con otro. Después de quitar la entrada con contraseña, cualquier programa tuyo que entre a la VPS por SSH también necesita una llave.

## 1. Entrar con llave

En **tu equipo** (PowerShell), crea una llave solo para esta VPS. Ponle una contraseña cuando la pida:

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\tienda_vps"
```

Abre el archivo de configuración de SSH:

```powershell
notepad "$HOME\.ssh\config"
```

Agrega esto, cambia `LA_IP` en los dos lugares y guarda. Si el Bloc de notas le pone `.txt` al nombre, quítaselo.

```
Host tienda-vps
  HostName LA_IP
  User root
  IdentityFile ~/.ssh/tienda_vps

Host tienda-tunel
  HostName LA_IP
  User root
  IdentityFile ~/.ssh/tienda_vps
  ExitOnForwardFailure yes
  LocalForward 8787 127.0.0.1:8787
  LocalForward 8788 127.0.0.1:8788
  LocalForward 8000 127.0.0.1:8000
  LocalForward 8081 127.0.0.1:8081
  LocalForward 3000 127.0.0.1:3000
```

Pon la llave en la VPS. Aquí te pide la contraseña que te dio el proveedor:

```powershell
Get-Content "$HOME\.ssh\tienda_vps.pub" | ssh tienda-vps "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
```

Entra. Ahora debe pedirte la contraseña **de la llave**, no la de la VPS:

```powershell
ssh tienda-vps
```

## 2. Asegurar la VPS

Dentro de la VPS:

```bash
command -v git || { apt-get update && apt-get -y install git; }
mkdir -p /opt/tienda && git clone https://github.com/juliandrojas/Tienda-Streaming-Bot.git /opt/tienda/repo
cd /opt/tienda/repo
bash vps/asegurar.sh
```

En una VPS vacía, actualiza el sistema, quita la entrada con contraseña, enciende el cortafuegos e instala Docker. **No cierres esa ventana** hasta comprobar en otra que `ssh tienda-vps` sigue entrando.

## 3. Instalar en privado

```bash
bash vps/tienda.sh instalar
```

Descarga los programas, crea llaves nuevas, instala la tienda y el bot en la base, y programa la copia diaria. Si se corta, puedes repetirlo: no cambia las llaves ni borra datos.

Después mira cuánta memoria queda y qué puertos se ven desde internet. En una VPS vacía solo debe salir el de SSH (22); si ya tenía otras cosas, los mismos de antes:

```bash
bash vps/tienda.sh estado
```

## 4. Abrir el túnel

En tu equipo, y deja la ventana abierta mientras lo uses:

```powershell
ssh -N tienda-tunel
```

Si dice que un puerto está ocupado, apaga antes el servidor local de pruebas.

| Página | Dirección en tu equipo |
| --- | --- |
| Tienda | `http://localhost:8787` |
| Panel de la tienda | `http://localhost:8788` |
| Studio (la base) | `http://localhost:8000` |
| Conectar WhatsApp | `http://localhost:8081/manager` |
| Panel de tutorías | `http://localhost:3000/admin/` |

Los usuarios y claves salen con `bash vps/tienda.sh claves`. Guárdalos en tu gestor de contraseñas, sobre todo la **clave de las copias**: sin ella no se pueden abrir.

## 5. Dejar lista la tienda

1. Regístrate en la tienda y nómbrate administrador: `bash vps/tienda.sh admin tu-correo@ejemplo.com`
2. Recarga la tienda con tu cuenta abierta: así queda guardada su dirección, que es la que envía el bot.
3. En el panel, pon tu marca, los productos y cuentas **inventadas**. Enciende las funciones de WhatsApp en **Mi marca → Funciones extra**.
4. Si ese número ya lo usan estudiantes o clientes, enciende antes el modo ensayo con `bash vps/tienda.sh ensayo`: el bot solo les contestará a los números que escribas. Los mensajes de los demás igual quedan guardados en Evolution.
5. Prepara WhatsApp con `bash vps/tienda.sh whatsapp` y escanea el código en `http://localhost:8081/manager`.

Para cambiar algo del bot (precio de la tutoría, número que recibe los avisos), edita el archivo y vuelve a encenderlo:

```bash
nano /opt/tienda/repo/bot/.env.bot
bash vps/tienda.sh instalar
```

El lector de comprobantes necesita su llave en `/opt/tienda/supabase/.env.functions`, en una línea `ANTHROPIC_API_KEY=...`, y otra vez `instalar`.

## 6. Ensayo

Con datos inventados. No abras al público si algo de esto falla:

- [ ] Registrarse, entrar y nombrar al administrador.
- [ ] Recargar desde la página con una foto, verla en el panel y aprobarla.
- [ ] Comprar y ver la clave en **Mis compras**. Cambiarle la clave a un cliente desde el panel.
- [ ] Escribirle al bot desde **otro** WhatsApp: ver el catálogo, conectar la cuenta, mandar un comprobante, comprar y pedir una renovación.
- [ ] Recibir los avisos de `SHOP_NOTIFY_NUMBER`.
- [ ] Abrir desde tu equipo, con el túnel, el enlace a **Mis compras** que manda el bot. En el celular no abre hasta que haya dominio.
- [ ] Agendar una tutoría.
- [ ] Reiniciar la VPS (`reboot`; también se corta un momento lo demás que tenga): todo vuelve solo y WhatsApp sigue conectado.
- [ ] Hacer una copia, cambiar algo, restaurarla y comprobar que vuelven los saldos, las fotos y que **las claves de las cuentas se pueden abrir**.
- [ ] Revisar `estado`: queda memoria libre y la tienda no abrió ningún puerto a internet.

## 7. Copias

Cada noche a las 4 (hora de Colombia) la tienda y el bot se detienen un momento y se guarda todo en un archivo cifrado. Quedan las 7 últimas en `/opt/tienda/copias`. Los mensajes que lleguen en ese rato los entrega WhatsApp al volver.

**Una copia que solo está en la VPS se pierde con ella.** Baja una a tu equipo cada semana:

```powershell
scp tienda-vps:/opt/tienda/copias/NOMBRE-DEL-ARCHIVO .
```

Para hacer una ahora, o volver a una:

```bash
bash vps/tienda.sh copia
bash vps/tienda.sh restaurar /opt/tienda/copias/NOMBRE-DEL-ARCHIVO
```

Restaurar cambia **todo** por lo que había en la copia, pero no borra lo de ahora: lo deja en una carpeta `antes-de-restaurar-FECHA`. En una VPS nueva, haz antes los pasos 1 a 3; te pedirá la clave de las copias de la VPS anterior.

## 8. Abrir al público

Solo después del ensayo. En tu dominio crea dos subdominios que apunten a la VPS, por ejemplo `tienda.tudominio.com` y `api.tudominio.com`, y corre:

```bash
bash vps/tienda.sh publicar
```

Pide los dominios y los datos del correo, y saca los certificados de HTTPS. El panel puede quedar solo por el túnel (lo más seguro) o en un tercer dominio. Studio, Evolution y el panel de tutorías nunca se abren a internet.

Al terminar, entra una vez a la dirección nueva con tu cuenta de administrador y prueba el botón de recuperar la contraseña. Antes de vender, borra los clientes, cuentas y saldos inventados, y apaga el modo ensayo: `bash vps/tienda.sh ensayo`, sin escribir números.

Para volver a cerrarla: `bash vps/tienda.sh privada`.

## 9. Actualizar

```bash
cd /opt/tienda/repo && git pull --ff-only
bash vps/tienda.sh actualizar
```

Hace una copia antes de empezar. No cambies las versiones de Supabase ni de Evolution sin probarlo primero: Evolution pide activar una licencia desde la 2.4.0.

## Si algo falla

- `bash vps/tienda.sh registros bot` muestra los últimos mensajes de un servicio. También sirve con `evolution-api`, `caddy`, `auth`, `db`, `storage` y `functions`. Antes de compartirlos, quita teléfonos y correos.
- **La instalación se detuvo:** lee la última línea, corrige y repite `instalar`.
- **No puedes entrar por SSH:** usa la consola de emergencia del panel de tu proveedor.
