// Conectar el WhatsApp de un cliente y pedir recargas por el bot.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const TEL_ANA = "573000000001@s.whatsapp.net";
const TEL_BETO = "573000000002@s.whatsapp.net";
const TEL_OTRO = "573000000003@s.whatsapp.net";
const v = x => x === null || x === undefined ? "null" : "'" + String(x).replaceAll("'", "''") + "'";
const huella = x => createHash("sha256").update(x).digest("hex");

/** Una tienda con la conexión de WhatsApp encendida y atajos para lo que hace el bot. */
async function tienda() {
  const t = await tiendaConDatos();
  await t.como(admin, `select guardar_ajustes('{"modulo_whatsapp":"si","pagos":[
    {"nombre":"Nequi","dato":"3000000000","titular":"Tienda Demo","para":"local"},
    {"nombre":"Binance","dato":"999","para":"exterior"}]}')`);
  const bot = async (f, ...args) => JSON.parse(await t.servidor(`select ${f}(${args.map(v).join(", ")})`));
  const codigo = async persona => JSON.parse(await t.como(persona, "select crear_codigo_whatsapp()")).codigo;
  return Object.assign(t, {
    codigo, bot,
    revisar: async (tel, c, mensaje = randomUUID()) => (await bot("bot_revisar_codigo", tel, c, mensaje)).estado,
    confirmar: async (tel, acepta = true, mensaje = randomUUID()) => (await bot("bot_conectar", tel, acepta, mensaje)).estado,
    async conectar(persona, tel) {
      assert.equal(await this.revisar(tel, await codigo(persona)), "ok");
      assert.equal(await this.confirmar(tel), "conectado");
    },
    pedir: (tel, persona, { mensaje = randomUUID(), monto = 20000, foto = randomUUID(), referencia = null, de = persona } = {}) =>
      bot("bot_pedir_recarga", tel, mensaje, monto, "Nequi", referencia, `${de.id}/whatsapp-1.jpg`, huella(foto)),
    cuantas: async () => Number(await t.directo("select count(*) from recargas"))
  });
}

