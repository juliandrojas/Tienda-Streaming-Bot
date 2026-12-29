// Las claves de las cuentas se guardan cifradas: una copia de la base no sirve
// para entrar a ellas. El comprador y el administrador las siguen viendo.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const copia = t => t.directo("select string_agg(i::text, E'\\n') from inventario i");
const abrir = (t, persona, ids) => t.como(persona,
  `select string_agg(clave, ',' order by id) from abrir_cuentas(array[${ids}]::bigint[])`);
async function anaCompra(t) {
  await t.recargaAprobada(ana, 5000);
  const pedido = await t.como(ana, `select comprar('[{"producto_id":1,"cantidad":1}]')`);
  return t.directo(`select id from pedido_items where pedido_id = ${pedido}`);
}
const cuentaDe = (t, item) => t.directo(`select inventario_id from pedido_items where id = ${item}`);

describe("claves cifradas", { concurrency: 3 }, () => {
  test("una copia de la base no muestra ninguna clave", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, `insert into inventario (producto_id, correo, clave, credenciales)
      values (1, 'nueva@example.com', 'clave-falsa-panel', 'nueva@example.com · clave-falsa-panel')`);
    await t.como(admin, `select asignar_cuenta_manual('${beto.id}', 1, 'mano@example.com', 'clave-falsa-mano')`);
    await t.como(admin, "select cambiar_datos_cuenta(1, null, 'clave-falsa-cambiada')");
    assert.doesNotMatch(await copia(t), /clave-falsa/);
    assert.equal(await t.directo("select count(distinct clave) = count(*) from inventario"), "t");
  });

  test("quien compra ve su clave, y nadie más", async () => {
    const t = await tiendaConDatos();
    const id = await cuentaDe(t, await anaCompra(t));
    assert.equal(await abrir(t, ana, id), "clave-falsa-1");
    assert.equal(await abrir(t, ana, "1,2,3,4,5"), "clave-falsa-1");
    assert.equal(await abrir(t, beto, "1,2,3,4,5"), "");
    assert.equal((await abrir(t, admin, "1,2,3,4,5")).split(",").length, 5);
    await assert.rejects(t.sinSesion(`select * from abrir_cuentas(array[${id}]::bigint[])`), /permission denied/);
  });

  test("nadie puede sacar la llave ni abrir textos sueltos", async () => {
    const t = await tiendaConDatos();
    for (const consulta of ["select llave_claves()", "select abrir_clave('x')", "select * from vault.decrypted_secrets"])
      for (const quien of [q => t.como(ana, q), q => t.como(admin, q), t.sinSesion, t.servidor])
        await assert.rejects(quien(consulta), /permission denied/);
  });

  test("el administrador sigue buscando, reponiendo y tumbando con la clave", async () => {
    const t = await tiendaConDatos();
    const item = await anaCompra(t);
    const a = q => t.como(admin, q);
    assert.equal(await a("select string_agg(clave, ',') from buscar_compras('clave-falsa-5')"), "clave-falsa-5");
    assert.equal(await a("select string_agg(clave, ',') from buscar_en_inventario('clave-falsa-5')"), "clave-falsa-5");
    assert.equal(await a("select min(clave) from cuentas_libres(1)"), "clave-falsa-2");
    assert.equal(await a(`select clave from compras_del_cliente('${ana.id}')`), "clave-falsa-1");
    assert.equal(await a("select cambiar_datos_cuenta(5, null, 'otra') #>> '{antes,clave}'"), "clave-falsa-5");
    assert.equal(await a("select count(*) from previa_cuenta_caida('cine5@example.com', 'otra')"), "1");
    assert.equal(await a("select count(*) from previa_cuenta_caida('cine5@example.com', 'mala')"), "0");
    assert.equal(await a("select tumbar_cuenta('cine5@example.com', 'mala') ->> 'borrados'"), "0");
    assert.equal(await a("select tumbar_cuenta('cine5@example.com', 'otra') ->> 'borrados'"), "1");
    assert.equal(await a(`select entregar_garantia(${item}) ->> 'clave'`), "clave-falsa-2");
    await a("select tumbar_cuenta('cine2@example.com')");
    assert.equal(await t.como(ana, `select reponer_mi_caida(${item}) ->> 'clave'`), "clave-falsa-3");
  });

  test("un combo se arma y se entrega con las claves legibles", async () => {
    const t = await tiendaConDatos();
    await t.directo(`insert into productos (id, nombre, tipo, precio) overriding system value values (50, 'Combo', 'servicio', 5000);
      insert into combo_partes (combo_id, producto_id, orden) values (50, 1, 1), (50, 2, 2)`);
    const serie = await t.directo("select min(id) from inventario where producto_id = 2");
    await t.como(admin, `select armar_combo(50, array[1, ${serie}]::bigint[])`);
    const combo = await t.directo("select id from inventario where producto_id = 50");
    assert.doesNotMatch(await copia(t), /clave-falsa/);
    const datos = await t.como(admin, `select credenciales from abrir_cuentas(array[${combo}]::bigint[])`);
    assert.equal(datos.match(/Contraseña: clave-falsa-1/g).length, 2);
  });

  test("actualizar una tienda en uso cifra lo que ya había, sin perder nada", async () => {
    const t = await tiendaConDatos();
    await t.directo(`alter table inventario disable trigger user;
      update inventario set clave = 'clave-vieja-' || id, credenciales = 'datos-viejos-' || id, cifrada = false;
      alter table inventario enable trigger user`);
    assert.match(await copia(t), /clave-vieja/);
    await t.instalar();
    const primera = await copia(t);
    assert.doesNotMatch(primera, /clave-vieja|datos-viejos/);
    await t.instalar();
    assert.equal(await copia(t), primera);
    assert.equal(await abrir(t, admin, "1,2"), "clave-vieja-1,clave-vieja-2");
    assert.equal(await t.como(admin, "select credenciales from abrir_cuentas(array[1]::bigint[])"), "datos-viejos-1");
  });

  test("si falta la llave o es otra, el instalador se detiene en vez de hacer una nueva", async () => {
    const t = await tiendaConDatos();
    const llave = await t.directo("select secret from vault.secrets");
    await t.directo("delete from vault.secrets");
    await assert.rejects(t.instalar(), /llave de las claves/);
    assert.equal(await t.directo("select count(*) from vault.secrets"), "0");
    await t.directo("select vault.create_secret('equivocada', 'tienda_llave_claves')");
    await assert.rejects(t.instalar(), /llave de las claves/);
    await t.directo(`update vault.secrets set secret = '${llave}'`);
    await t.instalar();
    assert.equal(await abrir(t, admin, "1"), "clave-falsa-1");
  });
});
