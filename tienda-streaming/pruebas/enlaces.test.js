// Las listas del panel y de la tienda piden datos de varias tablas a la vez,
// por ejemplo recargas con el nombre del cliente. Supabase solo puede unirlas
// si hay una llave foránea entre las dos; si falta, la lista sale vacía.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { tiendaNueva } from "./compartido.js";

/** "id,productos(nombre)" dentro de "inventario" → ["inventario+productos"] */
function parejas(tabla, columnas) {
  const lista = [], dentro = [tabla];
  for (const [, abre, cierra] of columnas.matchAll(/([a-z_]+)(?:!inner)?\(|(\))/g)) {
    if (cierra) { dentro.pop(); continue; }
    lista.push(dentro.at(-1) + "+" + abre);
    dentro.push(abre);
  }
  return lista;
}
function parejasDe(pagina) {
  const html = readFileSync(join(import.meta.dirname, "..", pagina, "index.html"), "utf8");
  return [...html.matchAll(/\.from\("([a-z_]+)"\)\s*\.select\("([^"]*)"/g)].flatMap(m => parejas(m[1], m[2]));
}
/** Cuántas llaves foráneas unen dos tablas, en cualquier sentido */
const llaves = (t, pareja) => {
  const [a, b] = pareja.split("+").map(x => `'public.${x}'::regclass`);
  return t.directo(`select count(*) from pg_constraint where contype = 'f'
    and ((conrelid = ${a} and confrelid = ${b}) or (conrelid = ${b} and confrelid = ${a}))`);
};

describe("las listas encuentran sus datos", { concurrency: true }, () => {
  test("toda lista del panel y de la tienda tiene sus tablas enlazadas", async () => {
    const t = await tiendaNueva();
    const usadas = [...new Set([...parejasDe("panel"), ...parejasDe("tienda")])].sort();
    assert.ok(usadas.includes("recargas+perfiles") && usadas.includes("pedidos+perfiles"), "no leí bien las páginas");
    const malas = [];
    for (const p of usadas) if (await llaves(t, p) !== "1") malas.push(p);
    assert.deepEqual(malas, []);
  });

  test("actualizar una tienda en uso agrega el enlace sin perder recargas", async () => {
    const t = await tiendaNueva();
    const ana = await t.registrar("ana");
    const sinPerfil = await t.registrar("sinperfil");
    await t.directo(`alter table recargas drop constraint if exists recargas_usuario_perfil_fkey;
      insert into recargas (usuario_id, monto) values ('${ana.id}', 5000), ('${sinPerfil.id}', 7000);
      delete from perfiles where id = '${sinPerfil.id}'`);
    await t.instalar();
    await t.instalar();
    assert.equal(await llaves(t, "recargas+perfiles"), "1");
    assert.equal(await t.directo("select count(*) from recargas"), "2");
  });
});
