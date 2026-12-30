// Comprar y pedir renovaciones por el bot: se cobra una sola vez, solo a quien
// corresponde, y la renovación no cobra hasta que la tienda la aprueba.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const TEL = new Map([[ana, "573000000001@s.whatsapp.net"], [beto, "573000000002@s.whatsapp.net"]]);
const CINE = 1, SERIES = 2, COMPLETA = 3;
const v = x => x === null || x === undefined ? "null" : "'" + String(x).replaceAll("'", "''") + "'";

/** Tienda con Ana y Beto conectados y atajos para lo que hace el bot. */
async function tienda({ saldoAna = 0, saldoBeto = 0 } = {}) {
  const t = await tiendaConDatos();
  await t.como(admin, `select guardar_ajustes('{"modulo_whatsapp":"si","modulo_compras_whatsapp":"si"}')`);
  for (const [p, tel] of TEL) await t.directo(`insert into vinculos_whatsapp (contacto, usuario_id) values (${v(tel)}, ${v(p.id)})`);
  if (saldoAna) await t.recargaAprobada(ana, saldoAna);
  if (saldoBeto) await t.recargaAprobada(beto, saldoBeto);
  const bot = async (f, ...args) => JSON.parse(await t.servidor(`select ${f}(${args.map(v).join(", ")})`));
  return Object.assign(t, {
    bot,
    cotizar: (p, producto = CINE) => bot("bot_cotizar", TEL.get(p), producto),
    comprar: (p, { producto = CINE, total = 5000, intento = randomUUID(), correo = null, cliente = p } = {}) =>
      bot("bot_comprar", TEL.get(p), cliente.id, producto, total, intento, correo),
    renovables: p => bot("bot_renovables", TEL.get(p)),
    renovar: (p, item, { precio = 5000, intento = randomUUID(), cliente = p } = {}) =>
      bot("bot_pedir_renovacion", TEL.get(p), cliente.id, item, precio, intento),
    numero: async consulta => Number(await t.directo(consulta)),
    /** Compra una pantalla y la deja a tantos días de vencer. Devuelve el renglón de la compra. */
    async compradaQueVence(p, dias) {
      const { pedido } = await this.comprar(p);
      return this.numero(`update pedido_items set vence_en = now() + interval '${dias} days' where pedido_id = ${pedido} returning id`);
    },
    vence: item => t.directo(`select round(extract(epoch from vence_en - now()) / 86400) from pedido_items where id = ${item}`)
  });
}
const nadaCambio = async (t, saldo, p = ana) => {
  assert.equal(await t.saldo(p), saldo);
  assert.equal(await t.numero("select count(*) from pedidos"), 0);
  assert.equal(await t.numero("select count(*) from inventario where estado <> 'disponible'"), 0);
};

