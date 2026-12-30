import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ana, tiendaConDatos } from "./compartido.js";

const ESQUEMA_BOT = readFileSync(join(import.meta.dirname, "..", "..", "bot", "supabase", "schema.sql"), "utf8");

// Las tablas del bot y la columna con la que se busca una fila en cada una.
const TABLAS_BOT = {
  conversations: ["contact", "'573000000000@s.whatsapp.net'"],
  processed_messages: ["message_id", "'mensaje-1'"],
  webhook_errors: ["source, message", "'webhook', 'prueba'"],
  request_backups: ["snapshot", "'[]'"],
  tutoring_requests: ["contact", "'573000000000@s.whatsapp.net'"]
};

async function tiendaConBot() {
  const t = await tiendaConDatos();
  // "postgres" es quien corre los dos archivos en Supabase
  t.cargarBot = () => t.directo(`set role postgres;\n${ESQUEMA_BOT}`);
  await t.cargarBot();
  return t;
}

describe("permisos del servidor", { concurrency: true }, () => {
  test("el bot puede usar todas sus tablas", async () => {
    const t = await tiendaConBot();
    for (const [tabla, [columnas, valores]] of Object.entries(TABLAS_BOT)) {
      const primera = columnas.split(",")[0];
      await t.servidor(`insert into ${tabla} (${columnas}) values (${valores})`);
      await t.servidor(`update ${tabla} set ${primera} = ${primera} where true`);
      assert.equal(await t.servidor(`select count(*) from ${tabla}`), "1", tabla);
      await t.servidor(`delete from ${tabla} where ${primera} is not null`);
      assert.equal(await t.servidor(`select count(*) from ${tabla}`), "0", tabla);
    }
  });

  test("volver a correr el esquema del bot devuelve los permisos y no borra datos", async () => {
    const t = await tiendaConBot();
    await t.directo("insert into conversations (contact) values ('alguien')");
    await t.directo(`revoke all on ${Object.keys(TABLAS_BOT).join(", ")} from service_role`);
    await assert.rejects(t.servidor("select count(*) from conversations"), /permission denied/);
    await t.cargarBot();
    assert.equal(await t.servidor("select count(*) from conversations"), "1");
  });

  test("un cliente no ve ni escribe nada del bot", async () => {
    const t = await tiendaConBot();
    for (const [tabla, [columnas, valores]] of Object.entries(TABLAS_BOT)) {
      await t.directo(`insert into ${tabla} (${columnas}) values (${valores})`);
      for (const entrar of [c => t.como(ana, c), t.sinSesion]) {
        assert.equal(await entrar(`select count(*) from ${tabla}`).catch(() => "0"), "0", tabla);
        await assert.rejects(entrar(`insert into ${tabla} (${columnas}) values (${valores})`),
          /permission denied|row-level security/, tabla);
      }
    }
  });

  test("en la tienda, el servidor solo toca lo que usan el lector y el buzón", async () => {
    const t = await tiendaConDatos();
    assert.equal(await t.directo(`
      select string_agg(table_name || ':' || privilege_type, ' ' order by table_name, privilege_type)
      from information_schema.role_table_grants
      where grantee = 'service_role' and table_schema = 'public'`),
      "admins:SELECT ajustes:SELECT correos_entrantes:INSERT " +
      "lecturas_comprobante:INSERT lecturas_comprobante:SELECT recargas:INSERT");
  });
});
