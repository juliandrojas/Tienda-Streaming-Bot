// ============================================================
//  LECTOR DE COMPROBANTES (extra opcional)
//  Nombre de la función en Supabase: leer-comprobante
//  Al crearla, APAGA "Verify JWT": la sesión se revisa aquí dentro.
//  Necesita el secreto ANTHROPIC_API_KEY (Edge Functions → Secrets).
//
//  Lee la foto DOS veces y solo abona si las dos lecturas coinciden y:
//   1. es un comprobante de pago
//   2. el monto es el que escribió el cliente
//   3. la fecha es la de hoy
//   4. la hora está dentro de ajustes.ventana_minutos
//   5. el pago va dirigido a ajustes.destinatario_esperado
//   6. se ve el número de referencia (es lo que impide cobrarlo dos veces)
//  Si algo no cuadra NO rechaza: lo deja en la cola manual del panel.
// ============================================================
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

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
import { createClient } from "jsr:@supabase/supabase-js@2";

const ANTHROPIC = "https://api.anthropic.com/v1/messages";
// Modelo de Anthropic que lee la foto. Los modelos se retiran con el tiempo:
// si Anthropic avisa que este se retira, crea el secreto MODELO_LECTOR con el
// nombre del modelo nuevo (Edge Functions → Secrets) y no tienes que tocar el código.
const MODELO = Deno.env.get("MODELO_LECTOR") || "claude-sonnet-5-5";
const VECES = 2;
const MARGEN_FUTURO = 5; // minutos de holgura por relojes desajustados

const PERMISOS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400"
};

// ---------- la hora de la tienda, según su zona horaria ----------
function partesEn(zona: string, cuando = new Date()) {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(cuando)) p[x.type] = x.value;
  const hora = p.hour === "24" ? "00" : p.hour;
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${hora}:${p.minute}`,
           y: +p.year, m: +p.month, d: +p.day, h: +hora, mi: +p.minute };
}

/* El instante (UTC) en que empezó el día de hoy en la zona de la tienda */
function inicioDelDia(zona: string): string {
  const ahora = new Date();
  const p = partesEn(zona, ahora);
  const comoUTC = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  const desfase = comoUTC - Math.floor(ahora.getTime() / 60000) * 60000;
  return new Date(Date.UTC(p.y, p.m - 1, p.d) - desfase).toISOString();
}

function aMinutos(hhmm: unknown): number | null {
  const t = String(hhmm ?? "").trim();
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
  if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return null;
  return h * 60 + mi;
}

function json(cuerpo: unknown, estado = 200) {
  return new Response(JSON.stringify(cuerpo), {
    status: estado,
    headers: { ...PERMISOS, "Content-Type": "application/json" }
  });
}

async function huellaDe(bytes: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function leerUnaVez(clave: string, imagen: string, tipo: string, monto: number,
                          destinatario: string, hoy: string, ahora: string,
                          pais: string, moneda: string) {
  const instruccion = `Estas mirando la captura de un comprobante de pago (transferencia bancaria o billetera digital). La tienda esta en ${pais}. Puede ser de cualquier banco o app de pagos del pais (por ejemplo Nequi, DaviPlata, Bancolombia, Bre-B, Mercado Pago, SPEI, Yape, Plin, Zelle o similares).

El cliente dice que pago ${monto} ${moneda}.
Hoy es ${hoy} y en la tienda son ahora las ${ahora} (formato 24 horas).
El pago DEBE ir dirigido a: ${destinatario}

Tu tarea es CONFIRMAR lo que dice el cliente. No adivines.

MONTO: suele ser la cifra grande del comprobante o la que aparece junto a "Valor", "Monto" o "Importe". Cuenta los ceros con muchisimo cuidado: 5.000, 50.000 y 500.000 se parecen. Si no puedes leer la cifra con total seguridad, pon null y confianza "baja". Si ves un costo o comision aparte, NO lo sumes ni lo confundas con el valor enviado.

