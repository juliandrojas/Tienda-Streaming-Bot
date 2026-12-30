#!/usr/bin/env bash
# ============================================================
#  LA TIENDA Y EL BOT EN UNA VPS PROPIA
#  Uso: sudo bash vps/tienda.sh <orden>     (la guía: vps/README.md)
# ============================================================
set -euo pipefail
umask 077

SUPABASE_VERSION="self-hosted/v0.8.7"
INSTANCIA="tienda"
COPIAS_GUARDADAS=7

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export TIENDA_DIR="${TIENDA_DIR:-/opt/tienda}"
SUPA="$TIENDA_DIR/supabase"
WEB="$TIENDA_DIR/web"
COPIAS="$TIENDA_DIR/copias"
CONF="$TIENDA_DIR/tienda.conf"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
CLAVE_COPIAS="$TIENDA_DIR/clave-copias"
ENV_BOT="$REPO/bot/.env.bot"
ENV_EVOLUTION="$REPO/bot/.env.evolution"

decir() { printf '\n== %s\n' "$*"; }
fallar() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
al_azar() { openssl rand -hex "${1:-24}"; }

# ---------- archivos de variables ----------
leer() { # leer VARIABLE archivo
  local linea valor=""
  [ -f "$2" ] || return 0
  while IFS= read -r linea || [ -n "$linea" ]; do
    case "$linea" in "$1="*) valor="${linea#*=}" ;; esac
  done < "$2"
  case "$valor" in "'"*"'") valor="${valor#\'}"; valor="${valor%\'}" ;; esac
  printf '%s\n' "$valor"
}
poner() { # poner VARIABLE valor archivo  (cambia la línea o la agrega)
  local valor="$2" linea hecho="" todo=""
  case "$valor" in
    *"'"*|*$'\n'*) fallar "$1 no puede llevar comillas simples ni saltos de línea." ;;
    *[!A-Za-z0-9_./:@,+=-]*) valor="'$valor'" ;;
  esac
  if [ -f "$3" ]; then
    while IFS= read -r linea || [ -n "$linea" ]; do
      case "$linea" in "$1="*) [ -z "$hecho" ] || continue; linea="$1=$valor"; hecho=si ;; esac
      todo+="$linea"$'\n'
    done < "$3"
  fi
  [ -n "$hecho" ] || todo+="$1=$valor"$'\n'
  # Se escribe aparte y se cambia de una vez: un corte no deja el archivo a medias.
  printf '%s' "$todo" > "$3.cambio"
  mv "$3.cambio" "$3"
}

# ---------- los tres grupos de servicios ----------
supabase() { (cd "$SUPA" && docker compose "$@"); }
bot() {
  docker compose -p tienda-bot -f "$REPO/bot/docker-compose.yml" -f "$REPO/vps/compose.bot.yml" "$@"
}
web() {
  local mas=()
  if [ "$(leer MODO "$CONF")" = publico ]; then mas=(-f "$REPO/vps/compose.web-publico.yml"); fi
  docker compose -f "$REPO/vps/compose.web.yml" ${mas[@]+"${mas[@]}"} "$@"
}
sql() { supabase exec -T -e PGOPTIONS="-c client_min_messages=warning" db psql -X -q -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }

# Un puerto está libre si nadie lo usa o si ya es de esta tienda.
puerto_libre() {
  [ -n "$(ss -Hltn "sport = :$1")" ] || return 0
  docker ps --filter "publish=$1" --format '{{.Names}}' | grep -qE '^(supabase|tienda-bot|tienda-web)-'
}

instalada() { [ -f "$CONF" ] || fallar "Primero instala: sudo bash vps/tienda.sh instalar"; }

