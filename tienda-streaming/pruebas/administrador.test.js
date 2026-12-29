import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { tiendaNueva } from "./compartido.js";

describe("nadie queda de administrador por registrarse", { concurrency: true }, () => {
  test("un desconocido que se registra primero no controla la tienda", async () => {
    const t = await tiendaNueva();
    const intruso = await t.registrar("intruso");
    const duena = await t.registrar("duena");
    await t.directo(`insert into productos (nombre, tipo, precio) values ('Cine', 'pantalla', 5000);
      insert into inventario (producto_id, credenciales, correo, clave)
      select id, 'x', 'cine1@example.com', 'clave-falsa' from productos`);
    const puede = consulta => t.como(intruso, consulta).then(r => r, () => "rechazado");

    assert.deepEqual({
      es_admin: await puede("select soy_admin()"),
      claves_que_ve: await puede("select count(clave) from inventario"),
      clientes_que_ve: await puede("select count(*) from perfiles"),
      saldo_que_se_pone: await puede(`select recargar('${intruso.id}', 1000000);
        select saldo from perfiles where id = '${intruso.id}'`),
      la_duena_es_admin: await t.como(duena, "select soy_admin()")
    }, {
      es_admin: "f", claves_que_ve: "0", clientes_que_ve: "1",
      saldo_que_se_pone: "rechazado", la_duena_es_admin: "f"
    });
  });

  test("si la tienda se queda sin administrador, el siguiente cliente no hereda el puesto", async () => {
    const t = await tiendaNueva();
    await t.nombrarAdmin(await t.registrar("jefe"));
    await t.directo("delete from admins");
    const cliente = await t.registrar("cliente");
    assert.equal(await t.como(cliente, "select soy_admin()"), "f");
  });

  test("decir que es administrador al registrarse no sirve de nada", async () => {
    const t = await tiendaNueva();
    await t.directo(`insert into auth.users (email, raw_user_meta_data) values
      ('listo@example.com', '{"nombre":"listo","es_admin":true}')`);
    assert.equal(await t.directo("select es_admin from perfiles"), "f");
    assert.equal(await t.directo("select count(*) from admins"), "0");
  });
});

describe("nombrar al administrador", { concurrency: true }, () => {
  test("el dueño lo hace desde la base, y se puede repetir", async () => {
    const t = await tiendaNueva();
    const duena = await t.registrar("duena");
    const cliente = await t.registrar("cliente");
    assert.match(await t.nombrarAdmin(duena), /duena@example\.com ya es administrador/);
    await t.nombrarAdmin(duena);
    assert.equal(await t.como(duena, "select soy_admin()"), "t");
    assert.equal(await t.como(cliente, "select soy_admin()"), "f");
    assert.equal(await t.directo("select string_agg(nombre, ',') from perfiles where es_admin"), "duena");
  });

  test("avisa si ese correo no tiene cuenta", async () => {
    const t = await tiendaNueva();
    await assert.rejects(t.nombrarAdmin({ nombre: "nadie" }), /Regístrate primero/);
  });

  test("nadie puede hacerlo desde la tienda, el panel ni el servidor", async () => {
    const t = await tiendaNueva();
    const jefe = await t.registrar("jefe");
    const cliente = await t.registrar("cliente");
    await t.nombrarAdmin(jefe);
    const linea = "select hacer_admin('cliente@example.com')";
    const intentos = [
      () => t.sinSesion(linea),
      () => t.como(cliente, linea),
      () => t.como(jefe, linea),
      () => t.servidor(linea),
      () => t.como(cliente, `insert into admins values ('${cliente.id}')`),
      () => t.como(cliente, "update perfiles set es_admin = true")
    ];
    for (const intento of intentos) await assert.rejects(intento, /permission denied/);
    assert.equal(await t.como(cliente, "select soy_admin()"), "f");
  });

  test("actualizar una tienda en uso conserva a su administrador", async () => {
    const t = await tiendaNueva();
    const jefe = await t.registrar("jefe");
    await t.nombrarAdmin(jefe);
    await t.instalar();
    assert.equal(await t.como(jefe, "select soy_admin()"), "t");
  });
});
