// A qué direcciones aceptan conectarse la tienda y el panel. No usa base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LLAVE = "llave-publica-de-prueba-larga";
const SIRVEN = [
  "https://abcdefghijk.supabase.co", "https://abcdefghijk.supabase.co/",
  "https://api.mitienda.com", "https://api.mi-tienda.com.co:8443",
  "http://localhost:8000", "http://localhost",
];
const NO_SIRVEN = [
  "PEGA_AQUI_LA_URL_DE_TU_PROYECTO", "", "http://api.mitienda.com", "http://localhost.malo.com",
  "https://api.mitienda.com/otra", "javascript:alert(1)//https://a.co", "https://", "https://mitienda",
];

for (const [pagina, nombre] of [["tienda", "CONFIGURADA"], ["panel", "CONFIGURADO"]]) {
  test(`${pagina}: acepta Supabase, un servidor propio con https y este equipo`, () => {
    const html = readFileSync(join(import.meta.dirname, "..", pagina, "index.html"), "utf8");
    const regla = html.match(new RegExp(`const ${nombre} = (.+);`))[1];
    const revisar = new Function("SUPABASE_URL", "SUPABASE_KEY", `return ${regla}`);
    for (const url of SIRVEN) assert.equal(revisar(url, LLAVE), true, url);
    for (const url of NO_SIRVEN) assert.equal(revisar(url, LLAVE), false, url);
    assert.equal(revisar(SIRVEN[0], "PEGA_AQUI"), false, "sin llave");
  });
}