DESTINATARIO: mira a quien se le envio el dinero (suele aparecer como "Para", "A", "Enviaste a" o "Beneficiario"). Decide si corresponde a ${destinatario}. Acepta variaciones normales del nombre: sin tildes, abreviado, con los apellidos pegados o solo nombre y apellido. Si el numero de celular o cuenta coincide, cuenta como correcto aunque el nombre este escrito distinto. Si el pago fue a otra persona, pon false. Si no logras ver a quien fue, pon false y confianza "baja".
OJO: el banco o "Entidad destino" NO es el destinatario, es solo el banco al que llego. No lo confundas con la persona.
OJO 2: "Desde" o la cuenta de origen es de QUIEN PAGA, no del destinatario.

FECHA Y HORA: leelas exactas. Para "hora_24" pasa la hora a formato 24 horas "HH:MM": 09:14 p.m. es "21:14", 12:53 pm es "12:53", 9:30 am es "09:30" y 12:15 am es "00:15". Si no se ve la hora o no la puedes leer con seguridad, pon null. No inventes la hora ni pongas la hora actual.

IDENTIFICADOR: copialo tal cual, sin espacios. Segun el banco se llama "Referencia", "No. de transaccion", "Numero de aprobacion", "Comprobante", "Folio", "Clave de rastreo", "CUS" o "ID". Si no ves ninguno, null.

