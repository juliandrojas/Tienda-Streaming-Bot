// ============================================================
//  BUZÓN DE CÓDIGOS (extra opcional)
//  Nombre de la función en Supabase: entro-correo
//  Al crearla, APAGA "Verify JWT": se protege con una llave propia
//  (ajustes.llave_buzon_correo) que manda tu reenviador de correo.
//
//  Recibe los correos que llegan a las cuentas de streaming (por
//  ejemplo, con Cloudflare Email Routing + un Worker), saca el código
//  o el enlace y lo guarda para que el cliente lo vea en "Mis códigos".
// ============================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { createClient } from "jsr:@supabase/supabase-js@2";

// Las llaves de tu proyecto. Supabase las pone solas dentro de la función.
// Los proyectos nuevos traen las llaves nuevas (publishable / secret) y los
// viejos traen anon / service_role: aquí sirven las dos.
function llaveDelProyecto(tipo: "PUBLISHABLE" | "SECRET"): string {
  try {
    const dic = JSON.parse(Deno.env.get("SUPABASE_" + tipo + "_KEYS") || "{}");
    const v = dic["default"] || Object.values(dic)[0];
    if (v) return String(v);
  } catch (_) { /* sigue con la vieja */ }
  return Deno.env.get(tipo === "PUBLISHABLE" ? "SUPABASE_ANON_KEY" : "SUPABASE_SERVICE_ROLE_KEY") || "";
}

const PERMISOS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-llave",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function json(cuerpo: unknown, estado = 200) {
  return new Response(JSON.stringify(cuerpo), {
    status: estado,
    headers: { ...PERMISOS, "Content-Type": "application/json" }
  });
}

function limpiar(html: string) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&([a-z])(?:acute|grave|circ|uml|tilde|cedil|ring|slash);/gi, "$1")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[ \t ]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const DIGITOS = "((?:\\d[ .\\u00b7-]{0,3}){4,8})";
const PISTAS = [
  new RegExp("c[oó]digo\\s+(?:de\\s+)?(?:acceso|verificaci[oó]n|seguridad|temporal)?[^0-9]{0,40}" + DIGITOS, "i"),
  new RegExp("(?:verification|access|security|one[- ]time)\\s+(?:code|passcode)[^0-9]{0,40}" + DIGITOS, "i"),
  new RegExp("c[oó]digo[^0-9]{0,30}" + DIGITOS, "i"),
  new RegExp("(?:c[oó]digo|code|passcode)[\\s\\S]{0,200}?^\\s*" + DIGITOS + "\\s*$", "im"),
  new RegExp(DIGITOS + "[^\\n]{0,40}\\b(?:es tu c[oó]digo|is your code)", "i")
];

function sacarCodigo(texto: string) {
  for (const p of PISTAS) {
    const m = texto.match(p);
    if (!m) continue;
    const solo = (m[1] || "").replace(/\D/g, "");
    if (solo.length >= 4 && solo.length <= 8) return solo;
  }
  return null;
}

const SITIOS = ["netflix.com", "disneyplus.com", "dssott.com"];

/* Se mira a qué página lleva de verdad, no si el nombre aparece en el texto:
   "https://malo.com/netflix.com" y "https://netflix.com@malo.com" no pasan. */
function enlaceSeguro(crudo: string) {
  try {
    const u = new URL(crudo.replace(/&amp;/gi, "&"));
    if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
    if (!SITIOS.some(s => u.hostname === s || u.hostname.endsWith("." + s))) return null;
    return /(travel|verify|update|household|hogar|confirm|code|primary-location)/i.test(u.pathname + u.search)
      ? u.href : null;
  } catch { return null; }
}

