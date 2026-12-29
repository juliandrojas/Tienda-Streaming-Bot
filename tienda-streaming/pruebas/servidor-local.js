// ============================================================
//  LA TIENDA Y EL PANEL EN ESTE EQUIPO (solo para desarrollo)
//  Imita lo justo de Supabase (sesión, consultas y archivos) sobre
//  la base bot-shop-streaming. Solo escucha en este equipo.
//  No sirve para publicar: para eso está Supabase.
//
//    npm run servidor   →  http://localhost:8787/tienda/
//                          http://localhost:8787/panel/
//
//  Personas de prueba: admin@example.com, ana@example.com y
//  beto@example.com, todas con la clave CLAVE_DE_PRUEBA.
// ============================================================
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { carpetaDePostgres, conexiones } from "./laboratorio.js";

const PUERTO = 8787;
const ORIGEN = `http://localhost:${PUERTO}`;
const BASE = "bot-shop-streaming";
const CLAVE_DE_PRUEBA = "prueba-local-123";
const CARPETA = join(homedir(), ".tienda-dev");
const ARCHIVOS = join(CARPETA, "archivos");
const ACCESO = join(CARPETA, "pgpass.conf");
const PAGINAS = join(import.meta.dirname, "..");
const LLAVE_PUBLICA = "llave-publica-de-desarrollo-local";

if (!existsSync(ACCESO)) throw new Error("Falta el acceso: corre primero conectar-desarrollo.ps1");
mkdirSync(ARCHIVOS, { recursive: true });

// ---------- base de datos ----------
const entorno = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("PG")));
const sql = conexiones(() => spawn(join(carpetaDePostgres(), "psql"),
  ["-X", "-w", "-q", "-A", "-t", "-h", "localhost", "-p", "5432", "-U", "tienda_dev", "-d", BASE, "-f", "-"],
  { env: { ...entorno, PGPASSFILE: ACCESO, PGCLIENTENCODING: "UTF8", PGCONNECT_TIMEOUT: "10" }, windowsHide: true }));

class Rechazo extends Error {
  constructor(estado, mensaje, codigo) { super(mensaje); this.estado = estado; this.codigo = codigo; }
}
const texto = v => {
  if (v === null || v === undefined) return "null";
  const t = typeof v === "object" ? JSON.stringify(v) : String(v);
  if (t.includes("\0")) throw new Rechazo(400, "Texto no válido");
  return "'" + t.replaceAll("'", "''") + "'";
};
const nombre = n => {
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Rechazo(400, "Nombre no válido: " + n);
  return '"' + n + '"';
};
const como = (persona, consulta) => sql(
  `begin;\nset local role ${persona ? "authenticated" : "anon"};\n` +
  `set local "request.jwt.claims" = ${texto(persona ? { sub: persona.id, role: "authenticated" } : { role: "anon" })};\n` +
  `${consulta};\ncommit`);

// ---------- sesión ----------
const SECRETO = randomBytes(32);
const b64 = x => Buffer.from(x).toString("base64url");
const firma = t => createHmac("sha256", SECRETO).update(t).digest("base64url");
function crearToken(datos, segundos) {
  const t = b64(JSON.stringify({ alg: "HS256", typ: "JWT" })) + "." +
    b64(JSON.stringify({ ...datos, exp: Math.floor(Date.now() / 1000) + segundos }));
  return t + "." + firma(t);
}
function leerToken(token, uso) {
  const [a, b, c] = String(token ?? "").split(".");
  if (!c || c.length !== 43 || !timingSafeEqual(Buffer.from(c), Buffer.from(firma(a + "." + b)))) return null;
  const d = JSON.parse(Buffer.from(b, "base64url"));
  return d.uso === uso && d.exp > Date.now() / 1000 ? d : null;
}
function cifrar(clave, sal = randomBytes(16).toString("hex")) {
  return sal + ":" + scryptSync(clave, sal, 32).toString("hex");
}
const claveCorrecta = (clave, guardada) => !!guardada &&
  timingSafeEqual(Buffer.from(cifrar(clave, guardada.split(":")[0])), Buffer.from(guardada));