describe("conectar WhatsApp", { concurrency: 3 }, () => {
  test("el código de la propia cuenta conecta ese WhatsApp después de confirmar", async () => {
    const t = await tienda();
    const c = await t.codigo(ana);
    assert.match(c, /^\d{8}$/);
    assert.equal(await t.directo(`select count(*) from codigos_whatsapp where huella like '%${c}%'`), "0", "no se guarda legible");
    assert.deepEqual(await t.bot("bot_revisar_codigo", TEL_ANA, c, "M1"),
      { estado: "ok", nombre: "Ana de prueba", correo: "a•••@example.com" });
    assert.equal((await t.bot("bot_mi_cuenta", TEL_ANA)).estado, "sin_conectar", "sin confirmar no hay conexión");
    assert.equal(await t.confirmar(TEL_ANA), "conectado");
    assert.equal((await t.bot("bot_mi_cuenta", TEL_ANA)).cliente, ana.id);
    const mio = JSON.parse(await t.como(ana, "select mi_whatsapp()"));
    assert.deepEqual([mio.conectado, mio.termina_en], [true, "0001"]);
    assert.equal(JSON.parse(await t.como(beto, "select mi_whatsapp()")).conectado, false);
  });

  test("rechaza el código vencido, el usado, el inventado y el que ya apartó otro WhatsApp", async () => {
    const t = await tienda();
    const vencido = await t.codigo(ana);
    await t.directo("update codigos_whatsapp set vence_en = now() - interval '1 second'");
    assert.equal(await t.revisar(TEL_ANA, vencido), "malo");

    const viejo = await t.codigo(ana), c = await t.codigo(ana);
    if (viejo !== c) assert.equal(await t.revisar(TEL_ANA, viejo), "malo", "pedir otro anula el anterior");
    assert.equal(await t.revisar(TEL_ANA, c), "ok");
    assert.equal(await t.revisar(TEL_OTRO, c), "malo", "ya lo apartó otro WhatsApp");
    assert.equal(await t.confirmar(TEL_OTRO), "vencido");
    assert.equal(await t.confirmar(TEL_ANA), "conectado");
    assert.equal(await t.revisar(TEL_OTRO, c), "malo", "sirve una sola vez");
    assert.equal(await t.revisar(TEL_OTRO, null), "malo");
  });

  test("si vence entre escribirlo y confirmar, no conecta", async () => {
    const t = await tienda();
    await t.revisar(TEL_ANA, await t.codigo(ana));
    await t.directo("update codigos_whatsapp set vence_en = now() - interval '1 second'");
    assert.equal(await t.confirmar(TEL_ANA), "vencido");
  });

  test("decir que no gasta el código, y confirmar sin código no hace nada", async () => {
    const t = await tienda();
    const c = await t.codigo(ana);
    await t.revisar(TEL_BETO, c);
    assert.equal(await t.confirmar(TEL_BETO, false), "descartado");
    assert.equal(await t.revisar(TEL_BETO, c), "malo");
    assert.equal(await t.confirmar(TEL_BETO), "vencido");
    assert.equal(await t.directo("select count(*) from vinculos_whatsapp"), "0");
  });

  test("si escribe dos códigos, confirma la última cuenta que vio", async () => {
    const t = await tienda();
    const [a, b] = [await t.codigo(ana), await t.codigo(beto)];
    await t.revisar(TEL_BETO, a);
    await t.revisar(TEL_BETO, b);
    assert.equal(await t.confirmar(TEL_BETO), "conectado");
    assert.equal((await t.bot("bot_mi_cuenta", TEL_BETO)).cliente, beto.id);
  });

  test("un WhatsApp por cuenta y una cuenta por WhatsApp, hasta desconectarlo", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    await assert.rejects(t.codigo(ana), /ya tiene un WhatsApp conectado/);
    assert.equal(await t.revisar(TEL_ANA, await t.codigo(beto)), "ya_conectado");
    assert.equal(await t.confirmar(TEL_ANA), "ya_conectado");

    await t.como(beto, "select desconectar_mi_whatsapp()");
    assert.equal((await t.bot("bot_mi_cuenta", TEL_ANA)).cliente, ana.id, "nadie desconecta a otro");
    await t.como(ana, "select desconectar_mi_whatsapp()");
    assert.deepEqual(Object.keys(await t.bot("bot_mi_cuenta", TEL_ANA)).sort(), ["estado", "url"]);
    assert.equal((await t.pedir(TEL_ANA, ana)).estado, "sin_conectar");
    await t.conectar(beto, TEL_ANA);
  });

  test("tras 5 códigos malos en una hora hay que esperar, aunque lleguen juntos", async () => {
    const t = await tienda();
    const c = await t.codigo(ana);
    const malos = await Promise.all(Array.from({ length: 8 }, (_, i) => t.revisar(TEL_OTRO, "x" + i)));
    assert.deepEqual(malos.sort(), [...Array(3).fill("espera"), ...Array(5).fill("malo")]);
    assert.equal(await t.revisar(TEL_OTRO, c), "espera", "ni con el bueno");
    assert.equal(await t.revisar(TEL_ANA, c), "ok", "a los demás no les afecta");
    await t.directo("update intentos_codigo_whatsapp set creado_en = now() - interval '61 minutes'");
    assert.equal(await t.revisar(TEL_OTRO, "x"), "malo");
  });

  test("si WhatsApp repite un mensaje, el resultado es el mismo", async () => {
    const t = await tienda();
    for (let i = 0; i < 6; i++) assert.equal(await t.revisar(TEL_ANA, "00", "MALO"), "malo");
    assert.equal(await t.directo("select count(*) from intentos_codigo_whatsapp"), "1");
    const c = await t.codigo(ana);
    for (let i = 0; i < 2; i++) assert.equal(await t.revisar(TEL_ANA, c, "M1"), "ok");
    for (let i = 0; i < 2; i++) assert.equal(await t.confirmar(TEL_ANA, true, "M2"), "conectado");
  });

  test("apagado, no da códigos ni atiende", async () => {
    const t = await tienda();
    const c = await t.codigo(beto);
    await t.conectar(ana, TEL_ANA);
    await t.como(admin, `select guardar_ajustes('{"modulo_whatsapp":"no"}')`);
    await assert.rejects(t.codigo(beto), /apagada/);
    assert.equal(await t.revisar(TEL_BETO, c), "apagado");
    assert.equal((await t.bot("bot_mi_cuenta", TEL_ANA)).estado, "apagado");
    assert.equal((await t.pedir(TEL_ANA, ana)).estado, "apagado");
  });

  test("nadie más que el servidor usa las funciones del bot ni ve estas tablas", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    for (const consulta of [`select bot_mi_cuenta('${TEL_ANA}')`, `select bot_revisar_codigo('x','1','m')`,
      `select bot_conectar('x', true, 'm')`, `select bot_pedir_recarga('${TEL_ANA}','m',20000,'','','','')`,
      "select * from vinculos_whatsapp", "select * from codigos_whatsapp", "select * from intentos_codigo_whatsapp"]) {
      await assert.rejects(t.sinSesion(consulta), /permission denied/, consulta);
      for (const p of [ana, admin]) await assert.rejects(t.como(p, consulta), /permission denied/, consulta);
    }
    await assert.rejects(t.sinSesion("select crear_codigo_whatsapp()"), /permission denied/);
  });
});

