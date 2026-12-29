// ============================================================
//  REENVIADOR DE CORREOS → BUZÓN DE CÓDIGOS (extra opcional)
//  Este archivo NO va en Supabase: es un "Email Worker" de Cloudflare.
//  Recibe cada correo que llega a tu dominio y se lo pasa a la
//  función entro-correo de tu Supabase.
//
//  Variables que necesita el Worker (en su configuración):
//    DIRECCION_BUZON = https://TU-PROYECTO.supabase.co/functions/v1/entro-correo
//    LLAVE_BUZON     = la misma llave que guardaste en el panel
//                      (Mi marca → Funciones extra → Buzón de códigos)
// ============================================================
export default {
  async email(message, env, ctx) {
    const crudo = await new Response(message.raw).text();
    const r = await fetch(env.DIRECCION_BUZON, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-llave": env.LLAVE_BUZON },
      body: JSON.stringify({ crudo, para: message.to, de: message.from })
    });
    if (!r.ok) {
      console.log("El buzón respondió " + r.status + ": " + (await r.text()).slice(0, 300));
    }
  }
};