async function usuario(donde) {
  const s = await sql(`select row_to_json(u) from auth.users u where ${donde}`);
  return s ? JSON.parse(s) : null;
}
const publico = u => ({ id: u.id, aud: "authenticated", role: "authenticated", email: u.email,
  user_metadata: u.raw_user_meta_data, app_metadata: { provider: "email" }, created_at: new Date(0).toISOString() });
const sesion = u => ({
  access_token: crearToken({ uso: "sesion", sub: u.id, role: "authenticated", email: u.email }, 3600),
  refresh_token: crearToken({ uso: "renovar", sub: u.id }, 7 * 86400),
  token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: publico(u)
});

async function autenticacion(metodo, ruta, url, cuerpo, persona) {
  if (metodo === "POST" && ruta === "signup") {
    const correo = String(cuerpo.email ?? "").trim().toLowerCase();
    if (String(cuerpo.password ?? "").length < 6) throw new Rechazo(422, "Password should be at least 6 characters");
    if (await usuario(`email = ${texto(correo)}`)) throw new Rechazo(422, "User already registered");
    await sql(`insert into auth.users (email, encrypted_password, raw_user_meta_data)
      values (${texto(correo)}, ${texto(cifrar(cuerpo.password))}, ${texto(cuerpo.data ?? {})})`);
    return sesion(await usuario(`email = ${texto(correo)}`));
  }
  if (metodo === "POST" && ruta === "token") {
    if (url.searchParams.get("grant_type") === "refresh_token") {
      const d = leerToken(cuerpo.refresh_token, "renovar");
      const u = d && await usuario(`id = ${texto(d.sub)}`);
      if (!u) throw new Rechazo(400, "Invalid Refresh Token", "refresh_token_not_found");
      return sesion(u);
    }
    const u = await usuario(`email = ${texto(String(cuerpo.email ?? "").trim().toLowerCase())}`);
    if (!u || !claveCorrecta(String(cuerpo.password ?? ""), u.encrypted_password))
      throw new Rechazo(400, "Invalid login credentials", "invalid_credentials");
    return sesion(u);
  }
  if (ruta === "logout") return null;
  if (ruta === "user" && persona) {
    if (metodo === "PUT" && cuerpo.password)
      await sql(`update auth.users set encrypted_password = ${texto(cifrar(String(cuerpo.password)))} where id = ${texto(persona.id)}`);
    return publico(await usuario(`id = ${texto(persona.id)}`));
  }
  throw new Rechazo(ruta === "user" ? 401 : 404, "No disponible en el servidor local: " + ruta);
}

// ---------- consultas (lo que usa supabase-js con .from) ----------
/* Relaciones entre tablas públicas, como las ve Supabase */
let relaciones = [];
const cargarRelaciones = async () => {
  relaciones = JSON.parse(await sql(`select coalesce(json_agg(json_build_object(
      'de', c.conrelid::regclass::text, 'a', c.confrelid::regclass::text,
      'col', x.attname, 'ref', y.attname)), '[]')
    from pg_constraint c
    join pg_attribute x on x.attrelid = c.conrelid and x.attnum = c.conkey[1]
    join pg_attribute y on y.attrelid = c.confrelid and y.attnum = c.confkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace
      and (select relnamespace from pg_class where oid = c.confrelid) = 'public'::regnamespace`));
};

/* "id,productos(nombre),pedidos!inner(x)" → árbol */
function leerSelect(t) {
  const partes = []; let nivel = 0, actual = "";
  for (const ch of t) {
    if (ch === "," && nivel === 0) { partes.push(actual); actual = ""; continue; }
    if (ch === "(") nivel++;
    if (ch === ")") nivel--;
    actual += ch;
  }
  partes.push(actual);
  return partes.map(p => p.trim()).filter(Boolean).map(p => {
    const m = p.match(/^([a-z_0-9]+)(!inner)?\((.*)\)$/s);
    return m ? { tabla: m[1], obligatoria: !!m[2], hijos: leerSelect(m[3]) } : { columna: p };
  });
}