describe("recargas por el bot", { concurrency: 3 }, () => {
  test("queda pendiente, no cambia el saldo, y aprobarla lo sube una sola vez", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    const r = await t.pedir(TEL_ANA, ana, { referencia: "M-123456" });
    assert.deepEqual([r.estado, r.nueva], ["pendiente", true]);
    assert.equal(await t.saldo(ana), 0);
    assert.equal(await t.directo("select estado || automatica || (lectura is null) from recargas"), "pendientefalsetrue");

    await assert.rejects(t.como(ana, `select aprobar_recarga(${r.id})`), /Solo el administrador/);
    await t.como(admin, `select aprobar_recarga(${r.id})`);
    await assert.rejects(t.como(admin, `select aprobar_recarga(${r.id})`), /ya fue procesada/);
    await assert.rejects(t.como(admin, `select rechazar_recarga(${r.id})`), /ya fue procesada/);
    assert.deepEqual([await t.saldo(ana), await t.saldo(beto)], [20000, 0]);
    const cuenta = await t.bot("bot_mi_cuenta", TEL_ANA);
    assert.deepEqual([cuenta.saldo, cuenta.recargas[0].estado], [20000, "aprobada"]);
  });

  test("ni con el lector encendido y el permiso dado se abona sola", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    await t.como(admin, `select guardar_ajustes('{"modulo_lector":"si","destinatario_esperado":"Tienda Demo"}')`);
    await t.como(admin, `select permitir_recarga_auto('${ana.id}', true)`);
    await t.pedir(TEL_ANA, ana, { referencia: "REAL-9999" });
    assert.equal(await t.saldo(ana), 0);
  });

  test("el mismo mensaje no crea otra recarga, tampoco si llega a la vez", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    const r = await Promise.all(Array.from({ length: 6 }, () => t.pedir(TEL_ANA, ana, { mensaje: "SI-1", foto: "a" })));
    assert.equal(new Set(r.map(x => x.id)).size, 1);
    assert.equal(r.filter(x => x.nueva).length, 1);
    assert.equal(await t.cuantas(), 1);
  });

  test("una foto ya enviada se rechaza, venga de quien venga", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    await t.conectar(beto, TEL_BETO);
    const r = await t.pedir(TEL_ANA, ana, { foto: "misma" });
    assert.equal((await t.pedir(TEL_ANA, ana, { foto: "misma" })).estado, "ya_pendiente");
    assert.equal((await t.pedir(TEL_BETO, beto, { foto: "misma" })).estado, "repetida");
    await t.como(admin, `select aprobar_recarga(${r.id})`);
    assert.equal((await t.pedir(TEL_ANA, ana, { foto: "misma" })).estado, "repetida");
    await t.como(admin, `select revertir_recarga(${r.id})`);
    assert.equal((await t.pedir(TEL_ANA, ana, { foto: "misma" })).estado, "repetida", "revertida tampoco");
    assert.equal(await t.cuantas(), 1);

    const otra = await t.pedir(TEL_ANA, ana, { foto: "borrosa" });
    await t.como(admin, `select rechazar_recarga(${otra.id})`);
    assert.equal((await t.pedir(TEL_ANA, ana, { foto: "borrosa" })).estado, "pendiente", "una rechazada se puede volver a mandar");

    const aLaVez = await Promise.all([t.pedir(TEL_ANA, ana, { foto: "juntas" }), t.pedir(TEL_BETO, beto, { foto: "juntas" })]);
    assert.deepEqual(aLaVez.map(x => x.estado).sort(), ["pendiente", "repetida"]);
  });

  test("máximo 3 pendientes por el bot, monto mínimo y tienda abierta", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    for (const monto of [null, 0, -5000, 999]) assert.equal((await t.pedir(TEL_ANA, ana, { monto })).estado, "monto");
    const r = await Promise.all(Array.from({ length: 5 }, () => t.pedir(TEL_ANA, ana)));
    assert.deepEqual(r.map(x => x.estado).sort(), ["muchas", "muchas", "pendiente", "pendiente", "pendiente"]);
    await t.como(admin, `select rechazar_recarga(${r.find(x => x.id).id})`);
    await t.como(admin, "select abrir_cerrar_tienda(false, 'Volvemos mañana')");
    assert.equal((await t.pedir(TEL_ANA, ana)).estado, "cerrada");
    assert.equal(await t.cuantas(), 3);
  });

  test("un cliente no recarga ni ve la cuenta de otro", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    await t.conectar(beto, TEL_BETO);
    await t.recargaAprobada(ana, 7000);
    await assert.rejects(t.pedir(TEL_BETO, beto, { de: ana }), /no es de este cliente/);
    await t.pedir(TEL_BETO, beto);
    const suya = await t.bot("bot_mi_cuenta", TEL_BETO);
    assert.deepEqual([suya.saldo, suya.recargas.length, suya.cliente], [0, 1, beto.id]);
    assert.equal(await t.directo(`select count(*) from recargas where usuario_id = '${ana.id}'`), "1");
  });

  test("la cuenta trae solo lo que el bot necesita", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    const c = await t.bot("bot_mi_cuenta", TEL_ANA);
    assert.deepEqual(Object.keys(c).sort(), ["abierta", "cliente", "estado", "mensaje_cerrado", "moneda_locale",
      "moneda_simbolo", "nombre", "pagos", "recarga_minima", "recargas", "saldo", "url"]);
    assert.deepEqual(c.pagos.map(p => p.nombre), ["Nequi"], "sin las de otros países");
  });

  test("el panel avisa de referencias repetidas y de otro pago por el mismo monto", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    await t.conectar(beto, TEL_BETO);
    const porWeb = await t.como(ana, `insert into recargas (usuario_id, monto, metodo, referencia, estado)
      values ('${ana.id}', 20000, 'Nequi', 'M-12 345', 'pendiente') returning id`);
    const avisos = async () => JSON.parse(await t.como(admin,
      "select coalesce(json_agg(a order by a.id, a.aviso), '[]') from avisos_de_recargas() a"));
    assert.deepEqual(await avisos(), []);

    const r = await t.pedir(TEL_ANA, ana);
    const dos = await avisos();
    assert.deepEqual(dos.map(a => a.id), [Number(porWeb), r.id]);
    assert.match(dos[1].aviso, /otra recarga pendiente por el mismo monto/);

    await t.como(admin, `select aprobar_recarga(${porWeb})`);
    assert.match((await avisos())[0].aviso, /otra recarga aprobada por el mismo monto/);

    const deBeto = await t.pedir(TEL_BETO, beto, { monto: 5000, referencia: "m12345" });
    const suyos = (await avisos()).filter(a => a.id === deBeto.id);
    assert.equal(suyos.length, 1);
    assert.match(suyos[0].aviso, /referencia ya está en otra recarga aprobada/);
    await assert.rejects(t.como(ana, "select * from avisos_de_recargas()"), /Solo el administrador/);
    await assert.rejects(t.como(ana, `select rechazar_recarga(${r.id})`), /Solo el administrador/);

    const igual = await t.pedir(TEL_BETO, beto, { monto: 6000, referencia: "M-12 345" });
    await assert.rejects(t.como(admin, `select aprobar_recarga(${igual.id})`), /misma referencia o foto/);
    assert.equal(await t.saldo(beto), 0);
  });

  test("un cliente no puede fingir que su recarga vino del bot, y actualizar conserva todo", async () => {
    const t = await tienda();
    await t.conectar(ana, TEL_ANA);
    assert.ok(await t.intentar(ana, `insert into recargas (usuario_id, monto, metodo, estado, mensaje_whatsapp)
      values ('${ana.id}', 5000, 'Nequi', 'pendiente', 'x')`));
    await t.pedir(TEL_ANA, ana);
    await t.instalar();
    const c = await t.bot("bot_mi_cuenta", TEL_ANA);
    assert.deepEqual([c.estado, c.recargas.length], ["conectado", 1]);
  });
});