function sacarEnlace(texto: string, html: string) {
  const fuente = String(html || "") + "\n" + texto;
  for (const m of fuente.matchAll(/https:\/\/[^\s"'<>)]+/gi)) {
    const bueno = enlaceSeguro(m[0]);
    if (bueno) return bueno;
  }
  return null;
}

function plataformaDe(de: string, asunto: string) {
  const t = ((de || "") + " " + (asunto || "")).toLowerCase();
  if (t.includes("netflix")) return "Netflix";
  if (t.includes("disney")) return "Disney+";
  if (t.includes("hbo") || t.includes("max")) return "HBO Max";
  if (t.includes("prime") || t.includes("amazon")) return "Prime Video";
  if (t.includes("crunchyroll")) return "Crunchyroll";
  if (t.includes("spotify")) return "Spotify";
  return null;
}

/* ---------- abrir un correo tal como llega ---------- */
function utf8(bytes: Uint8Array) { return new TextDecoder("utf-8").decode(bytes); }

function deBinarioABytes(s: string) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

function decodeQP(s: string) {
  const sinCortes = s.replace(/=\r?\n/g, "");
  const binario = sinCortes.replace(/=([0-9A-Fa-f]{2})/g,
    (_: string, h: string) => String.fromCharCode(parseInt(h, 16)));
  return utf8(deBinarioABytes(binario));
}

function decodeB64(s: string) {
  try { return utf8(deBinarioABytes(atob(s.replace(/\s+/g, "")))); }
  catch { return ""; }
}

/* Asuntos tipo =?UTF-8?B?...?= o =?UTF-8?Q?...?= */
function decodeAsunto(s: string) {
  return String(s || "").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (_: string, _cs: string, tipo: string, dato: string) => tipo.toUpperCase() === "B"
      ? decodeB64(dato)
      : decodeQP(dato.replace(/_/g, " ")));
}

function partirCabeceras(bloque: string) {
  const corte = bloque.search(/\r?\n\r?\n/);
  if (corte < 0) return { cab: bloque, cuerpo: "" };
  const salto = (bloque.slice(corte).match(/^\r?\n\r?\n/) as RegExpMatchArray)[0].length;
  return { cab: bloque.slice(0, corte), cuerpo: bloque.slice(corte + salto) };
}

function cabecera(cab: string, nombre: string) {
  const re = new RegExp("^" + nombre + ":[ \\t]*([\\s\\S]*?)(?=\\r?\\n[^ \\t]|$)", "im");
  const m = cab.match(re);
  return m ? m[1].replace(/\r?\n[ \t]+/g, " ").trim() : "";
}

function decodificarCuerpo(cab: string, cuerpo: string) {
  const enc = cabecera(cab, "Content-Transfer-Encoding").toLowerCase();
  if (enc.includes("quoted-printable")) return decodeQP(cuerpo);
  if (enc.includes("base64")) return decodeB64(cuerpo);
  return cuerpo;
}

function leerCrudo(crudo: string) {
  const texto = String(crudo || "");
  const { cab, cuerpo } = partirCabeceras(texto);

  const salida = {
    para: cabecera(cab, "Delivered-To") || cabecera(cab, "To"),
    de: cabecera(cab, "From"),
    asunto: decodeAsunto(cabecera(cab, "Subject")),
    html: "",
    texto: ""
  };

  const tipo = cabecera(cab, "Content-Type");
  const mb = tipo.match(/boundary="?([^";\s]+)"?/i);

  if (!mb) {
    const cont = decodificarCuerpo(cab, cuerpo);
    if (/text\/html/i.test(tipo)) salida.html = cont; else salida.texto = cont;
    return salida;
  }

  /* Recorre todas las partes, incluidas las anidadas */
  const trozos = texto.split(/--[A-Za-z0-9'()+_,.\/:=?-]{8,}/);
  for (const t of trozos) {
    if (!/content-type:/i.test(t)) continue;
    const p = partirCabeceras(t.replace(/^\r?\n/, ""));
    const ct = cabecera(p.cab, "Content-Type");
    if (/multipart\//i.test(ct)) continue;
    const cont = decodificarCuerpo(p.cab, p.cuerpo);
    if (/text\/html/i.test(ct) && !salida.html) salida.html = cont;
    else if (/text\/plain/i.test(ct) && !salida.texto) salida.texto = cont;
  }
  return salida;
}

function soloCorreo(v: string) {
  const m = String(v || "").match(/[^\s<>",]+@[^\s<>",]+/);
  return m ? m[0].toLowerCase().trim() : "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: PERMISOS });

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const servicio = llaveDelProyecto("SECRET");
    const admin = createClient(url, servicio);

    const body = await req.json().catch(() => ({}));
    const llaveTraida = String(req.headers.get("x-llave") ?? body.llave ?? "");

    const { data: aj } = await admin.from("ajustes").select("clave,valor")
      .in("clave", ["llave_buzon_correo", "modulo_buzon"]);
    const A = (c: string) => String((aj ?? []).find((a: any) => a.clave === c)?.valor ?? "").trim();

    if (!["si", "sí", "yes", "true", "1"].includes(A("modulo_buzon").toLowerCase())) {
      return json({ ok: false, motivo: "El buzón de códigos está apagado en esta tienda" }, 403);
    }
    const llaveBuena = A("llave_buzon_correo");
    if (!llaveBuena || llaveTraida !== llaveBuena) {
      return json({ ok: false, motivo: "Llave incorrecta" }, 401);
    }

    const crudoEntero = body.crudo ? String(body.crudo) : "";
    const leido = crudoEntero ? leerCrudo(crudoEntero) : null;

    const para = soloCorreo(leido?.para ?? body.para ?? body.to ?? "");
    if (!para) return json({ ok: false, motivo: "Falta a quién iba el correo" }, 400);

    const de = soloCorreo(leido?.de ?? body.de ?? body.from ?? "");
    const asunto = String(leido?.asunto ?? body.asunto ?? body.subject ?? "").slice(0, 300);
    const html = String(leido?.html ?? body.html ?? "");
    const plano = String(leido?.texto ?? body.texto ?? body.text ?? "");

    const texto = plano.trim() ? limpiar(plano) : limpiar(html);
    const codigo = sacarCodigo(texto);
    const enlace = sacarEnlace(texto, html);

    const { error } = await admin.from("correos_entrantes").insert({
      para_correo: para,
      de_correo: de || null,
      asunto: asunto || null,
      codigo,
      enlace,
      cuerpo: texto.slice(0, 4000),
      html: html ? html.slice(0, 120000) : null,
      crudo: crudoEntero ? crudoEntero.slice(0, 200000) : null,
      plataforma: plataformaDe(de, asunto)
    });

    if (error) return json({ ok: false, motivo: error.message }, 500);
    return json({ ok: true, para, codigo, enlace: enlace ? true : false });

  } catch (e) {
    return json({ ok: false, motivo: "Fallo al guardar el correo", detalle: String(e) }, 500);
  }
});
