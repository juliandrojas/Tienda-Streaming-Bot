// Un solo laboratorio para todas las pruebas (ver "test" en package.json).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before } from "node:test";
import { encenderLaboratorio } from "./laboratorio.js";

let lab;
before(async () => { lab = await encenderLaboratorio(); });
after(() => lab?.apagar());

export const tiendaNueva = () => lab.tiendaNueva();

// Las personas de datos-inventados.sql
export const admin = { id: "00000000-0000-4000-8000-000000000001" };
export const ana   = { id: "00000000-0000-4000-8000-000000000002" };
export const beto  = { id: "00000000-0000-4000-8000-000000000003" };

const DATOS = readFileSync(join(import.meta.dirname, "datos-inventados.sql"), "utf8");

/** Tienda con las mismas personas, productos y cuentas de la base de desarrollo. */
export async function tiendaConDatos() {
  const t = await tiendaNueva();
  await t.directo(DATOS);
  return Object.assign(t, {
    saldo: async persona => Number(await t.directo(`select saldo from perfiles where id = '${persona.id}'`)),
    /** Lo intenta sin detener la prueba. Devuelve null si pudo, o el motivo del rechazo. */
    intentar: (persona, consulta) => t.como(persona, consulta).then(() => null, e => e.message),
    /** El camino normal: la persona avisa su pago y el administrador lo aprueba. */
    async recargaAprobada(persona, monto) {
      const id = await t.como(persona, `insert into recargas (usuario_id, monto, metodo, referencia, estado)
        values ('${persona.id}', ${monto}, 'Nequi', 'PAGO-REAL-${monto}', 'pendiente') returning id`);
      await t.como(admin, `select aprobar_recarga(${id})`);
      return id;
    }
  });
}
