// ============================================================
//  CAMBIAR LA CONTRASEÑA DE UN CLIENTE (la usa el panel)
//  Nombre de la función en Supabase: cambiar-clave
//  Al crearla, APAGA "Verify JWT": la sesión se revisa aquí dentro.
// ============================================================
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

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(cuerpo: unknown, status = 200) {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Solo POST" }, 405);

  try {
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Falta la sesión" }, 401);

    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = llaveDelProyecto("PUBLISHABLE");
    const maestra = llaveDelProyecto("SECRET");

    // ¿Quien llama es el administrador?
    const comoUsuario = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: esAdmin, error: e1 } = await comoUsuario.rpc("soy_admin");
    if (e1) return json({ error: e1.message }, 400);
    if (esAdmin !== true) return json({ error: "Solo el administrador puede hacer esto" }, 403);

    const { usuario_id, clave } = await req.json();
    if (!usuario_id) return json({ error: "Falta el usuario" }, 400);
    if (!clave || String(clave).length < 6) {
      return json({ error: "La contraseña debe tener al menos 6 caracteres" }, 400);
    }

    const admin = createClient(url, maestra);
    const { error: e2 } = await admin.auth.admin.updateUserById(String(usuario_id), {
      password: String(clave),
    });
    if (e2) return json({ error: e2.message }, 400);

    return json({ ok: true });
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
});
