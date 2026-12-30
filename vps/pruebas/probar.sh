#!/usr/bin/env bash
# Prueba las órdenes de vps/tienda.sh en una carpeta temporal, con Docker, Git y
# el sistema simulados. No reemplaza el ensayo en la VPS: aquí no corre ningún
# servicio de verdad.   Uso: bash vps/pruebas/probar.sh [instalar|restaurar|copiar|publicar]
set -uo pipefail
ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ $# -eq 0 ]; then # los cuatro grupos a la vez, cada uno en su carpeta
  S="$(mktemp -d)"; mal=0
  for g in instalar restaurar copiar publicar; do bash "${BASH_SOURCE[0]}" "$g" > "$S/$g" 2>&1 </dev/null & done
  for p in $(jobs -p); do wait "$p" || mal=1; done
  cat "$S"/*; rm -rf "$S"
  exit "$mal"
fi
GRUPO="$1"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FALLAS=0
si() { local que="$1"; shift; if "$@"; then echo "  ok    $que"; else echo "  FALLA $que"; FALLAS=$((FALLAS + 1)); fi; }
no() { local que="$1"; shift; if "$@"; then echo "  FALLA $que"; FALLAS=$((FALLAS + 1)); else echo "  ok    $que"; fi; }

# ---------- el repositorio y los programas simulados ----------
R="$T/repo"; mkdir -p "$R/bot/supabase" "$R/tienda-streaming" "$T/bin" "$T/volumenes" "$T/systemd"
cp -R "$ORIGEN/vps" "$R/vps"
cp "$ORIGEN/bot/.env.example" "$ORIGEN/bot/docker-compose.yml" "$R/bot/"
cp "$ORIGEN/bot/supabase/schema.sql" "$R/bot/supabase/"
cp -R "$ORIGEN"/tienda-streaming/{tienda,panel,funciones,base-de-datos} "$R/tienda-streaming/"
for v in supabase_db-config tienda-bot_evolution_instances tienda-bot_evolution_postgres tienda-bot_evolution_redis; do
  mkdir -p "$T/volumenes/$v/_data"; echo "original $v" > "$T/volumenes/$v/_data/dato"
done
programa() { { echo '#!/usr/bin/env bash'; cat; } > "$T/bin/$1"; chmod +x "$T/bin/$1"; }
programa id <<<'echo 0'
programa flock <<<'exit 0'
programa ufw <<<'echo "ufw $*" >> "$T/registro"'
programa systemctl <<<'echo "systemctl $*" >> "$T/registro"'
programa getent <<<'case "$2" in *sin-dns*) exit 2 ;; esac'
programa docker <<'FIN'
echo "docker $*" >> "$T/registro"
case "$*" in
  "compose version --short") echo "${COMPOSE_V:-2.40.0}" ;;
  "volume inspect"*) echo "$T/volumenes/${!#}/_data" ;;
  *" exec -T "*) cat >/dev/null <&0 ;;
esac
FIN
programa git <<'FIN'
case "$*" in
  *clone*) d="${!#}/docker"; mkdir -p "$d/utils" "$d/volumes/functions" "$d/volumes/db/data" "$d/volumes/storage"
    printf 'COMPOSE_FILE=docker-compose.yml\nPOSTGRES_PASSWORD=ejemplo\nANON_KEY=ejemplo\nSERVICE_ROLE_KEY=ejemplo\nSITE_URL=x\nDASHBOARD_USERNAME=supabase\nDASHBOARD_PASSWORD=ejemplo\n' > "$d/.env.example"
    cat > "$d/utils/generate-keys.sh" <<'G'
for v in POSTGRES_PASSWORD ANON_KEY SERVICE_ROLE_KEY DASHBOARD_PASSWORD; do
  n="secreto-$v-$(openssl rand -hex 12)"; echo "$n"; sed -i.old "s|^$v=.*|$v=$n|" .env
done
G
    echo "clientes de antes" > "$d/volumes/db/data/base"; echo "foto de antes" > "$d/volumes/storage/foto" ;;
esac
FIN
export T TIENDA_DIR="$T/opt" SYSTEMD_DIR="$T/systemd" PATH="$T/bin:$PATH"
tienda() { bash "$R/vps/tienda.sh" "$@"; }
S="$T/opt/supabase"; W="$T/opt/web"
valor() { sed -n "s/^$1=//p" "$2"; }

echo "$GRUPO"
tienda instalar > "$T/salida" 2>&1 || { cat "$T/salida"; echo "La instalación falló"; exit 1; }
if [ "$GRUPO" = instalar ]; then
no "no muestra llaves en pantalla" grep -q "secreto-" "$T/salida"
no "no deja la dirección ni la llave sin poner" grep -rq 'const SUPABASE_.*PEGA_AQUI' "$W"
si "la tienda se conecta a este equipo" grep -q '^const SUPABASE_URL = "http://localhost:8000"' "$W/tienda/index.html"
si "usa la llave pública" grep -q "^const SUPABASE_KEY = \"$(valor ANON_KEY "$S/.env")\"" "$W/panel/index.html"
no "la llave maestra no llega a las páginas" grep -rq "secreto-SERVICE_ROLE_KEY" "$W"
si "el bot recibe la llave maestra" grep -q "^SUPABASE_SERVICE_ROLE_KEY=secreto-SERVICE_ROLE_KEY" "$R/bot/.env.bot"
no "no queda el número inventado del tutor" grep -q "573000000000" "$R/bot/.env.bot"
no "no quedan secretos de ejemplo" grep -q "reemplaza-por" "$R/bot/.env.bot"
si "carga la tienda y el bot en la base" test "$(grep -c 'psql.* -1$' "$T/registro")" = 2
si "programa la copia diaria" grep -q "enable --now tienda-copia.timer" "$T/registro"
no "en privado no abre 80 ni 443" grep -qE 'web-publico|ufw allow' "$T/registro"
antes="$(cat "$S/.env" "$R/bot/.env.bot" "$R/bot/.env.evolution" "$T/opt/clave-copias" | sha256sum)"
tienda instalar >/dev/null 2>&1
si "repetirla no cambia ninguna llave" test "$antes" = "$(cat "$S/.env" "$R/bot/.env.bot" "$R/bot/.env.evolution" "$T/opt/clave-copias" | sha256sum)"
no "rechaza un Docker Compose viejo" env COMPOSE_V=2.20.0 bash "$R/vps/tienda.sh" instalar >/dev/null 2>&1

no "en privado, ningún puerto se abre fuera de la VPS" bash -c "grep -hE '^ +- \"[0-9.:]+\"' '$R'/vps/compose.{supabase,bot,web}.yml '$R/bot/docker-compose.yml' | grep -qv '\"127.0.0.1:'"

elif [ "$GRUPO" = restaurar ] || [ "$GRUPO" = copiar ]; then
: > "$T/registro"
tienda copia > "$T/salida" 2>&1 || cat "$T/salida"
C="$(ls "$T"/opt/copias/*.gpg 2>/dev/null | head -n 1)"
si "deja una copia" test -s "$C"
no "la copia va cifrada" grep -aq "clientes de antes" "$C"
si "vuelve a encender todo" bash -c "tail -n 2 '$T/registro' | grep -q 'tienda-bot.* up -d'"
if [ "$GRUPO" = restaurar ]; then
echo "clientes de ahora" > "$S/volumes/db/data/base"; echo cambiado > "$T/volumenes/supabase_db-config/_data/dato"
printf 'RESTAURAR\nclave-mala\n' | tienda restaurar "$C" >/dev/null 2>&1
si "con la clave mala no cambia nada" grep -q "clientes de ahora" "$S/volumes/db/data/base"
printf 'no\n\n' | tienda restaurar "$C" >/dev/null 2>&1
si "sin confirmar no cambia nada" grep -q "clientes de ahora" "$S/volumes/db/data/base"
printf 'RESTAURAR\n\n' | tienda restaurar "$C" > "$T/salida" 2>&1 || cat "$T/salida"
si "vuelve la base" grep -q "clientes de antes" "$S/volumes/db/data/base"
si "vuelve la llave del llavero" grep -q "original supabase_db-config" "$T/volumenes/supabase_db-config/_data/dato"
si "vuelven las fotos" grep -q "foto de antes" "$S/volumes/storage/foto"
si "lo reemplazado queda aparte" bash -c "grep -rq 'clientes de ahora' '$T'/opt/antes-de-restaurar-*"
no "no deja restos" bash -c "ls -d '$T'/opt/restauracion.* >/dev/null 2>&1"
echo "clientes de ahora" > "$S/volumes/db/data/base"
printf 'RESTAURAR\n%s\n' "$(cat "$T/opt/clave-copias")" | tienda restaurar "$C" >/dev/null 2>&1
si "también sirve escribiendo la clave guardada" grep -q "clientes de antes" "$S/volumes/db/data/base"
else
: > "$T/registro"; programa gpg <<<'exit 1'
no "si la copia falla, avisa" bash "$R/vps/tienda.sh" copia >/dev/null 2>&1
si "si la copia falla, vuelve a encender todo" grep -q 'tienda-bot.* up -d' "$T/registro"
no "si la copia falla, no deja restos" bash -c "ls '$T'/opt/copias/*.parcial >/dev/null 2>&1"
rm "$T/bin/gpg"
for i in 1 2 3 4 5 6 7 8 9; do touch "$T/opt/copias/tienda-2020010$i-000000.tar.gz.gpg"; done
tienda copia >/dev/null 2>&1
si "guarda las 7 más nuevas" test "$(ls "$T"/opt/copias/*.gpg | wc -l)" = 7
si "borra las más viejas primero" test ! -e "$T/opt/copias/tienda-20200101-000000.tar.gz.gpg" -a -e "$C"
fi

elif [ "$GRUPO" = publicar ]; then
printf 'tienda.sin-dns.com\n' | tienda publicar >/dev/null 2>&1
si "un dominio sin DNS no cambia nada" test "$(valor MODO "$T/opt/tienda.conf")" = privado
printf 'tienda.ejemplo.com\napi.ejemplo.com\n\n\nno\n' | tienda publicar >/dev/null 2>&1
si "sin confirmar sigue privada" test "$(valor MODO "$T/opt/tienda.conf")" = privado
printf 'tienda.ejemplo.com\napi.ejemplo.com\n\nsmtp.ejemplo.com\n\nyo\ncla$ve #1\nyo@ejemplo.com\nMi Tienda\nPUBLICAR\n' | tienda publicar > "$T/salida" 2>&1 || cat "$T/salida"
si "la tienda usa la dirección pública" grep -q '^const SUPABASE_URL = "https://api.ejemplo.com"' "$W/tienda/index.html"
si "abre 80 y 443" grep -q "web-publico.yml" "$T/registro"
si "el panel sigue solo por el túnel" test "$(grep -c '/srv/panel' "$W/Caddyfile")" = 1
no "no publica Studio ni otras rutas" grep -qE "studio|/pg|/realtime" "$W/Caddyfile"
si "la clave del correo queda entera" grep -qF "SMTP_PASS='cla\$ve #1'" "$S/.env"
tienda privada >/dev/null 2>&1
no "privada: quita los dominios" grep -q "ejemplo.com" "$W/Caddyfile"
fi

[ "$FALLAS" = 0 ] && echo "Todo bien." || { echo "$FALLAS fallas."; exit 1; }
