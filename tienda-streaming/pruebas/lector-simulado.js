// Ejecuta las funciones de Supabase (el lector y el buzón) tal cual, contra el
// laboratorio. Solo se simulan la IA, la sesión y la foto: nada sale a internet.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";

const codigoDe = funcion => stripTypeScriptTypes(readFileSync(
  join(import.meta.dirname, "..", "funciones", funcion, "index.ts"), "utf8").replace(/^import .*$/gm, ""));
const LECTOR = codigoDe("leer-comprobante");
const BUZON = codigoDe("entro-correo");

/* Enciende una función y devuelve lo que atiende sus llamadas */
function encender(codigo, createClient, fetch) {
  let atender;
  const Deno = {
    env: { get: k => ({ ANTHROPIC_API_KEY: "falsa", SUPABASE_URL: "http://laboratorio",
      SUPABASE_ANON_KEY: "publica", SUPABASE_SERVICE_ROLE_KEY: "servidor" })[k] },
    serve: f => { atender = f; }
  };
  new Function("Deno", "createClient", "fetch", codigo)(Deno, createClient, fetch);
  return atender;
}

const literal = v => v == null ? "null"
  : typeof v === "number" ? String(v)
  : "'" + (typeof v === "object" ? JSON.stringify(v) : String(v)).replaceAll("'", "''") + "'";

/* Lo justo de supabase-js para lo que usa el lector */
function clienteFalso(correr, persona, foto) {
  const respuesta = (consulta, convertir) => correr(consulta)
    .then(s => ({ error: null, ...convertir(s) }), e => ({ data: null, error: { message: e.message } }));
  return {
    auth: { getUser: async () => ({ data: { user: persona } }) },
    storage: { from: () => ({ download: async () => ({ data: new Blob([foto], { type: "image/jpeg" }), error: null }) }) },
    rpc: (nombre, args) => respuesta(
      `select ${nombre}(${Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(", ")})`,
      s => ({ data: JSON.parse(s) })),
    from(tabla) {
      const filtros = [];
      let contar = false;
      const q = {
        select(_, o) { contar = !!o?.count; return q; },
        eq(c, v) { filtros.push(`${c} = ${literal(v)}`); return q; },
        gte(c, v) { filtros.push(`${c} >= ${literal(v)}`); return q; },
        in(c, vs) { filtros.push(`${c} in (${vs.map(literal).join(", ")})`); return q; },
        insert: fila => respuesta(
          `insert into ${tabla} (${Object.keys(fila).join(", ")}) values (${Object.values(fila).map(literal).join(", ")})`,
          () => ({ data: null })),
        maybeSingle: () => q.then(r => ({ ...r, data: r.data?.[0] ?? null })),
        then: (ok, mal) => respuesta(
          `select ${contar ? "to_json(count(*))" : "coalesce(json_agg(x), '[]')"} from ${tabla} x
            where ${filtros.join(" and ") || "true"}`,
          s => contar ? { count: JSON.parse(s) } : { data: JSON.parse(s) }).then(ok, mal)
      };
      return q;
    }
  };
}

/** Lo que "leería" la IA en un comprobante correcto, hecho ahora mismo. */
export function comprobanteBueno(monto, cambios = {}) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return {
    es_comprobante: true, banco: "Banco Demo", monto_visible: monto, coincide_monto: true,
    fecha_visible: `${p.year}-${p.month}-${p.day}`, es_de_hoy: true, hora_24: `${p.hour}:${p.minute}`,
    identificador: "REF-1", destinatario: "Tienda Demo", va_al_correcto: true, confianza: "alta",
    motivo: "simulado", ...cambios
  };
}

/** La persona sube una foto y la tienda llama al lector. */
export async function usarLector(t, persona, { monto, foto = "foto-1", lee = comprobanteBueno(monto), cuerpo = {} }) {
  const createClient = (_url, llave) => clienteFalso(
    llave === "servidor" ? t.servidor : consulta => t.como(persona, consulta), persona, foto);
  const fetch = async () => Response.json({ content: [{ type: "text", text: JSON.stringify(lee) }] });
  const atender = encender(LECTOR, createClient, fetch);

  const r = await atender(new Request("http://laboratorio/leer-comprobante", {
    method: "POST", headers: { Authorization: "Bearer falso" },
    body: JSON.stringify({ monto, metodo: "Nequi", ruta: persona.id + "/foto.jpg", ...cuerpo })
  }));
  return r.json();
}

/** Llega un correo al buzón de códigos. */
export async function llegaCorreo(t, llave, correo) {
  const atender = encender(BUZON, () => clienteFalso(t.servidor), null);
  const r = await atender(new Request("http://laboratorio/entro-correo", {
    method: "POST", headers: { "x-llave": llave }, body: JSON.stringify(correo)
  }));
  return r.json();
}
