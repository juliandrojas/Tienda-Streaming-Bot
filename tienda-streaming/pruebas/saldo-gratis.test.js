import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";

const inventada = (monto, ref) => `select recarga_automatica(${monto}, 'Nequi', '${ref}')`;
const activarse = `select recalcular_tramo('${ana.id}')`;
const comprarCine = cantidad => `select comprar(jsonb_build_array(jsonb_build_object(
  'producto_id', (select id from productos where nombre = 'Cine Demo · Pantalla'), 'cantidad', ${cantidad})))`;

describe("nadie se abona saldo sin pagar", { concurrency: true }, () => {
  test("Ana no puede darse el permiso y abonarse con una referencia inventada", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(ana, 5000);
    await t.intentar(ana, activarse);
    await t.intentar(ana, inventada(20000, "INVENTADA-1"));
    assert.equal(await t.saldo(ana), 5000, "saldo de Ana, que solo pagó 5000");
  });

  test("Ana no puede abonarse después de que el administrador le recarga a mano", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, `select recargar('${ana.id}', 5000)`);
    await t.intentar(ana, inventada(20000, "INVENTADA-1"));
    assert.equal(await t.saldo(ana), 5000, "saldo de Ana, que solo pagó 5000");
  });

  test("Ana no puede llevarse cuentas con saldo inventado", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(ana, 5000);
    await t.intentar(ana, activarse);
    await t.intentar(ana, inventada(20000, "INVENTADA-1"));
    await t.intentar(ana, comprarCine(3));
    await t.intentar(ana, activarse);
    await t.intentar(ana, inventada(30000, "INVENTADA-2"));
    const abonado = await t.directo(`select coalesce(sum(monto), 0) from movimientos
      where usuario_id = '${ana.id}' and tipo = 'recarga'`);
    const cuentas = await t.directo(`select count(*) from inventario where vendido_a = '${ana.id}'`);
    assert.deepEqual({ abonado: Number(abonado), cuentas: Number(cuentas) }, { abonado: 5000, cuentas: 0 });
  });
});

describe("solo el administrador da la recarga inmediata", { concurrency: true }, () => {
  const permiso = t => t.directo(`select recarga_auto from perfiles where id = '${ana.id}'`);

  test("un cliente no puede llamar a las funciones que dan permiso o abonan", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, `select permitir_recarga_auto('${ana.id}', true, 20000, 50000)`);
    await t.como(admin, "select guardar_ajustes('{\"modulo_lector\":\"si\"}')");
    for (const quien of [ana, beto, admin]) {
      assert.match(await t.intentar(quien, activarse), /permission denied/);
      assert.match(await t.intentar(quien,
        `select recarga_automatica('${ana.id}', 5000, 'Nequi', 'INVENTADA')`), /permission denied/);
    }
    await assert.rejects(t.sinSesion(`select recarga_automatica('${ana.id}', 5000, 'Nequi', 'X')`), /permission denied/);
    assert.match(await t.intentar(ana, `select permitir_recarga_auto('${ana.id}', true)`), /Solo el administrador/);
    assert.equal(await t.saldo(ana), 0);
  });

  test("ninguna recarga ni desbloqueo da el permiso por su cuenta", async () => {
    const t = await tiendaConDatos();
    await t.recargaAprobada(ana, 5000);
    await t.como(admin, `select recargar('${ana.id}', 5000)`);
    await t.como(admin, "select recalcular_todos()");
    assert.equal(await permiso(t), "f");
    await t.como(admin, `select bloquear_cliente('${ana.id}', 'prueba')`);
    await t.como(admin, `select desbloquear_auto('${ana.id}')`);
    assert.equal(await permiso(t), "f");
    await t.como(admin, `select permitir_recarga_auto('${ana.id}', true, 20000, 50000)`);
    assert.equal(await permiso(t), "t");
  });

  test("actualizar una tienda vieja elimina la función insegura", async () => {
    const t = await tiendaConDatos();
    await t.directo(`set role postgres; create function public.recarga_automatica(p_monto integer, p_metodo text,
      p_referencia text, p_comprobante text default null, p_lectura jsonb default null, p_huella text default null)
      returns json language sql as 'select null::json'`);
    await t.instalar();
    assert.equal(await t.directo("select count(*) from pg_proc where proname = 'recarga_automatica'"), "1");
    assert.equal(await t.intentar(ana, inventada(20000, "INVENTADA-1")) === null, false);
  });
});

describe("echar atrás una recarga", { concurrency: true }, () => {
  const revertir = id => `select revertir_recarga(${id}, 'comprobante falso')`;

  test("si el saldo sigue ahí, se quita completo", async () => {
    const t = await tiendaConDatos();
    const id = await t.recargaAprobada(ana, 5000);
    const r = JSON.parse(await t.como(admin, revertir(id)));
    assert.deepEqual([r.quitado, r.falta, r.saldo], [5000, 0, 0]);
    assert.match(await t.intentar(admin, revertir(id)), /ya se revirtió/);
  });

  test("se puede aunque el cliente ya haya gastado el saldo", async () => {
    const t = await tiendaConDatos();
    const id = await t.recargaAprobada(ana, 7000);
    await t.como(ana, comprarCine(1));
    const r = JSON.parse(await t.como(admin, revertir(id)));
    assert.deepEqual([r.quitado, r.falta, r.saldo], [2000, 5000, 0]);
    assert.equal(await t.directo(`select estado || ' · ' || nota_admin from recargas where id = ${id}`),
      "rechazada · comprobante falso · Ya había gastado 5000");
    assert.equal(await t.directo(`select sum(monto) from movimientos where usuario_id = '${ana.id}'`), "0");
  });
});

describe("lo normal sigue funcionando", { concurrency: true }, () => {
  test("la recarga aprobada por el administrador entra una sola vez y sirve para comprar", async () => {
    const t = await tiendaConDatos();
    const id = await t.recargaAprobada(ana, 5000);
    assert.equal(await t.saldo(ana), 5000);
    assert.match(await t.intentar(admin, `select aprobar_recarga(${id})`), /ya fue procesada/);
    assert.equal(await t.saldo(ana), 5000);

    await t.como(ana, comprarCine(1));
    assert.equal(await t.saldo(ana), 0);
    assert.equal(await t.como(ana, "select correo from inventario"), "cine1@example.com");
    assert.match(await t.intentar(ana, comprarCine(1)), /Saldo insuficiente/);
  });

  test("un cliente no puede aprobar su propia recarga", async () => {
    const t = await tiendaConDatos();
    const id = await t.como(ana, `insert into recargas (usuario_id, monto, estado)
      values ('${ana.id}', 5000, 'pendiente') returning id`);
    assert.match(await t.intentar(ana, `select aprobar_recarga(${id})`), /Solo el administrador/);
    assert.match(await t.intentar(ana, `insert into recargas (usuario_id, monto, estado)
      values ('${ana.id}', 5000, 'aprobada')`), /row-level security/);
    assert.equal(await t.saldo(ana), 0);
  });
});
