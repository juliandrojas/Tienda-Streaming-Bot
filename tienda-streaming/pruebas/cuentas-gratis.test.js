import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const CINE = "Cine Demo · Pantalla";
const reportar = (item, nota = "no abre") => `select reportar_caida(${item}, '${nota}')`;
const reponer = item => `select reponer_mi_caida(${item})`;
const tumbar = correo => `select tumbar_cuenta('${correo}')`;

/** Tienda donde Ana ya compró y pagó una pantalla de cine (la cine1). */
async function anaConUnaPantalla() {
  const t = await tiendaConDatos();
  await t.recargaAprobada(ana, 5000);
  await t.como(ana, `select comprar(jsonb_build_array(jsonb_build_object(
    'producto_id', (select id from productos where nombre = '${CINE}'), 'cantidad', 1)))`);
  const item = await t.como(ana, "select id from pedido_items");
  return Object.assign(t, {
    item,
    libres: async () => Number(await t.directo(`select count(*) from inventario i
      join productos p on p.id = i.producto_id where p.nombre = '${CINE}' and i.estado = 'disponible'`)),
    actual: () => t.directo(`select i.correo || ' ' || i.estado from pedido_items pi
      join inventario i on i.id = pi.inventario_id where pi.id = ${item}`),
    vence: () => t.directo(`select vence_en from pedido_items where id = ${item}`)
  });
}

describe("nadie se lleva cuentas sin pagar", { concurrency: true }, () => {
  test("Ana no puede vaciar el inventario reportando y reponiendo", async () => {
    const t = await anaConUnaPantalla();
    for (let i = 0; i < 6; i++) {
      await t.intentar(ana, reportar(t.item));
      await t.intentar(ana, reponer(t.item));
    }
    const suyas = Number(await t.como(ana, "select count(*) from inventario"));
    assert.deepEqual({ suyas, libres: await t.libres() }, { suyas: 1, libres: 4 },
      "cuentas que ve Ana, que solo pagó una, y las que quedan para vender");
  });

  test("un cliente no puede marcar cuentas como caídas por otro camino", async () => {
    const t = await anaConUnaPantalla();
    assert.match(await t.intentar(ana, tumbar("cine1@example.com")), /Solo un administrador/);
    await t.intentar(ana, "update inventario set estado = 'caida'");
    assert.match(await t.intentar(beto, reportar(t.item)), /no es tuya/);
    assert.match(await t.intentar(beto, reponer(t.item)), /no es tuya/);
    assert.equal(await t.actual(), "cine1@example.com vendido");
  });
});

describe("reportar una caída", { concurrency: true }, () => {
  test("le avisa al administrador una sola vez, sin cambiar la cuenta", async () => {
    const t = await anaConUnaPantalla();
    const avisos = () => t.como(admin, "select count(*) from mensajes where not de_admin");
    const primero = JSON.parse(await t.como(ana, reportar(t.item)));
    assert.deepEqual([primero.ok, primero.repetido ?? false], [true, false]);
    assert.match(await t.como(admin, "select texto from mensajes"), /SE ME CAYÓ[\s\S]*cine1@example\.com[\s\S]*no abre/);
    assert.equal(await t.actual(), "cine1@example.com vendido");

    assert.equal(JSON.parse(await t.como(ana, reportar(t.item, "otra vez"))).repetido, true);
    assert.equal(await avisos(), "1");

    await t.directo("update mensajes set creado_en = now() - interval '25 hours'");
    await t.como(ana, reportar(t.item));
    assert.equal(await avisos(), "2");
  });
});

describe("la garantía normal sigue funcionando", { concurrency: true }, () => {
  test("si el administrador la marca como caída, Ana se repone una sola vez y con sus mismos días", async () => {
    const t = await anaConUnaPantalla();
    const vencia = await t.vence();
    assert.match(await t.intentar(ana, reponer(t.item)), /no está marcada como caída/);

    assert.equal(JSON.parse(await t.como(admin, tumbar("cine1@example.com"))).marcados, 1);
    assert.equal(await t.como(admin, "select count(*) from caidas_pendientes()"), "1");
    const r = JSON.parse(await t.como(ana, reponer(t.item)));
    assert.deepEqual([r.ok, r.correo], [true, "cine2@example.com"]);
    assert.equal(await t.vence(), vencia);

    assert.match(await t.intentar(ana, reponer(t.item)), /no está marcada como caída/);
    assert.equal(await t.libres(), 3);
    assert.equal(await t.como(admin, "select count(*) from caidas_pendientes()"), "0");
  });

  test("si Ana toca el botón varias veces a la vez, recibe una sola", async () => {
    const t = await anaConUnaPantalla();
    await t.como(admin, tumbar("cine1@example.com"));
    const r = await Promise.all(Array.from({ length: 4 }, () => t.intentar(ana, reponer(t.item))));
    assert.equal(r.filter(x => x === null).length, 1);
    assert.equal(await t.libres(), 3);
  });

  test("si no quedan cuentas, no se pierde la reposición", async () => {
    const t = await anaConUnaPantalla();
    await t.como(admin, tumbar("cine1@example.com"));
    await t.directo("delete from inventario where estado = 'disponible'");
    assert.equal(JSON.parse(await t.como(ana, reponer(t.item))).sin_stock, true);
    assert.equal(await t.actual(), "cine1@example.com caida");
  });

  test("el administrador puede reponerla él mismo", async () => {
    const t = await anaConUnaPantalla();
    assert.equal(JSON.parse(await t.como(admin, `select entregar_garantia(${t.item}, 'no abre')`)).ok, true);
    assert.equal(await t.actual(), "cine2@example.com vendido");
    assert.match(await t.intentar(ana, reponer(t.item)), /no está marcada como caída/);
  });
});