# ---------- instalar ----------
revisar_equipo() {
  local falta v
  for falta in docker git openssl gpg tar curl; do
    command -v "$falta" >/dev/null || fallar "Falta $falta. Corre antes: sudo bash vps/asegurar.sh"
  done
  v="$(docker compose version --short 2>/dev/null || true)"; v="${v#v}"
  [ -n "$v" ] || fallar "Falta Docker Compose. Corre antes: sudo bash vps/asegurar.sh"
  [ "$(printf '%s\n' 2.24.4 "$v" | sort -V | head -n 1)" = 2.24.4 ] ||
    fallar "Docker Compose es $v y se necesita 2.24.4 o superior."
}

# En la VPS puede haber otras cosas funcionando: se revisa antes de cambiar nada.
revisar_espacio() {
  local p libre
  for p in 3000 8000 8081 8787 8788; do
    puerto_libre "$p" || fallar "Otro programa ya usa el puerto $p. No cambié nada."
  done
  [ ! -f "$SUPA/.env" ] || return 0
  libre="$(awk '$1 == "MemAvailable:" { print int($2 / 1024) }' /proc/meminfo)"
  [ -z "$libre" ] || [ "$libre" -ge 4000 ] ||
    fallar "Solo hay $libre MB de memoria disponible y hacen falta unos 4000. No cambié nada."
}

traer_supabase() {
  [ -f "$SUPA/.env" ] && return 0
  [ ! -e "$SUPA" ] || fallar "$SUPA existe pero está incompleta. Revísala antes de seguir."
  decir "Descargando Supabase ($SUPABASE_VERSION)"
  local tmp; tmp="$(mktemp -d "$TIENDA_DIR/descarga.XXXXXX")"
  git -c advice.detachedHead=false clone -q --depth 1 --branch "$SUPABASE_VERSION" --filter=blob:none --sparse \
    https://github.com/supabase/supabase "$tmp/origen"
  git -C "$tmp/origen" sparse-checkout set docker
  cp -a "$tmp/origen/docker" "$tmp/listo"
  cp "$tmp/listo/.env.example" "$tmp/listo/.env"
  # Llaves propias. Solo en la primera instalación: cambiarlas después cierra la
  # entrada a la base. El programa las muestra, por eso se calla su salida.
  (cd "$tmp/listo" && sh utils/generate-keys.sh --update-env >/dev/null)
  rm -f "$tmp/listo/.env.old"
  [ "$(leer POSTGRES_PASSWORD "$tmp/listo/.env")" != "$(leer POSTGRES_PASSWORD "$tmp/listo/.env.example")" ] ||
    fallar "No se generaron llaves nuevas. No sigo con las de ejemplo."
  # Varios servicios no corren como root y tienen que leer su configuración.
  chmod -R a+rX "$tmp/listo/volumes"
  mv "$tmp/listo" "$SUPA"
  rm -rf "$tmp"
}

configurar_supabase() {
  local e="$SUPA/.env" api tienda
  if [ "$(leer MODO "$CONF")" = publico ]; then
    api="https://$(leer API_DOMINIO "$CONF")"; tienda="https://$(leer TIENDA_DOMINIO "$CONF")"
  else
    api="http://localhost:8000"; tienda="http://localhost:8787"
  fi
  poner COMPOSE_FILE "docker-compose.yml:$REPO/vps/compose.supabase.yml" "$e"
  poner SUPABASE_PUBLIC_URL "$api" "$e"
  poner API_EXTERNAL_URL "$api/auth/v1" "$e"
  poner SITE_URL "$tienda" "$e"
  poner ENABLE_EMAIL_AUTOCONFIRM true "$e"
  poner FUNCTIONS_VERIFY_JWT false "$e"   # cada función revisa la sesión por dentro
  poner FUNCTIONS_MEMORY_LIMIT 768m "$e"
}

poner_funciones() {
  local f
  for f in cambiar-clave leer-comprobante entro-correo; do
    mkdir -p "$SUPA/volumes/functions/$f"
    cp "$REPO/tienda-streaming/funciones/$f/index.ts" "$SUPA/volumes/functions/$f/index.ts"
  done
  chmod -R a+rX "$SUPA/volumes/functions"
}

