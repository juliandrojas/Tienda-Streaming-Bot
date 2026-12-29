// Lo que un cliente (o alguien sin cuenta) no debe poder ver ni inventar.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { admin, ana, beto, tiendaConDatos } from "./compartido.js";
import { comprobanteBueno, llegaCorreo, usarLector } from "./lector-simulado.js";

const CERRADO = /permission denied|does not exist/;

describe("privacidad", { concurrency: 3 }, () => {
  test("nadie averigua quién tiene cuenta ni con qué correo", async () => {
    const t = await tiendaConDatos();
    await t.directo(`update perfiles set telefono = '3000000000' where id = '${ana.id}'`);
    for (const consulta of ["select existe_correo('ana@example.com')", "select mi_correo_por_telefono('3000000000')"]) {
      await assert.rejects(t.sinSesion(consulta), CERRADO);
      await assert.rejects(t.como(beto, consulta), CERRADO);
    }
  });

  test("un cliente no ve cuánto le cuestan las cuentas a la tienda", async () => {
    const t = await tiendaConDatos();
    await assert.rejects(t.como(ana, "select costo_de_pantalla(1)"), CERRADO);
    // el administrador sigue viendo sus cuentas
    assert.equal(await t.intentar(admin, "select rentabilidad_productos()"), null);
    assert.equal(await t.intentar(admin, "select resumen_contable()"), null);
  });

  test("las capturas de los reportes son privadas y de la propia persona", async () => {
    const t = await tiendaConDatos();
    const reporte = (persona, imagen) => t.intentar(persona,
      `insert into reportes (usuario_id, mensaje, imagen) values ('${persona.id}', 'no abre', ${imagen})`);
    for (const mala of ["'https://malo.example/espia.png'", "'javascript:alert(1)'", `'${beto.id}/1.jpg'`,
      `'${ana.id}/../${beto.id}/1.jpg'`])
      assert.ok(await reporte(ana, mala), mala);
    assert.equal(await reporte(ana, "null"), null);
    assert.equal(await reporte(ana, `'${ana.id}/1.jpg'`), null);
    assert.ok(await t.intentar(ana, `insert into reportes (usuario_id, mensaje, estado, respuesta)
      values ('${ana.id}', 'x', 'resuelto', 'inventada')`));

    assert.equal(await t.directo("select public from storage.buckets where id = 'reportes'"), "f");
    await t.como(ana, `insert into storage.objects (bucket_id, name) values ('reportes', '${ana.id}/1.jpg')`);
    const ve = persona => t.como(persona, "select count(*) from storage.objects where bucket_id = 'reportes'");
    assert.deepEqual([await ve(ana), await ve(beto), await ve(admin)], ["1", "0", "1"]);
  });

  test("al actualizar, las capturas viejas dejan de ser públicas y se siguen viendo", async () => {
    const t = await tiendaConDatos();
    await t.directo(`update storage.buckets set public = true where id = 'reportes';
      insert into reportes (usuario_id, mensaje, imagen) values
        ('${ana.id}', 'vieja', 'https://demo.supabase.co/storage/v1/object/public/reportes/${ana.id}/7.jpg')`);
    await t.instalar();
    assert.equal(await t.directo("select imagen from reportes"), `${ana.id}/7.jpg`);
    assert.equal(await t.directo("select public from storage.buckets where id = 'reportes'"), "f");
  });

  test("un cliente no puede inventar lo que leyó el lector en su recarga", async () => {
    const t = await tiendaConDatos();
    const falsa = (columna, valor) => t.intentar(ana, `insert into recargas (usuario_id, monto, metodo, estado, ${columna})
      values ('${ana.id}', 5000, 'Nequi', 'pendiente', ${valor})`);
    for (const [columna, valor] of [["lectura", `'{"va_al_correcto":true,"destinatario":"Tienda Demo"}'`],
      ["huella", "'abc'"], ["automatica", "true"], ["revisada", "true"], ["revertida_en", "now()"],
      ["nota_admin", "'aprobar'"], ["comprobante", `'${beto.id}/foto.jpg'`]])
      assert.ok(await falsa(columna, valor), columna);
    await t.recargaAprobada(ana, 5000);
    assert.equal(await t.saldo(ana), 5000);
  });

  test("sin número de referencia el lector no abona solo", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, `select guardar_ajustes('{"modulo_lector":"si","destinatario_esperado":"Tienda Demo"}')`);
    await t.como(admin, `select permitir_recarga_auto('${ana.id}', true, 20000, 30000)`);
    // la misma foto recortada tiene otra huella, así que solo la referencia la delata
    for (const foto of ["entera", "recortada"]) {
      const r = await usarLector(t, ana, { monto: 5000, foto, lee: comprobanteBueno(5000, { identificador: null }) });
      assert.deepEqual([r.ok, r.abonado], [true, false]);
    }
    assert.equal(await t.saldo(ana), 0);
    assert.equal(await t.directo("select count(*) from recargas where estado = 'pendiente'"), "2");
    await assert.rejects(t.servidor(
      `select recarga_automatica('${ana.id}', 5000, 'Nequi', null, null, null, 'huella-1')`), /referencia/);

    await usarLector(t, ana, { monto: 5000, foto: "a", lee: comprobanteBueno(5000, { identificador: "M-12 345" }) });
    const otra = await usarLector(t, ana, { monto: 5000, foto: "b", lee: comprobanteBueno(5000, { identificador: "m12.345" }) });
    assert.match(otra.motivo, /ya se usó antes/);
    assert.equal(await t.saldo(ana), 5000);
  });

  test("el buzón solo entrega enlaces de las páginas de verdad", async () => {
    const t = await tiendaConDatos();
    await t.como(admin, `select guardar_ajustes('{"modulo_buzon":"si"}')`);
    await t.directo(`insert into ajustes values ('llave_buzon_correo', 'llave-de-prueba')
      on conflict (clave) do update set valor = excluded.valor`);
    const guardado = async enlace => {
      const r = await llegaCorreo(t, "llave-de-prueba",
        { para: "cine1@example.com", asunto: "Hogar", html: `<a href="${enlace}">Abrir</a>` });
      assert.equal(r.ok, true, r.motivo);
      return t.directo("select enlace from correos_entrantes order by id desc limit 1");
    };
    for (const malo of ["https://malo.example/netflix.com/verify", "https://netflix.com.malo.example/travel",
      "https://netflix.com@malo.example/verify", "https://malo.example/?u=netflix.com/travel",
      "https://minetflix.com/travel", "http://www.netflix.com/travel"])
      assert.equal(await guardado(malo), "", malo);
    assert.equal(await guardado("https://www.netflix.com/account/travel/verify?a=1&amp;b=2"),
      "https://www.netflix.com/account/travel/verify?a=1&b=2");
  });

  test("renovar suma los días del producto, no siempre 30", async () => {
    const t = await tiendaConDatos();
    await t.directo("update productos set dias = 90 where id = 1");
    await t.recargaAprobada(ana, 10000);
    const pedido = await t.como(ana, `select comprar('[{"producto_id":1,"cantidad":1}]')`);
    const item = await t.directo(`select id from pedido_items where pedido_id = ${pedido}`);
    await t.como(ana, `select renovar_mi_pantalla(${item})`);
    assert.equal(await t.directo(`select round(extract(epoch from vence_en - now()) / 86400) from pedido_items where id = ${item}`), "180");
  });
});

test("la tienda y el panel no cargan programas de otras páginas", () => {
  for (const pagina of ["tienda", "panel"]) {
    const html = readFileSync(join(import.meta.dirname, "..", pagina, "index.html"), "utf8");
    assert.doesNotMatch(html, /<script[^>]+src\s*=|^\s*import\s[^"'\n]*["']https?:|\bimport\(\s*["']https?:/m, pagina);
  }
});