describe("comprar por el bot", { concurrency: 3 }, () => {
  test("cobra, entrega en Mis compras y no devuelve la clave", async () => {
    const t = await tienda({ saldoAna: 12000 });
    const c = await t.cotizar(ana);
    assert.deepEqual([c.estado, c.total, c.saldo, c.reciente], ["ok", 5000, 12000, null]);
    const r = await t.comprar(ana);
    assert.deepEqual([r.estado, r.nueva, r.total, r.saldo], ["comprado", true, 5000, 7000]);
    assert.doesNotMatch(JSON.stringify([c, r]), /clave|cine1@|Perfil/);
    assert.equal(await t.saldo(ana), 7000);
    const id = await t.directo(`select inventario_id from pedido_items where pedido_id = ${r.pedido}`);
    assert.match(await t.como(ana, `select clave from abrir_cuentas(array[${id}])`), /^clave-falsa-/);
    assert.equal(await t.como(beto, `select clave from abrir_cuentas(array[${id}])`), "");
    assert.equal((await t.cotizar(ana)).reciente, r.pedido, "el bot puede recordarle que acaba de comprarlo");
  });

  test("cobra lo mismo que la página, con el descuento por monto", async () => {
    const t = await tienda({ saldoAna: 50000 });
    const c = await t.cotizar(ana, COMPLETA);
    assert.deepEqual([c.precio, c.descuento, c.total], [20000, 1400, 18600]);
    assert.equal((await t.comprar(ana, { producto: COMPLETA, total: 18600 })).estado, "comprado");
    const porBot = await t.saldo(ana);
    await t.como(ana, `select comprar('[{"producto_id":${COMPLETA},"cantidad":1}]')`);
    assert.equal(50000 - porBot, porBot - await t.saldo(ana));
  });

  test("el mismo intento cobra una vez, aunque se repita o llegue a la vez", async () => {
    const t = await tienda({ saldoAna: 50000 });
    const r = await Promise.all(Array.from({ length: 6 }, () => t.comprar(ana, { intento: "I-1" })));
    assert.deepEqual([...new Set(r.map(x => x.estado))], ["comprado"]);
    assert.equal(new Set(r.map(x => x.pedido)).size, 1);
    assert.equal(r.filter(x => x.nueva).length, 1);
    await t.como(admin, "select abrir_cerrar_tienda(false, '')");
    assert.equal((await t.comprar(ana, { intento: "I-1" })).estado, "comprado", "cerrada, igual informa la compra ya hecha");
    assert.deepEqual([await t.saldo(ana), await t.numero("select count(*) from pedidos")], [45000, 1]);
  });

  test("dos clientes y una sola cuenta: uno la recibe y al otro no se le cobra", async () => {
    const t = await tienda({ saldoAna: 9000, saldoBeto: 9500 });
    await t.directo(`delete from inventario where producto_id = ${CINE} and id <> (select min(id) from inventario where producto_id = ${CINE})`);
    const r = await Promise.all([t.comprar(ana), t.comprar(beto)]);
    assert.deepEqual(r.map(x => x.estado).sort(), ["agotado", "comprado"]);
    const ganaAna = r[0].estado === "comprado";
    assert.deepEqual([await t.saldo(ana), await t.saldo(beto)], ganaAna ? [4000, 9500] : [9000, 4500]);
    assert.equal(await t.numero("select count(*) from pedidos"), 1);
    assert.equal(await t.numero("select count(*) from movimientos where tipo = 'compra'"), 1);
  });

  test("con saldo para una, dos compras distintas a la vez cobran una", async () => {
    const t = await tienda({ saldoAna: 9000 });
    const r = await Promise.all([t.comprar(ana), t.comprar(ana)]);
    assert.deepEqual(r.map(x => x.estado).sort(), ["comprado", "saldo"]);
    assert.equal(await t.saldo(ana), 4000);
  });

  test("rechaza sin cobrar: saldo, precio, agotado, oculto, cerrada y apagado", async () => {
    const t = await tienda({ saldoAna: 6000 });
    assert.equal((await t.comprar(ana, { producto: SERIES, total: 8000 })).estado, "saldo");
    for (const total of [0, -5000, 4999, null]) assert.equal((await t.comprar(ana, { total })).estado, "precio", String(total));
    assert.equal((await t.comprar(ana, { producto: 999 })).estado, "no_esta");
    await t.directo(`update productos set activo = false where id = ${CINE}`);
    assert.equal((await t.comprar(ana)).estado, "no_esta");
    await t.directo(`update productos set activo = true, precio = 5500 where id = ${CINE}`);
    const caro = await t.comprar(ana);
    assert.deepEqual([caro.estado, caro.total], ["precio", 5500], "dice el precio nuevo");
    await t.como(admin, "select abrir_cerrar_tienda(false, 'Volvemos mañana')");
    assert.equal((await t.comprar(ana, { total: 5500 })).estado, "cerrada");
    await t.como(admin, "select abrir_cerrar_tienda(true)");
    for (const modulo of ["modulo_compras_whatsapp", "modulo_whatsapp"]) {
      await t.como(admin, `select guardar_ajustes('{"${modulo}":"no"}')`);
      assert.equal((await t.comprar(ana, { total: 5500 })).estado, "apagado", modulo);
      assert.equal(JSON.parse(await t.servidor("select bot_catalogo()")).compras, false, modulo);
      await t.como(admin, `select guardar_ajustes('{"${modulo}":"si"}')`);
    }
    await nadaCambio(t, 6000);
    await t.directo(`delete from inventario where producto_id = ${CINE}`);
    assert.equal((await t.comprar(ana, { total: 5500 })).estado, "agotado");
    await nadaCambio(t, 6000);
  });

  test("nadie paga ni compra por otro", async () => {
    const t = await tienda({ saldoAna: 9000, saldoBeto: 9500 });
    assert.equal((await t.comprar(beto, { cliente: ana })).estado, "otra_cuenta");
    const suyo = await t.comprar(ana, { intento: "MISMO" });
    assert.notEqual((await t.comprar(beto, { intento: "MISMO" })).pedido, suyo.pedido, "un intento ajeno no muestra el pedido de otro");
    await t.como(ana, "select desconectar_mi_whatsapp()");
    assert.equal((await t.comprar(ana)).estado, "sin_conectar");
    assert.deepEqual([await t.saldo(ana), await t.saldo(beto)], [4000, 4500]);
  });

  test("si se activa en el correo del cliente, lo exige y lo deja en el chat del panel una vez", async () => {
    const t = await tienda({ saldoAna: 20000 });
    await t.directo(`update productos set pide_correo = true where id = ${CINE}`);
    for (const correo of [null, "", "ana", "ana@", "a b@x.com", "ana@x"]) assert.equal((await t.comprar(ana, { correo })).estado, "correo", String(correo));
    await nadaCambio(t, 20000);
    for (let i = 0; i < 2; i++) assert.equal((await t.comprar(ana, { correo: " Ana@Correo.example ", intento: "C" })).estado, "comprado");
    assert.match(await t.directo("select texto || de_admin || leido_admin from mensajes"), /^Compré por WhatsApp Cine Demo · Pantalla \(pedido #\d+\)\. Mi correo para activarlo es: ana@correo\.examplefalsefalse$/);
  });

  test("solo el servidor usa estas funciones, y ni él la que cobra sin revisar", async () => {
    const t = await tienda({ saldoAna: 9000 });
    for (const consulta of ["select bot_cliente('x')", "select bot_cotizar('x', 1)", `select bot_comprar('x', '${ana.id}', 1, 5000, 'i')`,
      "select bot_renovables('x')", `select bot_pedir_renovacion('x', '${ana.id}', 1, 5000, 'i')`,
      `select comprar_para('${ana.id}', '[{"producto_id":1}]')`, "select * from renovaciones"]) {
      await assert.rejects(t.sinSesion(consulta), /permission denied/, consulta);
      for (const p of [ana, admin]) await assert.rejects(t.como(p, consulta), /permission denied/, consulta);
    }
    await assert.rejects(t.servidor(`select comprar_para('${ana.id}', '[{"producto_id":1}]')`), /permission denied/);
    await assert.rejects(t.sinSesion(`select comprar('[{"producto_id":1}]')`), /permission denied/);
    await nadaCambio(t, 9000);
  });
});

describe("renovar por el bot", { concurrency: 3 }, () => {
  test("pedirla no cobra; aprobarla cobra una vez y suma los días del producto", async () => {
    const t = await tienda({ saldoAna: 20000 });
    await t.directo(`update productos set dias = 90 where id = ${CINE}`);
    const item = await t.compradaQueVence(ana, 3);
    const { cuentas } = await t.renovables(ana);
    assert.deepEqual([cuentas.length, cuentas[0].id, cuentas[0].quedan, cuentas[0].dias, cuentas[0].pedida], [1, item, 3, 90, false]);
    assert.doesNotMatch(JSON.stringify(cuentas), /@|clave|Perfil/);

    const r = await t.renovar(ana, item);
    assert.deepEqual([r.estado, r.nueva, await t.saldo(ana), await t.vence(item)], ["pendiente", true, 15000, "3"]);
    const [p] = JSON.parse(await t.como(admin, "select renovaciones_pendientes()"));
    assert.deepEqual([p.id, p.precio, p.saldo, p.correo, p.caida], [r.id, 5000, 15000, "cine1@example.com", false]);

    const veces = await Promise.all(Array.from({ length: 4 }, () => t.intentar(admin, `select aprobar_renovacion(${r.id})`)));
    assert.equal(veces.filter(x => x === null).length, 1);
    assert.match(veces.find(Boolean), /ya fue procesada/);
    assert.deepEqual([await t.saldo(ana), await t.vence(item)], [10000, "93"]);
    assert.equal(await t.directo("select concepto || monto from movimientos order by id desc limit 1"), "Renovación de Cine Demo · Pantalla-5000");
    assert.equal(await t.como(admin, "select renovaciones_pendientes()"), "[]");
  });

  test("rechazarla no cobra y se puede pedir otra vez", async () => {
    const t = await tienda({ saldoAna: 20000 });
    const item = await t.compradaQueVence(ana, 1);
    const { id } = await t.renovar(ana, item);
    await t.como(admin, `select rechazar_renovacion(${id})`);
    for (const f of ["rechazar_renovacion", "aprobar_renovacion"]) await assert.rejects(t.como(admin, `select ${f}(${id})`), /ya fue procesada/);
    assert.deepEqual([await t.saldo(ana), await t.vence(item)], [15000, "1"]);
    assert.equal((await t.renovar(ana, item)).estado, "pendiente");
  });

  test("no se pide dos veces: ni el mismo intento, ni otro, ni a la vez", async () => {
    const t = await tienda({ saldoAna: 50000 });
    const item = await t.compradaQueVence(ana, 2);
    const r = await Promise.all(Array.from({ length: 5 }, () => t.renovar(ana, item, { intento: "R" })));
    assert.deepEqual([r.every(x => x.estado === "pendiente"), r.filter(x => x.nueva).length], [true, 1]);
    assert.equal((await t.renovar(ana, item)).estado, "ya_pedida");
    assert.equal((await t.renovables(ana)).cuentas[0].pedida, true);
    assert.equal(await t.numero("select count(*) from renovaciones"), 1);
  });

  test("el mismo saldo no alcanza para prometer dos renovaciones", async () => {
    const t = await tienda({ saldoAna: 19000 });
    const uno = await t.compradaQueVence(ana, 2), dos = await t.compradaQueVence(ana, 3);
    const r = await Promise.all([t.renovar(ana, uno), t.renovar(ana, dos)]);
    assert.deepEqual(r.map(x => x.estado).sort(), ["pendiente", "saldo"]);
  });

  test("si ya gastó el saldo, aprobar avisa y no toca nada", async () => {
    const t = await tienda({ saldoAna: 10000 });
    const item = await t.compradaQueVence(ana, 2);
    const { id } = await t.renovar(ana, item);
    await t.comprar(ana);
    await assert.rejects(t.como(admin, `select aprobar_renovacion(${id})`), /no le alcanza/);
    assert.deepEqual([await t.saldo(ana), await t.vence(item)], [0, "2"]);
    assert.equal(await t.directo("select estado from renovaciones"), "pendiente");
  });

  test("cobra lo que el cliente aceptó, y con el precio viejo no se puede pedir", async () => {
    const t = await tienda({ saldoAna: 30000 });
    const uno = await t.compradaQueVence(ana, 2), dos = await t.compradaQueVence(ana, 2);
    const { id } = await t.renovar(ana, uno);
    await t.directo(`update productos set precio = 7000 where id = ${CINE}`);
    assert.equal((await t.renovar(ana, dos)).estado, "precio");
    await t.como(admin, `select aprobar_renovacion(${id})`);
    assert.equal(await t.saldo(ana), 15000);
  });

  test("solo las propias, cerca de vencer y que funcionen", async () => {
    const t = await tienda({ saldoAna: 60000, saldoBeto: 20000 });
    const item = await t.compradaQueVence(ana, 2);
    assert.deepEqual((await t.renovables(beto)).cuentas, []);
    assert.equal((await t.renovar(beto, item)).estado, "no_esta");
    assert.equal((await t.renovar(beto, item, { cliente: ana })).estado, "otra_cuenta");
    for (const [dias, sirve] of [[7, true], [8, false], [-7, true], [-8, false]]) {
      await t.directo(`update pedido_items set vence_en = now() + interval '${dias} days' where id = ${item}`);
      assert.equal((await t.renovables(ana)).cuentas.length, sirve ? 1 : 0, dias + " días");
    }
    assert.equal((await t.renovar(ana, item)).estado, "no_esta");
    await t.directo(`update pedido_items set vence_en = now() - interval '5 days' where id = ${item}`);
    const { id } = await t.renovar(ana, item);
    await t.directo("update inventario set estado = 'caida' where estado = 'vendido'");
    assert.deepEqual((await t.renovables(ana)).cuentas, []);
    await assert.rejects(t.como(admin, `select aprobar_renovacion(${id})`), /está caída/);
    await t.directo("update inventario set estado = 'vendido' where estado = 'caida'");
    await t.como(admin, `select aprobar_renovacion(${id})`);
    assert.equal(await t.vence(item), "30", "vencida, cuenta desde hoy");
  });

  test("el administrador no la renueva gratis por error mientras está pedida", async () => {
    const t = await tienda({ saldoAna: 20000 });
    const item = await t.compradaQueVence(ana, 2);
    const { id } = await t.renovar(ana, item);
    await assert.rejects(t.como(admin, `select renovar_item(${item}, 30)`), /Renovaciones pedidas/);
    await t.como(admin, `select rechazar_renovacion(${id})`);
    await t.como(admin, `select renovar_item(${item}, 30)`);
    assert.equal(await t.vence(item), "32");
  });

  test("solo el administrador las ve y las decide, y la renovación sin aviso ya no existe", async () => {
    const t = await tienda({ saldoAna: 20000 });
    const { id } = await t.renovar(ana, await t.compradaQueVence(ana, 2));
    for (const f of ["renovaciones_pendientes()", `aprobar_renovacion(${id})`, `rechazar_renovacion(${id})`]) {
      await assert.rejects(t.como(ana, "select " + f), /Solo el administrador/, f);
      await assert.rejects(t.sinSesion("select " + f), /permission denied/, f);
    }
    await assert.rejects(t.como(ana, "select renovar_mi_pantalla(1)"), /does not exist/);
  });
});

test("actualizar una tienda en uso conserva compras y renovaciones", async () => {
  const t = await tienda({ saldoAna: 20000 });
  const item = await t.compradaQueVence(ana, 2);
  await t.renovar(ana, item);
  await t.instalar();
  assert.equal((await t.renovables(ana)).cuentas[0].pedida, true);
  assert.equal(await t.numero("select count(*) from pedidos where intento_whatsapp is not null"), 1);
});
