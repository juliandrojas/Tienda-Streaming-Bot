# ============================================================
#  ACCESO A LA BASE DE DESARROLLO (solo en este equipo)
#  Crea el usuario "tienda_dev", limitado a una base local, y guarda
#  su clave (inventada aqui mismo) fuera del repositorio.
#  La clave del administrador la pide PostgreSQL: no se guarda ni se muestra.
#  Se puede correr otra vez: solo cambia la clave de tienda_dev.
# ============================================================
param(
  [string]$Base = "bot-shop-streaming",
  [string]$Administrador = "postgres",
  [int]$Puerto = 5432,
  [string]$Carpeta = (Join-Path $env:USERPROFILE ".tienda-dev"),
  [string]$Bin = "C:\Program Files\PostgreSQL\19\bin"
)
$ErrorActionPreference = "Stop"
$psql = Join-Path $Bin "psql.exe"
$rol = "tienda_dev"

$bytes = New-Object byte[] 24
$azar = [Security.Cryptography.RandomNumberGenerator]::Create()
$azar.GetBytes($bytes)
$clave = -join ($bytes | ForEach-Object { $_.ToString("x2") })

$sql = @"
do `$`$ begin
  if not exists (select from pg_roles where rolname = '$rol') then
    create role $rol;
  end if;
  -- papeles que usa la tienda; no pueden iniciar sesion
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end `$`$;
alter role $rol login nosuperuser nocreatedb nocreaterole password '$clave';
grant anon, authenticated, service_role to $rol;
grant connect, create, temporary on database "$Base" to $rol;
grant usage, create on schema public to $rol;
grant select on all tables in schema public to $rol;
"@

New-Item -ItemType Directory -Force $Carpeta | Out-Null
$temporal = Join-Path $Carpeta "preparar.sql"
try {
  [IO.File]::WriteAllText($temporal, $sql)
  Write-Host "Escribe la clave de '$Administrador' de PostgreSQL (no se vera mientras escribes)."
  & $psql -X -q -1 -v ON_ERROR_STOP=1 -h localhost -p $Puerto -U $Administrador -d $Base -f $temporal
  if ($LASTEXITCODE -ne 0) { Write-Host "No se pudo. No se cambio nada."; exit 1 }
} finally {
  Remove-Item $temporal -Force -ErrorAction SilentlyContinue
}

$archivo = Join-Path $Carpeta "pgpass.conf"
[IO.File]::WriteAllText($archivo, "localhost:${Puerto}:${Base}:${rol}:${clave}`n")

$env:PGPASSWORD = $null
$env:PGPASSFILE = $archivo
$quien = & $psql -X -w -A -t -h localhost -p $Puerto -U $rol -d $Base -c "select current_user"
if ($quien -ne $rol) { Write-Host "El usuario se creo, pero no pude entrar con el."; exit 1 }
Write-Host "Listo: $rol ya puede entrar a $Base."
