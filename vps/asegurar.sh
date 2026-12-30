#!/usr/bin/env bash
# ============================================================
#  PREPARA LA VPS (Ubuntu o Debian)
#  Uso: sudo bash vps/asegurar.sh
#  VPS vacía: actualiza el sistema, deja la entrada solo con llave, enciende
#  el cortafuegos e instala Docker.
#  VPS con otras cosas funcionando: solo la entrada con llave y la memoria de
#  respaldo. No actualiza, no enciende el cortafuegos ni reinicia Docker.
#  Se puede repetir.
# ============================================================
set -euo pipefail
fallar() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }
decir() { printf '\n== %s\n' "$*"; }
RAIZ="${RAIZ:-}"   # solo lo cambian las pruebas, para no escribir en el sistema

[ "$(id -u)" = 0 ] || fallar "Córrelo con sudo."
. "$RAIZ/etc/os-release"
case "$ID" in ubuntu|debian) ;; *) fallar "Este programa es para Ubuntu o Debian, y esta VPS tiene $PRETTY_NAME." ;; esac

# Sin una llave que ya funcione, quitar la contraseña te dejaría por fuera.
persona="${SUDO_USER:-root}"
casa="$(getent passwd "$persona" | cut -d: -f6)"
grep -qE '^(ssh-(ed25519|rsa)|ecdsa-|sk-)' "$casa/.ssh/authorized_keys" 2>/dev/null ||
  fallar "$persona no tiene una llave SSH en esta VPS. Haz primero el paso 1 de vps/README.md."
# Lo que ya funciona aquí y no es de esta tienda: contenedores y programas que
# atienden desde fuera. Los puertos de Docker se ven por sus contenedores.
otros="$(
  if command -v docker >/dev/null; then
    docker ps --format '{{.Names}}' | grep -vE '^(supabase|tienda-bot|tienda-web)-' | sed 's/^/contenedor /' || true
  fi
  ss -Hltnp | awk '$4 !~ /^(127\.|\[::1\])/ && !/"(sshd|systemd|docker-proxy)"/ { print "puerto " $4 }'
)"
if [ -n "$otros" ]; then
  decir "En esta VPS ya funcionan otras cosas"
  printf '%s\n' "$otros"
  echo "No las voy a tocar: no actualizo el sistema, no enciendo el cortafuegos ni reinicio Docker."
  command -v docker >/dev/null || fallar "Falta Docker. Instálalo sin afectar lo demás y vuelve a correr esto."
fi

echo "Voy a dejar la entrada solo con llave, para $persona. ¿Ya entraste a esta VPS usando tu llave, sin contraseña?"
read -rp "Escribe SI para seguir: " resp
[ "$resp" = SI ] || fallar "No cambié nada."

export DEBIAN_FRONTEND=noninteractive
if [ -z "$otros" ]; then
  decir "Actualizando el sistema"
  apt-get update
  apt-get -y upgrade
  apt-get -y install ca-certificates curl git openssl gnupg ufw unattended-upgrades
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > "$RAIZ/etc/apt/apt.conf.d/20auto-upgrades"
else
  faltan=""
  for programa in curl git openssl gpg; do command -v "$programa" >/dev/null || faltan="$faltan ${programa/gpg/gnupg}"; done
  if [ -n "$faltan" ]; then
    # "l": avisa qué servicios convendría reiniciar, pero no los reinicia.
    export NEEDRESTART_MODE=l
    apt-get update
    # shellcheck disable=SC2086
    apt-get -y install --no-upgrade $faltan
  fi
fi

decir "Entrada solo con llave"
# El 00 va primero: SSH usa el primer valor que encuentra, y algunos proveedores
# dejan otro archivo que vuelve a encender la contraseña.
regla="$RAIZ/etc/ssh/sshd_config.d/00-tienda.conf"
mkdir -p "$RAIZ/etc/ssh/sshd_config.d"
cat > "$regla" <<'FIN'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
FIN
sshd -t || { rm -f "$regla"; fallar "SSH no aceptó el cambio. Lo deshice."; }
sshd -T | grep -qx 'passwordauthentication no' || { rm -f "$regla"; fallar "Otro archivo de SSH mantiene la contraseña encendida. Deshice el cambio."; }

if [ -z "$otros" ]; then
  decir "Cortafuegos"
  # Se abre el puerto real de SSH antes de encenderlo.
  for puerto in $(sshd -T | awk '$1 == "port" { print $2 }'); do ufw allow "$puerto/tcp"; done
  ufw default deny incoming
  ufw default allow outgoing
  ufw --force enable
fi
systemctl reload ssh

if ! swapon --show --noheadings | grep -q .; then
  decir "Memoria de respaldo (4 GB en disco)"
  fallocate -l 4G "$RAIZ/swapfile"
  chmod 600 "$RAIZ/swapfile"
  mkswap "$RAIZ/swapfile"
  swapon "$RAIZ/swapfile"
  grep -q '^/swapfile ' "$RAIZ/etc/fstab" || echo '/swapfile none swap sw 0 0' >> "$RAIZ/etc/fstab"
fi

if [ -z "$otros" ] && ! docker compose version >/dev/null 2>&1; then
  decir "Docker, desde su repositorio oficial"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
# Los registros de los servicios crecen sin fin si no se limitan.
if [ -z "$otros" ] && [ ! -e "$RAIZ/etc/docker/daemon.json" ]; then
  mkdir -p "$RAIZ/etc/docker"
  printf '{\n  "log-driver": "json-file",\n  "log-opts": { "max-size": "10m", "max-file": "3" }\n}\n' > "$RAIZ/etc/docker/daemon.json"
  systemctl restart docker
fi

decir "Listo"
[ -z "$otros" ] || echo "Quedan pendientes las actualizaciones del sistema y el cortafuegos, para cuando se retire lo anterior."
echo "NO cierres esta ventana todavía: abre otra y comprueba que puedes entrar con tu llave."
echo "Si no puedes, vuelve aquí y corre: rm $regla && systemctl reload ssh"
