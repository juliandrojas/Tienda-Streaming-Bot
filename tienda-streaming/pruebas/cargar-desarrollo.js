// ============================================================
//  CARGA LA TIENDA EN LA BASE DE DESARROLLO DE ESTE EQUIPO
//  · Base vacía: instala la tienda y pone datos inventados.
//  · Base ya cargada: solo vuelve a correr instalar.sql; no borra datos.
//  Todo o nada: si algo falla, la base queda como estaba.
//  Antes hay que correr conectar-desarrollo.ps1 una vez.
// ============================================================
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { carpetaDePostgres, prepararInstalador } from "./laboratorio.js";

const BASE = "bot-shop-streaming";
const ACCESO = join(homedir(), ".tienda-dev", "pgpass.conf");
if (!existsSync(ACCESO)) throw new Error("Falta el acceso: corre primero conectar-desarrollo.ps1");

const entorno = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("PG")));

function sql(consulta) {
  const r = spawnSync(join(carpetaDePostgres(), "psql"),
    ["-X", "-w", "-q", "-A", "-t", "-1", "-v", "ON_ERROR_STOP=1",
     "-h", "localhost", "-p", "5432", "-U", "tienda_dev", "-d", BASE, "-f", "-"],
    { env: { ...entorno, PGPASSFILE: ACCESO, PGCLIENTENCODING: "UTF8", PGCONNECT_TIMEOUT: "10",
             PGOPTIONS: "-c client_min_messages=warning" },
      input: consulta, encoding: "utf8", windowsHide: true, timeout: 90_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr.trim());
  return r.stdout.trim();
}

const leer = (...ruta) => readFileSync(join(import.meta.dirname, ...ruta), "utf8");
const instalador = prepararInstalador(leer("..", "base-de-datos", "instalar.sql"));

const [simulada, tablas] = sql(`select to_regclass('auth.users') is not null,
  (select count(*) from pg_tables where schemaname = 'public')`).split("|");

if (simulada === "t") {
  sql([leer("simular-llavero.sql"), instalador].join("\n"));
  console.log("Tienda actualizada en " + BASE + ". No se borraron datos.");
} else if (tablas === "0") {
  sql([leer("simular-supabase.sql"), leer("simular-llavero.sql"), instalador, leer("datos-inventados.sql")].join("\n"));
  console.log("Tienda cargada en " + BASE + " con datos inventados.");
} else {
  throw new Error(BASE + " tiene tablas que no puso este programa. No cambié nada.");
}