function condicion(alias, columna, expresion) {
  const m = expresion.match(/^(not\.)?(eq|neq|gt|gte|lt|lte|like|ilike|is|in)\.(.*)$/s);
  if (!m) throw new Rechazo(400, "Filtro no disponible en el servidor local: " + expresion);
  const [, no, op, valor] = m, col = `${alias}.${nombre(columna)}`;
  let c;
  if (op === "in") {
    const lista = [...valor.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(x => x[1]?.replace(/\\(.)/g, "$1") ?? x[2]);
    c = lista.length ? `${col} in (${lista.map(texto).join(", ")})` : "false";
  } else if (op === "is") {
    if (!/^(null|true|false)$/.test(valor)) throw new Rechazo(400, "Filtro no válido");
    c = `${col} is ${valor}`;
  } else {
    const signo = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" }[op];
    c = `${col} ${signo} ${texto(/like/.test(op) ? valor.replaceAll("*", "%") : valor)}`;
  }
  return no ? `not (${c})` : c;
}

let siguiente = 0;
/* Devuelve la expresión que arma el objeto de una fila y los filtros que exige */
function armar(tabla, alias, nodos, filtros) {
  const campos = [], exige = [];
  let todo = false;
  for (const n of nodos) {
    if (n.columna === "*") { todo = true; continue; }
    if (n.columna) { campos.push(`${texto(n.columna)}, ${alias}.${nombre(n.columna)}`); continue; }
    const hacia = relaciones.filter(r => r.de === tabla && r.a === n.tabla);
    const desde = relaciones.filter(r => r.de === n.tabla && r.a === tabla);
    if (hacia.length + desde.length !== 1)
      throw new Rechazo(400, `Could not find a relationship between '${tabla}' and '${n.tabla}' in the schema cache`, "PGRST200");
    const a = "t" + (++siguiente), hijo = armar(n.tabla, a, n.hijos, []);
    const propios = filtros.filter(f => f.tabla === n.tabla).map(f => condicion(a, f.columna, f.expresion));
    const r = hacia[0] ?? desde[0];
    const une = hacia[0] ? `${a}.${nombre(r.ref)} = ${alias}.${nombre(r.col)}` : `${a}.${nombre(r.col)} = ${alias}.${nombre(r.ref)}`;
    const de = `from public.${nombre(n.tabla)} ${a} where ${[une, ...propios, ...hijo.exige].join(" and ")}`;
    campos.push(`${texto(n.tabla)}, (select ${hacia[0] ? hijo.fila : `coalesce(jsonb_agg(${hijo.fila}), '[]')`} ${de})`);
    if (n.obligatoria) exige.push(`exists (select 1 ${de})`);
  }
  const suelto = campos.length ? `jsonb_build_object(${campos.join(", ")})` : "'{}'::jsonb";
  return { fila: todo ? `(to_jsonb(${alias}) || ${suelto})` : suelto, exige };
}

async function tablas(metodo, tabla, url, cuerpo, persona, acepta) {
  const t = `public.${nombre(tabla)}`, simples = [], embebidos = [];
  for (const [k, v] of url.searchParams) {
    if (["select", "order", "limit", "offset", "columns"].includes(k)) continue;
    if (k === "or") {
      simples.push("(" + v.slice(1, -1).split(",").map(x => {
        const i = x.indexOf(".");
        return condicion("t0", x.slice(0, i), x.slice(i + 1));
      }).join(" or ") + ")");
    } else if (k.includes(".")) {
      const [otra, columna] = k.split(".");
      embebidos.push({ tabla: otra, columna, expresion: v });
    } else simples.push(condicion("t0", k, v));
  }
  const donde = lista => lista.length ? " where " + lista.join(" and ") : "";

  if (metodo === "GET") {
    const { fila, exige } = armar(tabla, "t0", leerSelect(url.searchParams.get("select") ?? "*"), embebidos);
    const orden = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map(o => {
      const [c, dir] = o.split(".");
      return `t0.${nombre(c)} ${dir === "desc" ? "desc" : "asc"}`;
    });
    const limite = parseInt(url.searchParams.get("limit"), 10);
    const filas = JSON.parse(await como(persona, `select coalesce(json_agg(q.f), '[]') from (select ${fila} as f
      from ${t} t0${donde([...simples, ...exige])}${orden.length ? " order by " + orden.join(", ") : ""}
      limit ${limite >= 0 ? limite : 1000}) q`));
    if (!acepta.includes("vnd.pgrst.object")) return filas;
    if (filas.length !== 1) throw new Rechazo(406, "JSON object requested, multiple (or no) rows returned", "PGRST116");
    return filas[0];
  }
  if (metodo === "DELETE") {
    await como(persona, `delete from ${t} t0${donde(simples)}`);
    return null;
  }
  const filas = [cuerpo].flat();
  const columnas = [...new Set(filas.flatMap(Object.keys))].map(nombre);
  if (metodo === "POST")
    await como(persona, `insert into ${t} (${columnas.join(", ")})
      select ${columnas.join(", ")} from jsonb_populate_recordset(null::${t}, ${texto(filas)})`);
  else if (metodo === "PATCH")
    await como(persona, `update ${t} t0 set ${columnas.map(c => `${c} = x.${c}`).join(", ")}
      from jsonb_populate_record(null::${t}, ${texto(cuerpo)}) x${donde(simples)}`);
  else throw new Rechazo(405, "Método no disponible");
  return null;
}

async function funciones(f, args, persona) {
  const info = await sql(`select json_build_object('conjunto', proretset, 'filas', typtype = 'c' or prorettype = 'record'::regtype,
      'vacio', prorettype = 'void'::regtype, 'tipos', (select json_object_agg(n, format_type(tipo, null))
        from unnest(proargnames[1:pronargs], proargtypes::oid[]) as a(n, tipo)))
    from pg_proc p join pg_type on pg_type.oid = prorettype
    where pronamespace = 'public'::regnamespace and proname = ${texto(f)}`);
  if (!info || info.includes("\n")) throw new Rechazo(404, `Could not find the function public.${f}`, "PGRST202");
  const { conjunto, filas, vacio, tipos } = JSON.parse(info);
  const lista = Object.entries(args).map(([k, v]) => {
    if (!tipos?.[k]) throw new Rechazo(404, `Could not find the function public.${f} with the parameter ${k}`, "PGRST202");
    const valor = Array.isArray(v) && tipos[k].endsWith("[]") ? `array[${v.map(texto).join(", ")}]` : texto(v);
    return `${nombre(k)} => ${valor}::${tipos[k]}`;
  }).join(", ");
  const llamada = `public.${nombre(f)}(${lista})`;
  if (vacio) { await como(persona, `select ${llamada}`); return null; }
  const s = await como(persona, conjunto
    ? `select coalesce(json_agg(${filas ? "x" : "x.v"}), '[]') from ${llamada} as x${filas ? "" : "(v)"}`
    : `select to_json(${llamada})`);
  return s === "" ? null : JSON.parse(s);
}

// ---------- archivos ----------
const lugar = (cubo, ruta) => join(ARCHIVOS, createHash("sha256").update(cubo + "/" + ruta).digest("hex"));
async function archivos(metodo, partes, url, pedido, crudo, persona) {
  const [modo, ...resto] = partes;
  if (metodo === "GET" && (modo === "public" || modo === "sign")) {
    const [cubo, ...r] = resto, ruta = r.join("/");
    const permitido = modo === "sign"
      ? leerToken(url.searchParams.get("token"), "archivo")?.de === cubo + "/" + ruta
      : await sql(`select public from storage.buckets where id = ${texto(cubo)}`) === "t";
    if (!permitido || !existsSync(lugar(cubo, ruta))) throw new Rechazo(404, "Object not found");
    return { archivo: readFileSync(lugar(cubo, ruta)) };
  }
  const cuerpo = () => JSON.parse(crudo.toString("utf8") || "{}");
  if (metodo === "POST" && modo === "sign") {
    const [cubo, ...r] = resto, ruta = r.join("/");
    if (await como(persona, `select count(*) from storage.objects where bucket_id = ${texto(cubo)} and name = ${texto(ruta)}`) === "0")
      throw new Rechazo(400, "Object not found");
    return { signedURL: `/object/sign/${cubo}/${ruta}?token=${crearToken({ uso: "archivo", de: cubo + "/" + ruta }, Number(cuerpo().expiresIn) || 60)}` };
  }
  if (metodo === "DELETE") {
    await como(persona, `delete from storage.objects where bucket_id = ${texto(modo)}
      and name in (${(cuerpo().prefixes ?? []).map(texto).concat("null").join(", ")})`);
    return [];
  }
  if (metodo === "POST" || metodo === "PUT") {
    const ruta = resto.join("/"), tipo = pedido.headers["content-type"] ?? "";
    let datos = crudo;
    if (tipo.startsWith("multipart/")) {
      const f = [...(await new Response(crudo, { headers: { "content-type": tipo } }).formData()).values()].find(v => typeof v !== "string");
      if (!f) throw new Rechazo(400, "Falta el archivo");
      datos = Buffer.from(await f.arrayBuffer());
    }
    await como(persona, `insert into storage.objects (bucket_id, name) values (${texto(modo)}, ${texto(ruta)})`);
    writeFileSync(lugar(modo, ruta), datos);
    return { Key: modo + "/" + ruta, path: ruta };
  }
  throw new Rechazo(404, "No disponible");
}

// ---------- páginas ----------
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png", ".webmanifest": "application/manifest+json" };
/* La tienda y el panel tal cual, cambiando solo a qué dirección se conectan */
function pagina(cual) {
  let h = readFileSync(join(PAGINAS, cual, "index.html"), "utf8");
  const cambiar = (a, b) => {
    if (h.split(a).length !== 2) throw new Error(`${cual}/index.html cambió: no encuentro ${a.slice(0, 50)}`);
    h = h.replace(a, () => b);
  };
  cambiar('"PEGA_AQUI_LA_URL_DE_TU_PROYECTO"', JSON.stringify(ORIGEN));
  cambiar('"PEGA_AQUI_LA_LLAVE_PUBLICA"', JSON.stringify(LLAVE_PUBLICA));
  cambiar(String.raw`/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL)`, "true");
  if (cual === "panel") {
    // Aquí se usa la copia que ya trae la tienda, para no depender de internet.
    cambiar('import { createClient } from "https://esm.sh/@supabase/supabase-js@2";', "const { createClient } = window.supabase;");
    const i = h.lastIndexOf('<script type="module">', h.indexOf("const { createClient } = window.supabase;"));
    h = h.slice(0, i) + '<script src="/supabase-js.js"></script>\n' + h.slice(i);
  }
  return h;
}
function copiaDeSupabase() {
  const h = readFileSync(join(PAGINAS, "tienda", "index.html"), "utf8");
  const fin = h.lastIndexOf("</script>", h.indexOf("const { createClient } = window.supabase;"));
  return h.slice(h.indexOf(">", h.lastIndexOf("<script", fin)) + 1, fin);
}

async function atender(pedido) {
  const url = new URL(pedido.url, ORIGEN), metodo = pedido.method;
  const partes = decodeURIComponent(url.pathname).split("/").filter(Boolean);
  const [zona, , ...resto] = partes;
  if (["auth", "rest", "storage", "functions"].includes(zona)) {
    const trozos = []; let total = 0;
    for await (const t of pedido) {
      if ((total += t.length) > 10 * 1024 * 1024) throw new Rechazo(413, "Demasiado grande");
      trozos.push(t);
    }
    const crudo = Buffer.concat(trozos);
    const token = (pedido.headers.authorization ?? "").replace(/^Bearer /, "");
    const d = leerToken(token, "sesion");
    if (!d && token && token !== LLAVE_PUBLICA && zona !== "auth") throw new Rechazo(401, "JWT expired", "PGRST301");
    const persona = d && { id: d.sub };
    if (zona === "storage") return archivos(metodo, resto.slice(1), url, pedido, crudo, persona);
    if (zona === "functions") return { ok: false, motivo: "Esta función no está disponible en el servidor local" };
    const cuerpo = crudo.length ? JSON.parse(crudo.toString("utf8")) : {};
    if (zona === "auth") return autenticacion(metodo, resto[0], url, cuerpo, persona);
    if (resto[0] === "rpc") return funciones(resto[1], metodo === "GET" ? Object.fromEntries(url.searchParams) : cuerpo, persona);
    return tablas(metodo, resto[0], url, cuerpo, persona, pedido.headers.accept ?? "");
  }
  if (metodo !== "GET") throw new Rechazo(405, "Método no disponible");
  if (!partes.length) return { ir: "/tienda/" };
  if (zona === "supabase-js.js") return { archivo: copiaDeSupabase(), tipo: TIPOS[".js"] };
  if (zona !== "tienda" && zona !== "panel") throw new Rechazo(404, "No existe");
  if (partes.length === 1) return url.pathname.endsWith("/") ? { archivo: pagina(zona), tipo: TIPOS[".html"] } : { ir: `/${zona}/` };
  const f = normalize(join(PAGINAS, ...partes));
  // sin sw.js: la copia guardada escondería los cambios mientras se desarrolla
  if (!f.startsWith(join(PAGINAS, zona) + sep) || partes.at(-1) === "sw.js" || !TIPOS[extname(f)] || !existsSync(f))
    throw new Rechazo(404, "No existe");
  return { archivo: readFileSync(f), tipo: TIPOS[extname(f)] };
}

// ---------- arranque ----------
await sql(`alter table auth.users add column if not exists encrypted_password text;
  update auth.users set encrypted_password = ${texto(cifrar(CLAVE_DE_PRUEBA))}
   where encrypted_password is null and email in ('admin@example.com', 'ana@example.com', 'beto@example.com');
  insert into public.reglas_registro (tipo, valor, nota) values ('dominio_ok', 'example.com', 'solo desarrollo')
  on conflict (tipo, valor) do nothing`);
await cargarRelaciones();

createServer(async (pedido, r) => {
  const responder = (estado, cuerpo, cabeceras = {}) => {
    r.writeHead(estado, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cabeceras });
    r.end(cuerpo);
  };
  try {
    // Solo este equipo y solo desde sus propias páginas
    if (pedido.headers.host !== `localhost:${PUERTO}` ||
        (pedido.headers.origin && pedido.headers.origin !== ORIGEN)) return responder(403, "Solo local");
    const s = await atender(pedido);
    if (s?.ir) return responder(302, "", { Location: s.ir });
    if (s?.archivo !== undefined) return responder(200, s.archivo, s.tipo ? { "Content-Type": s.tipo } : { "Content-Type": "image/jpeg" });
    if (s === null) return responder(204);
    responder(200, JSON.stringify(s), { "Content-Type": "application/json" });
  } catch (e) {
    const estado = e.estado ?? 400;
    console.log(`${pedido.method} ${pedido.url.split("?")[0]} → ${estado} ${e.message}`);
    if (r.headersSent) return r.end();
    responder(estado, JSON.stringify({ message: e.message, msg: e.message, code: e.codigo ?? "", error_code: e.codigo }),
      { "Content-Type": "application/json" });
  }
}).listen(PUERTO, "127.0.0.1", () => console.log(`Tienda: ${ORIGEN}/tienda/\nPanel:  ${ORIGEN}/panel/`));
