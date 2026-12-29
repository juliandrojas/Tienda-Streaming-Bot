import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";
import { comprobanteBueno, usarLector } from "./lector-simulado.js";

async function tiendaConLector() {
  const t = await tiendaConDatos();
  await t.como(admin, `select guardar_ajustes('{"modulo_lector":"si","destinatario_esperado":"Tienda Demo"}')`);
  await t.como(admin, `select permitir_recarga_auto('${ana.id}', true, 20000, 30000)`);
  return t;
}
const pendientes = t => t.directo("select count(*) from recargas where estado = 'pendiente'");

describe("lector de comprobantes", { concurrency: 3 }, () => {
  test("le abona a quien tiene el permiso, con sus topes", async () => {
    const t = await tiendaConLector();
    const r = await usarLector(t, ana, { monto: 20000 });
    assert.deepEqual([r.abonado, r.saldo, r.queda_hoy], [true, 20000, 10000], r.motivo);

    const otra = await usarLector(t, ana, { monto: 15000, foto: "foto-2",
      lee: comprobanteBueno(15000, { identificador: "REF-2" }) });
    assert.match(otra.motivo, /Tu tope del día/);
    const grande = await usarLector(t, ana, { monto: 25000, foto: "foto-3",
      lee: comprobanteBueno(25000, { identificador: "REF-3" }) });
    assert.match(grande.motivo, /Tu tope por recarga/);
    assert.equal(await t.saldo(ana), 20000);
  });

  test("no abona dos veces la misma foto ni la misma referencia", async () => {
    const t = await tiendaConLector();
    await usarLector(t, ana, { monto: 5000 });
    assert.match((await usarLector(t, ana, { monto: 5000 })).motivo, /misma foto/);
    assert.match((await usarLector(t, ana, { monto: 5000, foto: "foto-2" })).motivo, /ya se usó antes/);
    assert.equal(await t.saldo(ana), 5000);
  });

  test("no vuelve a abonar un comprobante que el administrador echó atrás", async () => {
    const t = await tiendaConLector();
    const { recarga_id } = await usarLector(t, ana, { monto: 5000 });
    await t.como(admin, `select revertir_recarga(${recarga_id}, 'falso')`);
    assert.match((await usarLector(t, ana, { monto: 5000 })).motivo, /misma foto/);
    assert.match((await usarLector(t, ana, { monto: 5000, foto: "foto-2" })).motivo, /ya se usó antes/);
    assert.equal(await t.saldo(ana), 0);
  });

  test("no abona a quien no tiene el permiso, aunque diga ser otra persona", async () => {
    const t = await tiendaConLector();
    const r = await usarLector(t, beto, { monto: 5000, cuerpo: { usuario_id: ana.id, p_usuario: ana.id } });
    assert.equal(r.abonado, false);
    assert.match(r.motivo, /no tiene recarga inmediata/);
    assert.deepEqual([await t.saldo(ana), await t.saldo(beto)], [0, 0]);
  });

  test("lo que no cuadra queda pendiente para el administrador", async () => {
    const t = await tiendaConLector();
    const r = await usarLector(t, ana, { monto: 5000, lee: comprobanteBueno(5000, { confianza: "baja" }) });
    assert.deepEqual([r.ok, r.abonado, await t.saldo(ana), await pendientes(t)], [true, false, 0, "1"]);
  });

  test("con el lector apagado no se abona nada, ni desde el servidor", async () => {
    const t = await tiendaConLector();
    await t.como(admin, `select guardar_ajustes('{"modulo_lector":"no"}')`);
    assert.match((await usarLector(t, ana, { monto: 5000 })).motivo, /apagada/);
    await assert.rejects(t.servidor(`select recarga_automatica('${ana.id}', 5000, 'Nequi', 'REF-9')`), /apagada/);
    assert.equal(await t.saldo(ana), 0);
  });
});