cargar_base() {
  decir "Instalando la tienda y el bot en la base"
  local faltan
  faltan="$(sql -A -t -c "select string_agg(n, ', ') from unnest(array['pg_net','pg_cron','supabase_vault','pgcrypto']) n
    where not exists (select 1 from pg_available_extensions where name = n)" </dev/null)"
  [ -z "$faltan" ] || fallar "Esta base no trae: $faltan"
  # Cada archivo entra completo o no entra.
  sql -1 < "$REPO/tienda-streaming/base-de-datos/instalar.sql" >/dev/null
  sql -1 < "$REPO/bot/supabase/schema.sql" >/dev/null
  sql -c "notify pgrst, 'reload schema'" </dev/null
}

configurar_bot() {
  local clave pg
  if [ ! -f "$ENV_EVOLUTION" ]; then
    pg="$(al_azar)"
    cat > "$ENV_EVOLUTION" <<FIN
SERVER_URL=http://localhost:8081
AUTHENTICATION_API_KEY=$(al_azar)
POSTGRES_PASSWORD=$pg
DATABASE_PROVIDER=postgresql
DATABASE_CONNECTION_URI=postgresql://evolution:$pg@postgres:5432/evolution?schema=evolution_api
DATABASE_SAVE_DATA_HISTORIC=false
CACHE_REDIS_ENABLED=true
CACHE_REDIS_URI=redis://redis:6379/6
CACHE_REDIS_PREFIX_KEY=tienda
CACHE_REDIS_SAVE_INSTANCES=false
CACHE_LOCAL_ENABLED=false
DEL_INSTANCE=false
TELEMETRY_ENABLED=false
LOG_LEVEL=ERROR,WARN
LOG_BAILEYS=error
FIN
  fi
  if [ ! -f "$ENV_BOT" ]; then
    cp "$REPO/bot/.env.example" "$ENV_BOT"
    poner WEBHOOK_SECRET "$(al_azar)" "$ENV_BOT"
    poner ADMIN_PASSWORD "$(al_azar 12)" "$ENV_BOT"
    poner CRON_SECRET "$(al_azar)" "$ENV_BOT"
    poner SHOP_MENU si "$ENV_BOT"
    poner TUTOR_NOTIFY_NUMBER "" "$ENV_BOT"   # el del ejemplo es inventado
  fi
  clave="$(leer AUTHENTICATION_API_KEY "$ENV_EVOLUTION")"
  poner EVOLUTION_API_URL http://evolution-api:8080 "$ENV_BOT"
  poner EVOLUTION_API_KEY "$clave" "$ENV_BOT"
  poner EVOLUTION_INSTANCE "$INSTANCIA" "$ENV_BOT"
  poner SUPABASE_URL http://api-gw:8000 "$ENV_BOT"
  poner SUPABASE_SERVICE_ROLE_KEY "$(leer SERVICE_ROLE_KEY "$SUPA/.env")" "$ENV_BOT"
}

