// ============================================================
//  HABLA CON EL BOT EN LA TERMINAL (solo para desarrollo)
//  Usa el código real del bot y la base de desarrollo de este
//  equipo. No usa WhatsApp ni sale a internet, y la conversación
//  se olvida al cerrar. Lo que conectes o recargues sí queda en esa
//  base, y la foto se ve en el panel de "npm run servidor".
//
//    npm run chat      (escribe "salir" para terminar)
//    foto C:\ruta\comprobante.jpg      manda esa imagen
//
//  "Mi saldo y recargas" sale si en el panel (Mi marca) enciendes
//  "Saldo y recargas por WhatsApp".
//
//  Antes: conectar-desarrollo.ps1 una vez y npm run desarrollo.
// ============================================================
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { createInterface } from "node:readline";
import { SupabaseConversationStore } from "../../bot/src/supabase-store.js";
import { createEvolutionWebhook } from "../../bot/src/webhook.js";
import { carpetaDePostgres, conexiones } from "./laboratorio.js";

const ACCESO = join(homedir(), ".tienda-dev", "pgpass.conf");
if (!existsSync(ACCESO)) throw new Error("Falta el acceso: corre primero conectar-desarrollo.ps1");

const entorno = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("PG")));
const sql = conexiones(() => spawn(join(carpetaDePostgres(), "psql"),
  ["-X", "-w", "-q", "-A", "-t", "-h", "localhost", "-p", "5432", "-U", "tienda_dev", "-d", "bot-shop-streaming", "-f", "-"],
  { env: { ...entorno, PGPASSFILE: ACCESO, PGCLIENTENCODING: "UTF8", PGCONNECT_TIMEOUT: "10" }, windowsHide: true }));

const texto = v => v === null || v === undefined ? "null" : "'" + String(v).replaceAll("'", "''") + "'";
/* La base, con los mismos permisos que tendrá el bot. */
const comoBot = consulta => sql(`begin;\nset local role service_role;\n${consulta};\ncommit`);

/* La misma carpeta y los mismos nombres que usa servidor-local.js */
const ARCHIVOS = join(homedir(), ".tienda-dev", "archivos");
const lugar = ruta => join(ARCHIVOS, createHash("sha256").update("comprobantes/" + ruta).digest("hex"));

const EVOLUTION = "http://evolution.local", SUPABASE = "http://supabase.local";
const fotos = new Map();   // id del mensaje → archivo de este equipo

async function supabase(ruta, { method, body }) {
  if (ruta.startsWith("/rest/v1/rpc/bot_")) {
    const args = Object.entries(JSON.parse(body)).map(([k, v]) => `${k} => ${texto(v)}`).join(", ");
    return comoBot(`select public.${ruta.split("/").at(-1)}(${args})`);
  }
  const de = "/storage/v1/object/comprobantes";
  if (!ruta.startsWith(de)) throw new Error("No disponible en el chat local: " + ruta);
  if (method === "DELETE") {
    for (const r of JSON.parse(body).prefixes) {
      await comoBot(`delete from storage.objects where bucket_id = 'comprobantes' and name = ${texto(r)}`);
      rmSync(lugar(r), { force: true });
    }
    return "[]";
  }
  const nombre = ruta.slice(de.length + 1);
  await comoBot(`insert into storage.objects (bucket_id, name) select 'comprobantes', ${texto(nombre)}
    where not exists (select 1 from storage.objects where bucket_id = 'comprobantes' and name = ${texto(nombre)})`);
  mkdirSync(ARCHIVOS, { recursive: true });
  writeFileSync(lugar(nombre), body);
  return "{}";
}

/* El diálogo y las tutorías quedan en memoria; la tienda usa el código real. */
let fila = { conversation: undefined, version: null };
const solicitudes = [];
const store = Object.assign(new SupabaseConversationStore({ url: SUPABASE, serviceRoleKey: "ninguna" }), {
  claimMessage: async () => true,
  releaseMessage: async () => {},
  load: async () => structuredClone(fila),
  save: async (_contacto, conversation, version) => {
    fila = { conversation: structuredClone(conversation), version: (version ?? 0) + 1 };
    return fila.version;
  },
  restore: async (_contacto, conversation) => { fila = { conversation, version: conversation ? fila.version + 1 : null }; },
  isSlotTaken: async () => false,
  saveRequest: async (_contacto, datos) => { solicitudes.push(datos); return { id: solicitudes.length }; },
  logError: async () => {}
});

/* Nada sale a internet: la base responde aquí y lo que el bot mandaría por
   WhatsApp se escribe en la pantalla. */
globalThis.fetch = async (direccion, opciones) => {
  const url = new URL(direccion);
  if (url.origin === SUPABASE) return new Response(await supabase(url.pathname, opciones));
  if (url.origin !== EVOLUTION) throw new Error("El chat local no sale a internet.");
  const mensaje = JSON.parse(opciones.body);
  if (url.pathname.includes("getBase64FromMediaMessage"))
    return Response.json({ base64: readFileSync(fotos.get(mensaje.message.key.id)).toString("base64") });
  if (mensaje.number === ADMINISTRADOR) {
    console.log("\n" + mensaje.text.replace(/^/gm, "  aviso al administrador │ "));
    return new Response("{}");
  }
  const filas = mensaje.sections?.flatMap(s => s.rows).map(r => "  [" + r.title + "]") ?? [];
  console.log("\n" + [mensaje.text ?? mensaje.description, ...filas].join("\n").replace(/^/gm, "  bot │ ") + "\n");
  return new Response("{}");
};

const SECRETO = "solo-local", ADMINISTRADOR = "administrador";
const atender = createEvolutionWebhook({
  store, loadCatalog: () => store.loadCatalog(), webhookSecret: SECRETO,
  settings: { price: "COP 45.000 por hora", shopNumber: ADMINISTRADOR },
  evolution: { baseUrl: EVOLUTION, apiKey: "ninguna", instance: "local" }
});

const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: "tú > " });
let cerrada = false;
terminal.on("close", () => { cerrada = true; });
console.log('Escribe como si fuera WhatsApp. "foto <ruta>" manda una imagen y "salir" termina.');
terminal.prompt();
for await (const linea of terminal) {
  if (linea.trim().toLowerCase() === "salir") break;
  const respuesta = { status() { return this; }, json() { return this; } };
  const id = "local-" + randomUUID();
  let message = { conversation: linea };
  const foto = linea.match(/^foto\s+"?(.+?)"?\s*$/i)?.[1];
  if (foto) {
    if (!existsSync(foto)) { console.log("  No encuentro ese archivo: " + foto); if (!cerrada) terminal.prompt(); continue; }
    fotos.set(id, foto);
    message = extname(foto).toLowerCase() === ".pdf"
      ? { documentMessage: { mimetype: "application/pdf" } } : { imageMessage: { mimetype: "image/jpeg" } };
  }
  await atender({ headers: { "x-webhook-secret": SECRETO },
    body: { data: { key: { id, remoteJid: "573000000000@s.whatsapp.net", fromMe: false },
      message } } }, respuesta);
  if (!cerrada) terminal.prompt();
}
process.exit(0);
