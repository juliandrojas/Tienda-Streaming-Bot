// ============================================================
//  LABORATORIO DE PRUEBAS
//  Enciende un PostgreSQL temporal (carpeta, puerto y contraseña
//  propios), carga instalar.sql y lo borra todo al terminar.
//  Nunca se conecta al PostgreSQL del equipo ni a Supabase.
// ============================================================
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const AQUI = import.meta.dirname;
const INSTALADOR = join(AQUI, "..", "base-de-datos", "instalar.sql");
const DUENO = "supabase_admin";
const EXE = process.platform === "win32" ? ".exe" : "";

/* Carpeta con los programas de PostgreSQL. Se puede indicar con PG_BIN. */
export function carpetaDePostgres() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const base = "C:\\Program Files\\PostgreSQL";
  const versiones = existsSync(base)
    ? readdirSync(base).filter(v => existsSync(join(base, v, "bin", "initdb.exe")))
    : [];
  versiones.sort((a, b) => Number(b) - Number(a));
  if (!versiones.length) throw new Error("No encuentro PostgreSQL. Indica su carpeta bin en PG_BIN.");
  return join(base, versiones[0], "bin");
}

function puertoLibre() {
  return new Promise((ok, mal) => {
    const s = createServer();
    s.once("error", mal);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

/* instalar.sql tal cual, sin las tres extensiones que solo existen en Supabase
   (las reemplazan simular-supabase.sql y simular-llavero.sql). Si cambian esas líneas, avisa. */
export function prepararInstalador(sql) {
  let quitadas = 0;
  const listo = sql.replace(/^create extension if not exists (pg_net|pg_cron|supabase_vault);\r?$/gm, () => {
    quitadas++;
    return "";
  });
  if (quitadas !== 3) throw new Error("Esperaba quitar 3 extensiones de instalar.sql y quité " + quitadas);
  return listo;
}

const texto = v => "'" + String(v).replaceAll("'", "''") + "'";

/* Devuelve una función que corre SQL reutilizando conexiones de psql.
   Dos consultas a la vez usan dos conexiones, como dos clientes de verdad. */
export function conexiones(abrirPsql, abiertas = new Set()) {
  const libres = [];
  function abrir() {
    const p = abrirPsql();
    abiertas.add(p);
    let salida = "", errores = "", turno = null;
    function revisar() {
      if (!turno || !salida.includes(turno.fin) || !errores.includes(turno.fin)) return;
      const { ok, mal, fin, reloj } = turno;
      const filas = salida.slice(0, salida.indexOf(fin)).replaceAll("\r\n", "\n").trim();
      const m = errores.match(/(?:ERROR|FATAL):\s+(.*)/);
      const codigo = errores.match(/(\w{5}) fin-/)?.[1];   // el código de error de PostgreSQL, como lo entrega Supabase
      salida = errores = ""; turno = null;
      clearTimeout(reloj);
      if (m) mal(Object.assign(new Error(m[1].trim()), { codigo })); else ok(filas);
    }
    p.stdout.setEncoding("utf8").on("data", t => { salida += t; revisar(); });
    p.stderr.setEncoding("utf8").on("data", t => { errores += t; revisar(); });
    p.stdin.on("error", () => {});
    p.on("close", () => {
      abiertas.delete(p);
      if (turno) { clearTimeout(turno.reloj); turno.mal(new Error("Se cortó la conexión: " + errores)); }
    });
    return consulta => new Promise((ok, mal) => {
      const fin = "fin-" + randomUUID();
      turno = { ok, mal, fin, reloj: setTimeout(() => p.kill(), 30_000) };
      p.stdin.write(`discard all;\n${consulta}\n;\n\\echo ${fin}\n\\warn :LAST_ERROR_SQLSTATE ${fin}\n`);
    });
  }
  return async consulta => {
    const correr = libres.pop() ?? abrir();
    try { return await correr(consulta); } finally { libres.push(correr); }
  };
}

export async function encenderLaboratorio() {
  const bin = carpetaDePostgres();
  const carpeta = mkdtempSync(join(tmpdir(), "tienda-pruebas-"));
  const datos = join(carpeta, "datos");
  const registro = join(carpeta, "postgres.log");
  const clave = randomBytes(24).toString("hex");
  const puerto = await puertoLibre();
  let encendido = false;
  const abiertas = new Set();

  // Solo lo necesario: así no se heredan PGHOST, PGSERVICE ni otros datos de conexión.
  const entorno = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith("PG")));
  const conClave = { ...entorno, PGPASSWORD: clave, PGCLIENTENCODING: "UTF8", PGCONNECT_TIMEOUT: "10" };

  function programa(nombre, args) {
    const r = spawnSync(join(bin, nombre + EXE), args,
      { env: entorno, stdio: "ignore", windowsHide: true, timeout: 90_000 });
    if (r.error || r.status !== 0) {
      const detalle = existsSync(registro) ? "\n" + readFileSync(registro, "utf8").slice(-2000) : "";
      throw new Error(`${nombre} falló (${r.error?.message ?? "código " + r.status})${detalle}`);
    }
  }

  function apagar() {
    for (const p of abiertas) p.kill();
    if (encendido) {
      programa("pg_ctl", ["stop", "-D", datos, "-m", "immediate", "-w"]);
      encendido = false;
    }
    rmSync(carpeta, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  const psql = (base, usuario, ...mas) => spawn(join(bin, "psql" + EXE),
    ["-X", "-q", "-A", "-t", ...mas,
     "-h", "127.0.0.1", "-p", String(puerto), "-U", usuario, "-d", base, "-f", "-"],
    { env: conClave, windowsHide: true });

  /* Corre SQL y devuelve las filas como texto. Si la base lo rechaza, lanza su mensaje. */
  function sql(base, consulta, usuario = DUENO) {
    return new Promise((ok, mal) => {
      const p = psql(base, usuario, "-v", "ON_ERROR_STOP=1");
      let salida = "", errores = "";
      p.stdout.setEncoding("utf8").on("data", t => { salida += t; });
      p.stderr.setEncoding("utf8").on("data", t => { errores += t; });
      p.stdin.on("error", () => {});
      p.on("error", mal);
      p.on("close", codigo => {
        if (codigo === 0) return ok(salida.replaceAll("\r\n", "\n").trim());
        const m = errores.match(/(?:ERROR|FATAL):\s+(.*)/);
        mal(new Error(m ? m[1].trim() : errores || "psql terminó con código " + codigo));
      });
      p.stdin.end(consulta);
    });
  }

  function abrirTienda(base) {
    const consultar = conexiones(() => psql(base, DUENO), abiertas);
    const comoRol = (rol, id, consulta) => consultar(
      `begin;\nset local role ${rol};\n` +
      `set local "request.jwt.claims" = ${texto(JSON.stringify(id ? { sub: id, role: rol } : { role: rol }))};\n` +
      `${consulta};\ncommit;\n`);
    return {
      /** Sin restricciones: solo para preparar datos y mirar resultados. */
      directo: consultar,
      /** Vuelve a correr instalar.sql (u otra versión) como en Supabase. */
      instalar: (contenido = readFileSync(INSTALADOR, "utf8")) =>
        sql(base, prepararInstalador(contenido), "postgres"),
      /** Lo que puede hacer alguien con su sesión abierta en la tienda. */
      como: (persona, consulta) => comoRol("authenticated", persona.id, consulta),
      /** Lo que puede hacer alguien que no ha entrado. */
      sinSesion: consulta => comoRol("anon", null, consulta),
      /** Lo que puede hacer el servidor (funciones y bot). */
      servidor: consulta => comoRol("service_role", null, consulta),
      /** La línea que corre el dueño en el SQL Editor de Supabase. */
      nombrarAdmin: persona => sql(base,
        `select hacer_admin(${texto(persona.nombre + "@example.com")})`, "postgres"),
      /** Crea una persona inventada, como si se registrara en la tienda. */
      async registrar(nombre) {
        const id = randomUUID();
        await consultar(`insert into auth.users (id, email, raw_user_meta_data) values
          (${texto(id)}, ${texto(nombre + "@example.com")}, ${texto(JSON.stringify({ nombre }))})`);
        return { id, nombre };
      }
    };
  }

  try {
    const archivoClave = join(carpeta, "clave.txt");
    writeFileSync(archivoClave, clave);
    programa("initdb", ["-D", datos, "-U", DUENO, "--pwfile=" + archivoClave,
      "--auth=scram-sha-256", "--encoding=UTF8", "--locale-provider=builtin",
      "--builtin-locale=C.UTF-8", "--locale=C", "--no-sync"]);
    writeFileSync(join(datos, "postgresql.auto.conf"),
      `listen_addresses = '127.0.0.1'\nport = ${puerto}\nunix_socket_directories = ''\n` +
      `fsync = off\nsynchronous_commit = off\nfull_page_writes = off\n`);
    encendido = true;
    programa("pg_ctl", ["start", "-D", datos, "-l", registro, "-w", "-t", "60"]);

    await sql("postgres", "create database plantilla");
    await sql("plantilla", readFileSync(join(AQUI, "simular-roles.sql"), "utf8"));
    await sql("plantilla", `alter role postgres password ${texto(clave)}`);
    await sql("plantilla", readFileSync(join(AQUI, "simular-supabase.sql"), "utf8"), "postgres");
    await sql("plantilla", readFileSync(join(AQUI, "simular-llavero.sql"), "utf8"), "postgres");
    await abrirTienda("plantilla").instalar();
  } catch (error) {
    try { apagar(); } catch { /* se muestra el primer error, que es el que importa */ }
    throw error;
  }

  let cuantas = 0;
  return {
    puerto,
    carpeta,
    apagar,
    /** Una tienda recién instalada y vacía, separada de las demás pruebas. */
    async tiendaNueva() {
      const base = "tienda_" + (++cuantas);
      await sql("postgres", `create database ${base} template plantilla`);
      return abrirTienda(base);
    }
  };
}