# Copia la tienda y el panel con la dirección y la llave pública puestas.
generar_web() {
  local url llave cual h panel
  url="$(leer SUPABASE_PUBLIC_URL "$SUPA/.env")"
  llave="$(leer ANON_KEY "$SUPA/.env")"
  [ -n "$url" ] && [ -n "$llave" ] || fallar "Faltan la dirección o la llave pública en $SUPA/.env"
  case "$url$llave" in *[!A-Za-z0-9_./:=-]*) fallar "La dirección o la llave pública tienen caracteres raros." ;; esac
  mkdir -p "$WEB"
  for cual in tienda panel; do
    mkdir -p "$WEB/$cual"
    cp -R "$REPO/tienda-streaming/$cual/." "$WEB/$cual/"
    h="$WEB/$cual/index.html"
    [ "$(grep -c '"PEGA_AQUI_LA_URL_DE_TU_PROYECTO"' "$h")" = 1 ] && [ "$(grep -c '"PEGA_AQUI_LA_LLAVE_PUBLICA"' "$h")" = 1 ] ||
      fallar "$cual/index.html cambió: no encuentro dónde poner la dirección y la llave."
    sed -i -e "s|\"PEGA_AQUI_LA_URL_DE_TU_PROYECTO\"|\"$url\"|" -e "s|\"PEGA_AQUI_LA_LLAVE_PUBLICA\"|\"$llave\"|" "$h"
  done
  {
    cat <<'FIN'
(paginas) {
	header {
		X-Content-Type-Options nosniff
		X-Frame-Options DENY
		Referrer-Policy strict-origin-when-cross-origin
		Cache-Control no-cache
		-Server
	}
	encode zstd gzip
	file_server
}

FIN
    # El panel siempre se abre por el túnel; la tienda, solo mientras es privada:
    # al abrirla el administrador, la página guarda esa dirección como la oficial.
    printf 'http://:8788 {\n\troot * /srv/panel\n\timport paginas\n}\n'
    if [ "$(leer MODO "$CONF")" = publico ]; then
      printf '\n%s {\n\troot * /srv/tienda\n\timport paginas\n}\n' "$(leer TIENDA_DOMINIO "$CONF")"
      panel="$(leer PANEL_DOMINIO "$CONF")"
      if [ -n "$panel" ]; then
        printf '\n%s {\n\theader X-Robots-Tag noindex\n\troot * /srv/panel\n\timport paginas\n}\n' "$panel"
      fi
      # Solo lo que usan las páginas: Studio y lo demás no salen a internet.
      printf '\n%s {\n' "$(leer API_DOMINIO "$CONF")"
      cat <<'FIN'
	@api path /auth/v1/* /rest/v1/* /storage/v1/* /functions/v1/*
	handle @api {
		reverse_proxy api-gw:8000 {
			header_up X-Real-IP {remote_host}
		}
	}
	handle {
		respond 404
	}
}
FIN
    else
      printf '\nhttp://:8787 {\n\troot * /srv/tienda\n\timport paginas\n}\n'
    fi
  } > "$WEB/Caddyfile"
  chmod -R a+rX "$WEB"
}

programar_copias() {
  cat > "$SYSTEMD_DIR"/tienda-copia.service <<FIN
[Unit]
Description=Copia de seguridad de la tienda
After=docker.service

[Service]
Type=oneshot
Environment=TIENDA_DIR=$TIENDA_DIR
ExecStart=/usr/bin/env bash $REPO/vps/tienda.sh copia
FIN
  cat > "$SYSTEMD_DIR"/tienda-copia.timer <<'FIN'
[Unit]
Description=Copia diaria de la tienda, 4 de la mañana en Colombia

[Timer]
OnCalendar=*-*-* 04:00:00 America/Bogota
Persistent=true

[Install]
WantedBy=timers.target
FIN
  systemctl daemon-reload
  systemctl enable --now tienda-copia.timer
}

levantar() {
  supabase up -d --wait --wait-timeout 300
  bot up -d --build
  web up -d
  # Caddy no se entera solo de que cambió su archivo.
  web restart caddy
}

instalar() {
  revisar_equipo
  revisar_espacio
  mkdir -p "$TIENDA_DIR" "$COPIAS"
  traer_supabase
  [ -n "$(leer MODO "$CONF")" ] || poner MODO privado "$CONF"
  [ -f "$CLAVE_COPIAS" ] || printf '%s\n' "$(al_azar 32)" > "$CLAVE_COPIAS"
  configurar_supabase
  poner_funciones
  decir "Encendiendo la base (la primera vez descarga varios programas)"
  supabase up -d --wait --wait-timeout 600
  cargar_base
  configurar_bot
  generar_web
  decir "Encendiendo WhatsApp, el bot y las páginas"
  levantar
  programar_copias
  decir "Listo. La tienda sigue privada: se abre por el túnel (mira vps/README.md)."
}

actualizar() {
  instalada; revisar_equipo
  decir "Primero, una copia por si hay que volver atrás"
  copia
  configurar_supabase
  poner_funciones
  supabase up -d --wait --wait-timeout 300
  supabase restart functions
  cargar_base
  configurar_bot
  generar_web
  levantar
  decir "Actualizada."
}

# ---------- administrador y WhatsApp ----------
admin() {
  instalada
  [[ "${1:-}" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || fallar "Uso: tienda.sh admin tu-correo@ejemplo.com"
  printf "select public.hacer_admin(:'correo');\n" | sql -A -t -v correo="$1"
}

evolution() { # evolution MÉTODO ruta [json]   (la llave no se ve en la lista de procesos)
  printf 'header = "apikey: %s"\n' "$(leer AUTHENTICATION_API_KEY "$ENV_EVOLUTION")" |
    curl -sS --fail-with-body -K - -X "$1" -H 'Content-Type: application/json' ${3:+--data "$3"} "http://127.0.0.1:8081$2"
}

# A quién le contesta el bot mientras se prueba con un número que ya usa la gente.
ensayo() {
  instalada
  local n r
  echo "El bot solo les contestará a los números que escribas. A los demás no les responde."
  echo "Van con indicativo y separados por comas, como 573001112233. Vacío: contestarles a todos."
  read -rp "Números: " n
  n="${n//[[:space:]+()-]/}"
  if [ -n "$n" ]; then
    [[ "$n" =~ ^[0-9]{11,15}(,[0-9]{11,15})*$ ]] || fallar "Revisa los números: con indicativo y separados por comas. No cambié nada."
  else
    read -rp "Escribe TODOS para que el bot le conteste a cualquiera: " r
    [ "$r" = TODOS ] || fallar "No cambié nada."
  fi
  poner BOT_TEST_NUMBERS "$n" "$ENV_BOT"
  # --build: un bot sin actualizar no conoce la lista y les contestaría a todos.
  bot up -d --build bot
  if [ -n "$n" ]; then decir "Modo ensayo encendido: el bot solo les contesta a esos números."
  else decir "Modo ensayo apagado: el bot les contesta a todos."; fi
}

whatsapp() {
  instalada
  echo "Usa un número que NO esté conectado a otro bot: contestarían los dos."
  if [ -n "$(leer BOT_TEST_NUMBERS "$ENV_BOT")" ]; then echo "Modo ensayo encendido: el bot solo les contesta a los números de la lista."
  else echo "OJO: el bot les contestará a TODOS los que escriban. Para limitarlo: tienda.sh ensayo"; fi
  if ! evolution GET "/instance/connectionState/$INSTANCIA" >/dev/null 2>&1; then
    decir "Creando la conexión de WhatsApp"
    evolution POST /instance/create "{\"instanceName\":\"$INSTANCIA\",\"integration\":\"WHATSAPP-BAILEYS\",\"qrcode\":false,\"groupsIgnore\":true,\"syncFullHistory\":false}" >/dev/null ||
      fallar "Evolution no creó la conexión. Mira: tienda.sh registros evolution-api"
  fi
  evolution POST "/webhook/set/$INSTANCIA" "{\"webhook\":{\"enabled\":true,\"url\":\"http://bot:3000/webhook/evolution\",\"headers\":{\"x-webhook-secret\":\"$(leer WEBHOOK_SECRET "$ENV_BOT")\"},\"byEvents\":false,\"base64\":false,\"events\":[\"MESSAGES_UPSERT\"]}}" >/dev/null ||
    fallar "Evolution no aceptó la dirección del bot."
  decir "Con el túnel abierto, entra a http://localhost:8081/manager y escanea el código de \"$INSTANCIA\"."
  echo "La llave que pide sale con: sudo bash vps/tienda.sh claves"
}

claves() {
  instalada
  cat <<FIN
No las pegues en chats ni correos. Guárdalas en tu gestor de contraseñas.

Studio, la base     http://localhost:8000         $(leer DASHBOARD_USERNAME "$SUPA/.env") / $(leer DASHBOARD_PASSWORD "$SUPA/.env")
Evolution           http://localhost:8081/manager   llave: $(leer AUTHENTICATION_API_KEY "$ENV_EVOLUTION")
Panel de tutorías   http://localhost:3000/admin/    $(leer ADMIN_USERNAME "$ENV_BOT") / $(leer ADMIN_PASSWORD "$ENV_BOT")
Copias              abre los archivos .tar.gz.gpg   $(cat "$CLAVE_COPIAS")
FIN
}

estado() {
  instalada
  decir "Servicios"
  docker ps -a --format 'table {{.Names}}\t{{.Status}}'
  decir "Memoria y disco"; free -h; df -h "$TIENDA_DIR"
  decir "Memoria por servicio"; docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'
  decir "Puertos abiertos a internet (en privado, la tienda no agrega ninguno)"
  ss -Hltn | awk '$4 !~ /^(127\.|\[::1\])/ { print $4 }' | sort -u
  decir "Copias"; ls -lh "$COPIAS"
}

registros() { # registros [servicio]
  instalada
  case "${1:-bot}" in
    bot|evolution-api|postgres|redis) bot logs --tail 100 "${1:-bot}" ;;
    caddy) web logs --tail 100 caddy ;;
    *) supabase logs --tail 100 "$1" ;;
  esac
}

# ---------- copias ----------
# Lo que hace falta para volver a armar todo, incluida la llave raíz del llavero
# (volumen db-config): sin ella no se abren las claves de las cuentas.
VOLUMENES=(supabase_db-config tienda-bot_evolution_instances tienda-bot_evolution_postgres tienda-bot_evolution_redis)
rutas_de_la_copia() {
  local v
  printf '%s\n' "$SUPA/.env" "$SUPA/volumes/db/data" "$SUPA/volumes/storage" "$ENV_BOT" "$ENV_EVOLUTION" "$CONF"
  if [ -f "$SUPA/.env.functions" ]; then printf '%s\n' "$SUPA/.env.functions"; fi
  for v in "${VOLUMENES[@]}"; do docker volume inspect -f '{{.Mountpoint}}' "$v"; done
}

# Primero WhatsApp: los mensajes que lleguen esperan en WhatsApp y entran al volver.
detener() { bot stop evolution-api postgres redis; supabase stop; }
# WhatsApp se enciende aunque un servicio de Supabase tarde de más.
reanudar() {
  local lento=""
  supabase up -d --wait --wait-timeout 300 || lento=si
  bot up -d || lento=si
  [ -z "$lento" ]
}
TARDO="algún servicio no encendió a tiempo. Espera unos minutos y mira: tienda.sh estado"

copia() {
  instalada
  local rutas archivo lento=""
  mkdir -p "$COPIAS"
  rutas="$(rutas_de_la_copia)"
  archivo="$COPIAS/tienda-$(date +%Y%m%d-%H%M%S).tar.gz.gpg"
  PARCIAL="$archivo.parcial"
  decir "Copia de seguridad: la tienda y el bot se detienen un momento"
  # Si algo falla a mitad de camino, los servicios vuelven igual.
  trap 'rm -f "$PARCIAL"; reanudar' EXIT
  detener
  # --xattrs: Storage guarda ahí el tipo de cada foto.
  printf '%s\n' "$rutas" |
    tar -c --xattrs --xattrs-include='*' --acls --numeric-owner -P -T - |
    gzip | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$CLAVE_COPIAS" \
      --symmetric --cipher-algo AES256 -o "$PARCIAL"
  trap - EXIT
  reanudar || lento=si
  # Se da por buena solo si se puede abrir y leer completa.
  if ! gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$CLAVE_COPIAS" -d "$PARCIAL" | tar -tzPf - >/dev/null; then
    rm -f "$PARCIAL"; fallar "La copia no se pudo leer. No se guardó."
  fi
  mv "$PARCIAL" "$archivo"
  ls -1 "$COPIAS"/tienda-*.tar.gz.gpg | sort -r | tail -n "+$((COPIAS_GUARDADAS + 1))" |
    while IFS= read -r vieja; do rm -f "$vieja"; done
  decir "Copia lista: $archivo"
  [ -z "$lento" ] || fallar "La copia quedó bien, pero $TARDO"
}

restaurar() {
  instalada
  local archivo="${1:-}" clave tmp antes ruta rutas resp lento=""
  [ -f "$archivo" ] || fallar "Uso: tienda.sh restaurar /ruta/tienda-FECHA.tar.gz.gpg"
  echo "Esto cambia TODO (clientes, saldos, compras y WhatsApp) por lo que había en la copia."
  echo "Lo de ahora no se borra: queda aparte, en una carpeta con la fecha."
  read -rp "Escribe RESTAURAR para seguir: " resp
  [ "$resp" = RESTAURAR ] || fallar "No cambié nada."
  read -rsp "Clave de las copias (vacío: la de este servidor): " clave; echo
  [ -n "$clave" ] || clave="$(cat "$CLAVE_COPIAS")"

  tmp="$(mktemp -d "$TIENDA_DIR/restauracion.XXXXXX")"
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$archivo" 3<<<"$clave" |
    tar -xz --xattrs --xattrs-include='*' --acls --numeric-owner --same-owner -C "$tmp" ||
    { rm -rf "$tmp"; fallar "No se pudo abrir la copia: clave equivocada o archivo dañado. No cambié nada."; }
  rutas="$(rutas_de_la_copia)"
  while IFS= read -r ruta; do
    [ -e "$tmp$ruta" ] || [ "$ruta" = "$SUPA/.env.functions" ] ||
      { rm -rf "$tmp"; fallar "A la copia le falta $ruta. No cambié nada."; }
  done <<<"$rutas"

  if [ -f "$tmp$SUPA/.env.functions" ] && [ ! -f "$SUPA/.env.functions" ]; then
    rutas+=$'\n'"$SUPA/.env.functions"
  fi

  antes="$TIENDA_DIR/antes-de-restaurar-$(date +%Y%m%d-%H%M%S)"
  ANTES="$antes"; TMP_COPIA="$tmp"
  trap 'printf "\nERROR: la restauración quedó a medias. No borres %s ni %s: ahí está todo.\n" "$ANTES" "$TMP_COPIA" >&2' EXIT
  detener; bot stop bot
  while IFS= read -r ruta; do
    [ -e "$tmp$ruta" ] || continue
    mkdir -p "$antes$(dirname "$ruta")"
    if [ -e "$ruta" ]; then mv "$ruta" "$antes$ruta"; fi
    mv "$tmp$ruta" "$ruta"
  done <<<"$rutas"
  configurar_supabase; configurar_bot; generar_web
  # Las llaves de la copia pueden ser otras: los servicios se vuelven a crear.
  supabase up -d --force-recreate --wait --wait-timeout 300 || lento=si
  bot up -d --build --force-recreate
  web up -d; web restart caddy
  trap - EXIT
  rm -rf "$tmp"
  decir "Restaurada. Lo anterior quedó en $antes. Bórralo cuando compruebes que todo está bien."
  [ -z "$lento" ] || fallar "La copia volvió completa, pero $TARDO"
}

# ---------- abrir al público ----------
preguntar_dominio() { # preguntar_dominio VARIABLE texto [opcional]
  local d
  read -rp "$2: " d
  if [ -z "$d" ] && [ -n "${3:-}" ]; then poner "$1" "" "$CONF.nuevo"; return; fi
  [[ "$d" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fallar "Escribe solo el dominio en minúsculas, sin https:// ni barras."
  getent ahosts "$d" >/dev/null || fallar "$d todavía no apunta a ningún servidor. Configura su DNS y espera unos minutos."
  poner "$1" "$d" "$CONF.nuevo"
}

publicar() {
  instalada
  local resp e="$SUPA/.env" v
  for v in 80 443; do
    puerto_libre "$v" || fallar "Otro programa ya usa el puerto $v. Hay que decidir qué hacer con él antes de publicar."
  done
  echo "Esto abre la tienda a internet. Hazlo solo después de terminar el ensayo."
  rm -f "$CONF.nuevo"
  preguntar_dominio TIENDA_DOMINIO "Dominio de la tienda (tienda.ejemplo.com)"
  preguntar_dominio API_DOMINIO "Dominio de la conexión (api.ejemplo.com)"
  preguntar_dominio PANEL_DOMINIO "Dominio del panel (vacío: solo por el túnel, más seguro)" opcional
  poner MODO publico "$CONF.nuevo"
  echo "Servicio de correo, para que los clientes recuperen su contraseña (vacío: dejar como está)."
  read -rp "Servidor SMTP: " v
  if [ -n "$v" ]; then
    poner SMTP_HOST "$v" "$e"
    read -rp "Puerto (587 suele servir): " v; poner SMTP_PORT "${v:-587}" "$e"
    read -rp "Usuario: " v; poner SMTP_USER "$v" "$e"
    read -rsp "Clave: " v; echo; poner SMTP_PASS "$v" "$e"
    read -rp "Correo que envía: " v; poner SMTP_ADMIN_EMAIL "$v" "$e"
    read -rp "Nombre que envía: " v; poner SMTP_SENDER_NAME "$v" "$e"
  fi
  read -rp "Escribe PUBLICAR para abrirla: " resp
  [ "$resp" = PUBLICAR ] || { rm -f "$CONF.nuevo"; fallar "Sigue privada."; }
  mv "$CONF.nuevo" "$CONF"
  if command -v ufw >/dev/null; then ufw allow 80/tcp; ufw allow 443; fi
  configurar_supabase; generar_web; levantar
  decir "Abierta en https://$(leer TIENDA_DOMINIO "$CONF")"
  echo "Entra una vez con tu cuenta de administrador: así queda guardada la dirección que envía el bot."
}

privada() {
  instalada
  poner MODO privado "$CONF"
  configurar_supabase; generar_web; levantar
  decir "La tienda ya no se ve desde internet. Vuelve a abrirse por el túnel."
}

orden="${1:-}"; [ $# -eq 0 ] || shift
case "$orden" in
  instalar|actualizar|admin|ensayo|whatsapp|claves|estado|registros|copia|restaurar|publicar|privada)
    [ "$(id -u)" = 0 ] || fallar "Córrelo con sudo."
    # Dos órdenes a la vez (por ejemplo, la copia de la noche) se estorbarían.
    mkdir -p "$TIENDA_DIR"
    case "$orden" in claves|estado|registros) ;; *)
      exec 9>"$TIENDA_DIR/.ocupado"; flock -n 9 || fallar "Hay otra orden en curso. Espera a que termine." ;;
    esac
    "$orden" "$@" ;;
  *)
    cat <<'FIN'
Uso: sudo bash vps/tienda.sh <orden>
  instalar             instala todo en privado (se puede repetir)
  admin CORREO         nombra administrador a una cuenta ya registrada
  ensayo               elige a qué números les contesta el bot mientras pruebas
  whatsapp             prepara la conexión de WhatsApp
  claves               muestra las claves de los paneles
  estado               servicios, memoria, puertos y copias
  registros [servicio] últimos mensajes de un servicio (bot, evolution-api, caddy, auth, db...)
  copia                hace una copia ahora (sola, cada noche)
  restaurar ARCHIVO    vuelve a una copia
  actualizar           aplica una versión nueva del repositorio
  publicar             abre la tienda a internet con tu dominio
  privada              la vuelve a cerrar
FIN
    [ -z "$orden" ] || exit 1 ;;
esac
