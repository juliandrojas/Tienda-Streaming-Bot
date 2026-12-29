import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { tiendaNueva } from "./compartido.js";

// Cada prueba usa su propia base, así que pueden correr a la vez.
describe("instalación", { concurrency: true }, () => {
  test("instalar.sql arranca una tienda vacía", async () => {
    const t = await tiendaNueva();
    assert.equal(await t.directo("select count(*) from productos"), "0");
    assert.equal(await t.directo("select count(*) from perfiles"), "0");
    assert.equal(await t.sinSesion("select marca_publica() ->> 'nombre'"), "Tu Tienda");
    assert.equal(await t.directo("select string_agg(jobname, ',' order by jobname) from cron.job"),
      "cerrar-promos,limpiar-correos");
  });

  test("instalar.sql se puede correr otra vez sin perder datos", async () => {
    const t = await tiendaNueva();
    await t.nombrarAdmin(await t.registrar("jefe"));
    await t.directo("insert into productos (nombre, tipo, precio) values ('Peliculón', 'pantalla', 5000)");
    await t.instalar();
    assert.equal(await t.directo("select nombre from productos"), "Peliculón");
    assert.equal(await t.directo("select count(*) from admins"), "1");
  });

  test("cada persona entra con sus propios permisos", async () => {
    const t = await tiendaNueva();
    const jefe = await t.registrar("jefe");
    await t.nombrarAdmin(jefe);
    const ana = await t.registrar("ana");
    await t.registrar("beto");

    assert.equal(await t.como(jefe, "select soy_admin()"), "t");
    assert.equal(await t.como(ana, "select soy_admin()"), "f");
    assert.equal(await t.como(jefe, "select count(*) from perfiles"), "3");
    assert.equal(await t.como(ana, "select string_agg(nombre, ',') from perfiles"), "ana");
    await assert.rejects(t.sinSesion("select * from perfiles"), /permission denied/);
    await assert.rejects(t.como(ana, `select recargar('${ana.id}', 5000)`), /Solo el administrador/);
  });

  test("cada prueba empieza con una tienda limpia", async () => {
    const una = await tiendaNueva();
    await una.registrar("jefe");
    const otra = await tiendaNueva();
    assert.equal(await otra.directo("select count(*) from perfiles"), "0");
  });
});
