// Lo que el bot de WhatsApp puede leer de la tienda, y lo que nadie más puede.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, tiendaConDatos, tiendaNueva } from "./compartido.js";

const catalogo = async t => JSON.parse(await t.servidor("select bot_catalogo()"));

describe("catálogo del bot", { concurrency: 3 }, () => {
  test("solo el servidor puede pedirlo", async () => {
    const t = await tiendaConDatos();
    await assert.rejects(t.sinSesion("select bot_catalogo()"), /permission denied/);
    for (const persona of [ana, admin])
      await assert.rejects(t.como(persona, "select bot_catalogo()"), /permission denied/);
    assert.equal((await catalogo(t)).productos.length, 3);
  });

  test("trae solo datos públicos, sin cuentas, cantidades ni clientes", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(ana, 5000);
    await t.como(ana, `select comprar('[{"producto_id":1,"cantidad":1}]')`);
    await t.directo("update productos set instrucciones = 'texto-solo-para-compradores'");
    const c = await catalogo(t);
    assert.deepEqual(Object.keys(c).sort(),
      ["abierta", "compras", "cuentas", "mensaje_cerrado", "moneda_locale", "moneda_simbolo", "nombre", "productos", "url"]);
    for (const p of c.productos)
      assert.deepEqual(Object.keys(p).sort(),
        ["dias", "disponible", "id", "nombre", "nota", "pide_correo", "precio", "precio_antes", "tipo"]);
    assert.doesNotMatch(JSON.stringify(c), /@example|clave-falsa|Perfil|Ana|compradores/);
  });

  test("dice la verdad sobre existencias, productos ocultos y promociones", async () => {
    const t = await tiendaConDatos();
    await t.directo(`update inventario set estado = 'caida' where producto_id = 2;
      update productos set activo = false where id = 3`);
    await t.como(admin, "select poner_promo(1, 4000, 24)");
    const { productos } = await catalogo(t);
    assert.deepEqual(productos.map(p => [p.id, p.precio, p.precio_antes, p.disponible]),
      [[1, 4000, 5000, true], [2, 8000, null, false]]);
  });

  test("avisa si la tienda está cerrada y da el enlace", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, "select guardar_url_tienda('https://tienda.example/')");
    await t.como(admin, "select abrir_cerrar_tienda(false, 'Volvemos mañana')");
    const c = await catalogo(t);
    assert.deepEqual([c.abierta, c.mensaje_cerrado, c.url], [false, "Volvemos mañana", "https://tienda.example"]);
  });

  test("una tienda recién instalada responde con la lista vacía", async () => {
    const c = await catalogo(await tiendaNueva());
    assert.deepEqual([c.productos, c.abierta, c.moneda_simbolo], [[], true, "$"]);
  });
});
