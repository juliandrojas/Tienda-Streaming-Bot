// Un mismo pago no se abona dos veces: a mano y además aprobando el aviso.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const avisar = (t, persona, monto) => t.como(persona, `insert into recargas (usuario_id, monto, metodo, estado)
  values ('${persona.id}', ${monto}, 'Nequi', 'pendiente') returning id`);
const abonar = (persona, monto, mas = "") => `select recargar('${persona.id}', ${monto}, 'Recarga manual'${mas})`;
const avisos = async t => JSON.parse(await t.como(admin,
  "select coalesce(json_agg(a order by a.id), '[]') from avisos_de_recargas() a"));

describe("abono a mano", { concurrency: 2 }, () => {
  test("con una recarga pendiente no abona hasta que el administrador lo confirme", async () => {
    const t = await tiendaConDatos();
    const id = await avisar(t, ana, 20000);
    for (const monto of [20000, 5000])
      assert.match(await t.intentar(admin, abonar(ana, monto)) ?? "sí abonó", /recarga pendiente.*20\.000/);
    // Las páginas reconocen este código para preguntarle al administrador
    await assert.rejects(t.como(admin, abonar(ana, 20000)), { codigo: "RP001" });
    assert.equal(await t.saldo(ana), 0);
    assert.equal(await t.directo("select count(*) from movimientos"), "0");

    assert.equal(await t.intentar(admin, abonar(beto, 7000)), null, "a los demás se les abona normal");
    assert.equal(await t.intentar(admin, abonar(ana, 5000, ", true")), null, "confirmado, sí abona");
    assert.equal(await t.saldo(ana), 5000);
    await t.como(admin, `select aprobar_recarga(${id})`);
    assert.equal(await t.intentar(admin, abonar(ana, 1000)), null, "ya no hay nada pendiente");
    assert.equal(await t.saldo(ana), 26000);
  });

  test("quitar saldo por un error no se frena", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, abonar(ana, 9000));
    await avisar(t, ana, 20000);
    assert.equal(await t.intentar(admin, abonar(ana, -4000)), null);
    assert.equal(await t.saldo(ana), 5000);
  });

  test("si primero se abonó a mano, el aviso que llega después sale marcado", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(beto, 20000);
    await t.como(admin, abonar(ana, 20000));
    const id = Number(await avisar(t, ana, 20000));
    await avisar(t, ana, 8000);
    const lista = await avisos(t);
    assert.deepEqual(lista.map(a => a.id), [id]);
    assert.match(lista[0].aviso, /abonaste a mano ese mismo monto/);

    await t.directo("update movimientos set creado_en = now() - interval '4 days'");
    assert.deepEqual(await avisos(t), [], "un abono de hace días no tiene que ver");
  });

  test("una recarga aprobada no se confunde con un abono a mano", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(ana, 20000);
    await avisar(t, ana, 20000);
    assert.doesNotMatch(JSON.stringify(await avisos(t)), /a mano/);
  });

  test("solo el administrador abona, y al actualizar no queda la función vieja", async () => {
    const t = await tiendaConDatos();
    assert.match(await t.intentar(ana, abonar(ana, 5000, ", true")), /Solo el administrador/);
    await assert.rejects(t.sinSesion(abonar(ana, 5000)), /permission denied/);
    await t.directo(`create or replace function recargar(p_usuario uuid, p_monto integer, p_concepto text default 'x')
      returns void language sql as 'select';
      alter function recargar(uuid, integer, text) owner to postgres`);
    await t.instalar();
    assert.equal(await t.directo("select count(*) from pg_proc where proname = 'recargar'"), "1");
    assert.equal(await t.intentar(admin, abonar(ana, 5000)), null);
  });
});
