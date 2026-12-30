// ============================================================
//  HABLA CON EL BOT EN LA TERMINAL (solo para desarrollo)
//  Usa el código real del bot y el catálogo de la base de
//  desarrollo de este equipo. No usa WhatsApp ni sale a internet,
//  y la conversación se olvida al cerrar.
//
//    npm run chat      (escribe "salir" para terminar)
//
//  Antes: conectar-desarrollo.ps1 una vez y npm run desarrollo.
// ============================================================
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createEvolutionWebhook } from "../../bot/src/webhook.js";
import { carpetaDePostgres, conexiones } from "./laboratorio.js";

const ACCESO = join(homedir(), ".tienda-dev", "pgpass.conf");
if (!existsSync(ACCESO)) throw new Error("Falta el acceso: corre primero conectar-desarrollo.ps1");

const entorno = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("PG")));
const sql = conexiones(() => spawn(join(carpetaDePostgres(), "psql"),
  ["-X", "-w", "-q", "-A", "-t", "-h", "localhost", "-p", "5432", "-U", "tienda_dev", "-d", "bot-shop-streaming", "-f", "-"],
  { env: { ...entorno, PGPASSFILE: ACCESO, PGCLIENTENCODING: "UTF8", PGCONNECT_TIMEOUT: "10" }, windowsHide: true }));

/* El catálogo, con los mismos permisos que tendrá el bot y sin poder escribir. */
const loadCatalog = async () => JSON.parse(await sql(
  "begin read only;\nset local role service_role;\nselect public.bot_catalogo();\ncommit"));

/* Lo que el bot guardaría en Supabase, aquí en memoria. */
let fila = { conversation: undefined, version: null };
const solicitudes = [];
const store = {
  claimMessage: async () => true,
  releaseMessage: async () => {},
  load: async () => structuredClone(fila),
  save: async (_contacto, conversation, version) => {
    fila = { conversation: structuredClone(conversation), version: (version ?? 0) + 1 };
    return fila.version;
  },
  restore: async (_contacto, conversation) => { fila = { conversation, version: conversation ? fila.version + 1 : null }; },
  isSlotTaken: async () => false,
  saveRequest: async (_contacto, datos) => { solicitudes.push(datos); return { id: solicitudes.length }; }
};

/* Lo que el bot mandaría por WhatsApp se escribe en la pantalla. */
globalThis.fetch = async (_url, opciones) => {
  const mensaje = JSON.parse(opciones.body);
  const filas = mensaje.sections?.flatMap(s => s.rows).map(r => "  [" + r.title + "]") ?? [];
  console.log("\n" + [mensaje.text ?? mensaje.description, ...filas].join("\n").replace(/^/gm, "  bot │ ") + "\n");
  return new Response("{}");
};

const SECRETO = "solo-local";
const atender = createEvolutionWebhook({
  store, loadCatalog, webhookSecret: SECRETO,
  settings: { price: "COP 45.000 por hora" },
  evolution: { baseUrl: "http://localhost", apiKey: "ninguna", instance: "local" }
});

const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: "tú > " });
let cerrada = false;
terminal.on("close", () => { cerrada = true; });
console.log('Escribe como si fuera WhatsApp ("salir" para terminar).');
terminal.prompt();
for await (const linea of terminal) {
  if (linea.trim().toLowerCase() === "salir") break;
  const respuesta = { status() { return this; }, json() { return this; } };
  await atender({ headers: { "x-webhook-secret": SECRETO },
    body: { data: { key: { id: String(Date.now()), remoteJid: "573000000000@s.whatsapp.net", fromMe: false },
      message: { conversation: linea } } } }, respuesta);
  if (!cerrada) terminal.prompt();
}
process.exit(0);