Responde SOLO con este JSON, sin texto alrededor ni backticks:
{
  "es_comprobante": true o false,
  "banco": nombre del banco o app que emitio el comprobante, o null,
  "monto_visible": numero entero sin puntos, o null,
  "coincide_monto": true o false,
  "fecha_visible": "AAAA-MM-DD" o null,
  "es_de_hoy": true o false,
  "hora_visible": la hora tal cual aparece en la imagen, o null,
  "hora_24": "HH:MM" en formato 24 horas, o null si no se ve,
  "identificador": texto o null,
  "destinatario": a quien se le pago, tal cual lo ves, o null,
  "celular_destino": el numero de celular o cuenta del destinatario si aparece, o null,
  "va_al_correcto": true o false,
  "confianza": "alta" | "media" | "baja",
  "motivo": frase corta en espanol explicando tu decision
}`;

  const r = await fetch(ANTHROPIC, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": clave, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODELO, max_tokens: 500, temperature: 0,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: tipo, data: imagen } },
        { type: "text", text: instruccion }
      ] }]
    })
  });

  const cuerpo = await r.json();
  if (!r.ok) throw new Error(cuerpo?.error?.message ?? `Anthropic devolvio ${r.status}`);

  const texto = (cuerpo.content ?? [])
    .filter((c: any) => c.type === "text").map((c: any) => c.text).join("")
    .replace(/```json|```/g, "").trim();

  return JSON.parse(texto);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: PERMISOS });

  try {
    const clave = Deno.env.get("ANTHROPIC_API_KEY");
    if (!clave) return json({ ok: false, motivo: "Falta la clave de lectura (ANTHROPIC_API_KEY)" }, 500);

    const auth = req.headers.get("Authorization") ?? "";
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = llaveDelProyecto("PUBLISHABLE");
    const servicio = llaveDelProyecto("SECRET");

    const comoUsuario = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: { user } } = await comoUsuario.auth.getUser();
    if (!user) return json({ ok: false, motivo: "Entra a tu cuenta primero" }, 401);

    const body = await req.json();
    const monto = parseInt(String(body.monto ?? "").replace(/\D/g, ""), 10);
    const metodo = String(body.metodo ?? "").slice(0, 40);
    const ruta = String(body.ruta ?? "");
    const soloLeer = body.solo_leer === true;

    if (!monto) return json({ ok: false, motivo: "Falta el monto" }, 400);
    if (!ruta) return json({ ok: false, motivo: "Falta la foto" }, 400);
    if (!ruta.startsWith(user.id + "/")) return json({ ok: false, motivo: "Esa foto no es tuya" }, 403);

    const admin = createClient(url, servicio);
    const { data: esAdmin } = await admin.from("admins").select("id").eq("id", user.id).maybeSingle();

    // ---- todos los ajustes que hacen falta, de una vez ----
    const { data: aj } = await admin.from("ajustes").select("clave,valor").in("clave", [
      "tienda_abierta", "mensaje_cerrado", "modulo_lector", "tope_lecturas_dia",
      "destinatario_esperado", "ventana_minutos", "zona_horaria", "pais_nombre", "moneda_nombre"
    ]);
    const A = (c: string) => String((aj ?? []).find((a: any) => a.clave === c)?.valor ?? "").trim();

    const zona = A("zona_horaria") || "America/Bogota";
    const ahora = partesEn(zona);
    const pais = A("pais_nombre") || "Colombia";
    const moneda = A("moneda_nombre") || "pesos";

    // ---- módulo apagado = no se lee nada (no gasta créditos) ----
    const lectorEncendido = ["si", "sí", "yes", "true", "1"].includes(A("modulo_lector").toLowerCase());
    if (!lectorEncendido && !(esAdmin && soloLeer)) {
      return json({ ok: false, abonado: false, motivo: "La recarga automática está apagada en esta tienda" });
    }

    // ---- tienda cerrada = no se lee nada ni se guarda nada ----
    const abierta = (A("tienda_abierta") || "si").toLowerCase() === "si";
    if (!abierta && !(esAdmin && soloLeer)) {
      const extra = A("mensaje_cerrado");
      return json({ ok: false, abonado: false, motivo: "La tienda está cerrada" + (extra ? ". " + extra : "") });
    }

    // ---- tope de lecturas al día por cliente (el administrador no tiene tope) ----
    if (!esAdmin) {
      const topeDia = parseInt(A("tope_lecturas_dia") || "15", 10) || 15;
      const { count: intentosHoy } = await admin.from("lecturas_comprobante")
        .select("id", { count: "exact", head: true })
        .eq("usuario_id", user.id)
        .gte("creado_en", inicioDelDia(zona));

      if ((intentosHoy ?? 0) >= topeDia) {
        if (!soloLeer) {
          await admin.from("recargas").insert({
            usuario_id: user.id, monto, metodo, estado: "pendiente", automatica: false, comprobante: ruta
          });
        }
        return json({
          ok: true, abonado: false,
          motivo: "Hoy ya mandaste muchas fotos. Esta queda en revisión manual.",
          lectura: { tope_de_lecturas: true, intentos_hoy: intentosHoy ?? 0, veces: 0 }
        });
      }
      await admin.from("lecturas_comprobante").insert({ usuario_id: user.id, ruta });
    }

    const destinatario = A("destinatario_esperado");
    const sinConfigurar = destinatario === "";
    const ventana = parseInt(A("ventana_minutos"), 10);
    const ventanaMin = (ventana > 0 && ventana <= 1440) ? ventana : 45;

    const { data: archivo, error: errBajar } = await admin.storage.from("comprobantes").download(ruta);
    if (errBajar || !archivo) return json({ ok: false, motivo: "No pude abrir la foto", detalle: errBajar?.message }, 400);

    const bytes = new Uint8Array(await archivo.arrayBuffer());
    const huella = await huellaDe(bytes);

    let binario = "";
    for (let i = 0; i < bytes.length; i += 8192) binario += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const imagen = btoa(binario);
    const tipo = archivo.type && archivo.type.startsWith("image/") ? archivo.type : "image/jpeg";

    const aQuien = sinConfigurar ? "(no configurado)" : destinatario;

    // ---- las dos lecturas salen a la vez ----
    const lecturas: any[] = await Promise.all(
      Array.from({ length: VECES }, () =>
        leerUnaVez(clave, imagen, tipo, monto, aQuien, ahora.fecha, ahora.hora, pais, moneda)
          .catch((e) => ({ error: String(e) })))
    );

    const buenas = lecturas.filter(l => !l.error);
    const montos = buenas.map(l => l.monto_visible);
    const ids = buenas.map(l => (l.identificador ?? "").toString().replace(/\s/g, ""));

    const montosIguales = montos.length === VECES && new Set(montos).size === 1;
    const idsIguales = new Set(ids).size === 1;
    const identificador = idsIguales && ids[0] ? ids[0] : null;
    const referenciaLegible = (identificador ?? "").replace(/[^A-Za-z0-9]/g, "").length >= 4;
    const vaAlCorrecto = buenas.length === VECES && buenas.every(l => l.va_al_correcto === true);
    const vaAOtro = buenas.length === VECES && buenas.every(l => l.va_al_correcto === false);

    // ---- LA HORA: cuánto tiempo hace que se hizo el pago ----
    const minutosAhora = aMinutos(ahora.hora)!;
    const horasLeidas = buenas.map(l => aMinutos(l.hora_24));
    const horaLegible = horasLeidas.length === VECES && horasLeidas.every(m => m !== null);
    const horasIguales = horaLegible && new Set(horasLeidas).size === 1;

    let antiguedad: number | null = null;
    if (horasIguales) antiguedad = minutosAhora - (horasLeidas[0] as number);

    const dentroDeVentana = antiguedad !== null && antiguedad <= ventanaMin && antiguedad >= -MARGEN_FUTURO;

    const aprueba =
      !sinConfigurar &&
      buenas.length === VECES &&
      buenas.every(l => l.es_comprobante === true) &&
      buenas.every(l => l.coincide_monto === true) &&
      buenas.every(l => l.confianza === "alta") &&
      buenas.every(l => l.es_de_hoy === true) &&
      buenas.every(l => l.fecha_visible === ahora.fecha) &&
      referenciaLegible && dentroDeVentana && vaAlCorrecto && montosIguales && montos[0] === monto;

    const resumen = {
      aprueba,
      sin_destinatario_configurado: sinConfigurar,
      veces: VECES,
      coinciden: montosIguales,
      montos_leidos: montos,
      identificador,
      ids_leidos: ids,
      ids_coinciden: idsIguales,
      referencia_legible: referenciaLegible,
      va_al_correcto: vaAlCorrecto ? true : (vaAOtro ? false : null),
      destinatario_esperado: sinConfigurar ? null : destinatario,
      banco: buenas[0]?.banco ?? null,
      fecha: buenas[0]?.fecha_visible ?? null,
      fecha_de_hoy: ahora.fecha,
      hora: buenas[0]?.hora_visible ?? null,
      hora_24: buenas[0]?.hora_24 ?? null,
      hora_legible: horaLegible,
      horas_coinciden: horasIguales,
      minutos_de_antiguedad: antiguedad,
      ventana_minutos: ventanaMin,
      dentro_de_ventana: dentroDeVentana,
      hora_ahora: ahora.hora,
      destinatario: buenas[0]?.destinatario ?? null,
      celular_destino: buenas[0]?.celular_destino ?? null,
      motivos: buenas.map(l => l.motivo),
      fallos: lecturas.filter(l => l.error).map(l => l.error),
      huella: huella.slice(0, 16),
      detalle: buenas
    };

    if (soloLeer) return json({ ok: true, modo: "solo_leer", lectura: resumen });

    if (!aprueba) {
      await admin.from("recargas").insert({
        usuario_id: user.id, monto, metodo, referencia: identificador,
        estado: "pendiente", automatica: false, comprobante: ruta, lectura: resumen, huella
      });
      return json({
        ok: true, abonado: false,
        motivo: "Tu comprobante quedó en revisión. Te lo abonamos apenas lo veamos.",
        lectura: resumen
      });
    }

    /* Abona el servidor, no el cliente: la base ya no acepta que un cliente
       llame a esta función. El cliente es siempre el de la sesión comprobada. */
    const { data, error } = await admin.rpc("recarga_automatica", {
      p_usuario: user.id, p_monto: monto, p_metodo: metodo, p_referencia: identificador,
      p_comprobante: ruta, p_lectura: resumen, p_huella: huella
    });

    if (error) return json({ ok: false, abonado: false, motivo: error.message, lectura: resumen });
    return json({ ok: true, abonado: true, ...data, lectura: resumen });

  } catch (e) {
    return json({ ok: false, motivo: "Algo falló al leer el comprobante", detalle: String(e) }, 500);
  }
});
