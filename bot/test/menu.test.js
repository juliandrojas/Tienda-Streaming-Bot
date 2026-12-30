import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, firstMessage } from '../src/conversation.js';
import { advanceWithMenu } from '../src/menu.js';
import { loadConfig } from '../src/settings.js';
import { SupabaseConversationStore } from '../src/supabase-store.js';
import { createEvolutionWebhook } from '../src/webhook.js';

const settings = { price: 'COP 45.000', now: '2026-09-18T12:00:00-05:00' };
const product = (id, tipo, extra = {}) => ({ id, tipo, nombre: `Producto ${id}`, precio: 5000, precio_antes: null, nota: '', dias: 30, pide_correo: false, disponible: true, ...extra });
const catalog = (extra = {}) => ({
  nombre: 'Tienda Demo', moneda_simbolo: '$', moneda_locale: 'es-CO', abierta: true, mensaje_cerrado: '', url: 'https://tienda.example',
  productos: [
    product(10, 'pantalla', { nota: 'Un perfil', precio_antes: 8000 }),
    product(11, 'pantalla', { disponible: false }),
    product(20, 'cuenta', { precio: 20000, pide_correo: true })
  ],
  ...extra
});

/** Conversa varios mensajes seguidos. `load` puede cambiar entre mensajes. */
function chat({ start, load = async () => catalog() } = {}) {
  const talk = { conversation: start, load, errors: [] };
  talk.say = async (text, attachment = null) => {
    const result = await advanceWithMenu(talk.conversation, text, settings, attachment, {
      loadCatalog: () => talk.load(), onCatalogError: (error) => talk.errors.push(error.message)
    });
    talk.conversation = result.conversation;
    return result.reply;
  };
  return talk;
}

test('el primer mensaje, sea cual sea, muestra el menú', async () => {
  for (const text of ['Buenas, quiero una clase', '1', 'tienda', '']) {
    const talk = chat();
    assert.match(await talk.say(text), /\*1\.\* Tienda de streaming\n\*2\.\* Tutorías/);
    assert.equal(talk.conversation.flow, 'menu');
  }
});

test('elegir tutorías entra al flujo de siempre, con su aviso de datos', async () => {
  for (const text of ['2', '2.', 'Tutorías', 'quiero una tutoria']) {
    const talk = chat();
    await talk.say('hola');
    assert.ok((await talk.say(text)).startsWith(firstMessage), text);
    assert.deepEqual(talk.conversation, advance(undefined, 'hola', settings).conversation);
    assert.match(await talk.say('Ana'), /Mucho gusto, Ana/);
  }
});

test('una respuesta que no es del menú vuelve a preguntar', async () => {
  const talk = chat();
  await talk.say('hola');
  for (const text of ['3', 'gracias', 'tienda o tutorías'])
    assert.match(await talk.say(text), /No reconocí esa opción[\s\S]*Tutorías/, text);
});

test('recorre la tienda: sección, lista, detalle y volver', async () => {
  const talk = chat();
  await talk.say('hola');
  const types = await talk.say('1');
  assert.match(types, /Tienda Demo/);
  assert.match(types, /\*1\.\* Pantallas\n\*2\.\* Cuentas completas/);
  assert.doesNotMatch(types, /Servicios/, 'no ofrece secciones vacías');

  const list = await talk.say('1');
  assert.match(list, /\*1\.\* Producto 10: \$5\.000 · Disponible\n\*2\.\* Producto 11: \$5\.000 · Agotado/);

  const detail = await talk.say('1');
  for (const part of ['Un perfil', '*$5.000* (antes $8.000)', '30 días', '*Disponible*', 'https://tienda.example']) assert.ok(detail.includes(part), part);

  const soldOut = await talk.say('2');
  assert.match(soldOut, /Producto 11[\s\S]*no quedan/);
  assert.doesNotMatch(soldOut, /https:/);

  assert.match(await talk.say('0'), /\*Pantallas\*/);
  assert.match(await talk.say('volver'), /¿Qué quieres ver\?/);
  await talk.say('2');
  assert.match(await talk.say('1'), /\$20\.000[\s\S]*tu propia cuenta/);
});

test('un número inválido repite las opciones en vez de fallar', async () => {
  const talk = chat();
  await talk.say('hola');
  await talk.say('1');
  for (const text of ['9', '-1', '1.5', '999999', 'netflix', '__proto__', 'x'.repeat(5000)]) {
    assert.match(await talk.say(text), /No reconocí esa opción[\s\S]*Pantallas/, text.slice(0, 20));
  }
  await talk.say('1');
  assert.match(await talk.say('9'), /No reconocí esa opción[\s\S]*Producto 10/);
});

test('si el catálogo cambia, el número sigue siendo el producto que el cliente vio', async () => {
  const talk = chat();
  await talk.say('hola');
  await talk.say('1');
  await talk.say('1');
  const [first, second, account] = catalog().productos;
  talk.load = async () => catalog({ productos: [product(12, 'pantalla'), second, first, account] });
  assert.match(await talk.say('1'), /Producto 10/);

  talk.load = async () => catalog({ productos: [product(12, 'pantalla'), second, account] });
  const gone = await talk.say('1');
  assert.match(gone, /ya no está en la tienda[\s\S]*Producto 12/);

  talk.load = async () => catalog({ productos: [account] });
  assert.match(await talk.say('1'), /Ya no hay productos en Pantallas|ya no está/);
});

test('con la tienda cerrada se puede mirar, pero no se da el enlace de compra', async () => {
  const talk = chat({ load: async () => catalog({ abierta: false, mensaje_cerrado: 'Volvemos mañana.' }) });
  await talk.say('hola');
  assert.match(await talk.say('1'), /cerrada por ahora\. Volvemos mañana\./);
  await talk.say('1');
  const detail = await talk.say('1');
  assert.match(detail, /cerrada por ahora/);
  assert.doesNotMatch(detail, /https:/);
});

test('una tienda sin productos o sin enlace responde con claridad', async () => {
  const empty = chat({ load: async () => catalog({ productos: [] }) });
  await empty.say('hola');
  assert.match(await empty.say('1'), /Todavía no hay productos/);
  assert.match(await empty.say('1'), /Todavía no hay productos/);
  assert.match(await empty.say('menú'), /Tutorías/);

  const noUrl = chat({ load: async () => catalog({ url: '' }) });
  for (const text of ['hola', '1', '1']) await noUrl.say(text);
  assert.match(await noUrl.say('1'), /entra a la página de la tienda\./);
});

test('si no se puede leer la tienda, avisa, conserva el paso y las tutorías funcionan', async () => {
  const talk = chat({ load: async () => { throw new Error('caída'); } });
  await talk.say('hola');
  assert.match(await talk.say('1'), /no puedo consultar la tienda/);
  assert.equal(talk.conversation.flow, 'menu');
  assert.deepEqual(talk.errors, ['caída']);
  assert.match(await talk.say('2'), /¿Cómo te llamas\?/);

  const inside = chat();
  await inside.say('hola');
  await inside.say('1');
  await inside.say('1');
  const before = inside.conversation;
  inside.load = async () => { throw new Error('caída'); };
  await inside.say('1');
  assert.deepEqual(inside.conversation, before);
});

test('cambiar de flujo no mezcla datos en ninguna dirección', async () => {
  const talk = chat();
  await talk.say('hola');
  await talk.say('2');
  await talk.say('Ana');
  await talk.say('Álgebra');
  assert.equal(talk.conversation.data.name, 'Ana');

  await talk.say('Menú!');
  assert.deepEqual(talk.conversation, { flow: 'menu', step: 'menu', data: {} });
  await talk.say('1');
  await talk.say('1');
  assert.deepEqual(talk.conversation.data, {}, 'la tienda no guarda datos de tutorías');
  assert.doesNotMatch(JSON.stringify(talk.conversation), /Ana|lgebra/);

  await talk.say('hola');
  await talk.say('2');
  assert.deepEqual(talk.conversation, { step: 'contact', data: {} }, 'la tutoría no recibe nada de la tienda');
});

test('dentro de una tutoría, "tienda" o un número son respuestas, no un cambio de flujo', async () => {
  const talk = chat({ start: { step: 'need', data: { name: 'Ana' } }, load: async () => assert.fail('no debe leer la tienda') });
  await talk.say('contabilidad de una tienda');
  assert.equal(talk.conversation.data.need, 'contabilidad de una tienda');
});

test('una tutoría a medias de antes del menú continúa donde iba', async () => {
  const start = { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } };
  const talk = chat({ start });
  await talk.say('Jueves 24 de septiembre de 2026, 6:00 p. m.');
  assert.equal(talk.conversation.step, 'confirmation');
  assert.equal(talk.conversation.data.name, 'Ana');
});

test('un archivo en el menú o en la tienda no cambia el paso', async () => {
  const talk = chat();
  await talk.say('hola');
  for (const next of ['1', '1']) {
    const before = talk.conversation;
    assert.match(await talk.say('', { type: 'imagen', messageId: 'M1' }), /solo puedo leer respuestas escritas/);
    assert.deepEqual(talk.conversation, before);
    await talk.say(next);
  }
});

test('al apagar el menú, quien estaba en él o en la tienda recibe la bienvenida de tutorías', async () => {
  const talk = chat();
  await talk.say('hola');
  assert.equal(advance(talk.conversation, '1', settings).reply, firstMessage);
  for (const text of ['1', '1']) await talk.say(text);
  assert.equal(advance(talk.conversation, '1', settings).reply, firstMessage);
});

test('SHOP_MENU enciende el menú y rechaza valores dudosos', () => {
  for (const value of [undefined, '', 'no', 'false']) assert.equal(loadConfig({ SHOP_MENU: value }).shopMenu, false);
  for (const value of ['si', 'Sí', 'true', '1']) assert.equal(loadConfig({ SHOP_MENU: value }).shopMenu, true);
  assert.throws(() => loadConfig({ SHOP_MENU: 'quizás' }), /SHOP_MENU/);
});

// ---------- con el webhook y el almacenamiento de verdad ----------

const SECRET = 'secreto-prueba';
const evolution = { baseUrl: 'https://evolution.example.com', apiKey: 'key', instance: 'kazu' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

/** Imita lo justo de Supabase y Evolution; `sent` son los mensajes al cliente. */
async function withServices({ failSends = 0, catalogResponse = () => json(catalog()) }, run) {
  const world = { rows: new Map(), claimed: new Set(), sent: [], errors: [], catalogReads: 0 };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.origin === evolution.baseUrl) {
      if (failSends > 0) { failSends -= 1; return new Response('caído', { status: 503 }); }
      world.sent.push(body.text ?? body.description);
      return json({});
    }
    const table = url.pathname.replace('/rest/v1/', '');
    const eq = (name) => url.searchParams.get(name)?.replace('eq.', '');
    if (table === 'rpc/bot_catalogo') { world.catalogReads += 1; return catalogResponse(); }
    if (table === 'webhook_errors') { world.errors.push(body); return json(null, 201); }
    if (table === 'processed_messages') {
      if (options.method === 'DELETE') { world.claimed.delete(eq('message_id')); return json([]); }
      if (world.claimed.has(body.message_id)) return json([]);
      world.claimed.add(body.message_id);
      return json([body], 201);
    }
    if (table === 'conversations') {
      if (options.method === 'POST') { world.rows.set(body.contact, body); return json(null, 201); }
      const row = world.rows.get(eq('contact'));
      if (options.method === 'DELETE') { world.rows.delete(eq('contact')); return json([]); }
      if (options.method !== 'PATCH') return json(row ? [row] : []);
      if (row?.version !== Number(eq('version'))) return json([]);
      Object.assign(row, body);
      return json([row]);
    }
    throw new Error(`Llamada inesperada: ${url.pathname}`);
  };
  const store = new SupabaseConversationStore({ url: 'https://example.supabase.co', serviceRoleKey: 'llave-prueba' });
  const handler = createEvolutionWebhook({ store, evolution, settings, webhookSecret: SECRET, loadCatalog: () => store.loadCatalog(), logger: { error() {} } });
  let counter = 0;
  world.say = async (text, { id = `M${++counter}`, from = '573001112233' } = {}) => {
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ headers: { 'x-webhook-secret': SECRET }, body: { data: { key: { id, remoteJid: `${from}@s.whatsapp.net`, fromMe: false }, message: { conversation: text } } } }, res);
    return res;
  };
  try { await run(world); } finally { globalThis.fetch = previousFetch; }
}

test('por el webhook, la fila de quien mira la tienda no tiene datos de tutoría', async () => {
  await withServices({}, async (world) => {
    for (const text of ['hola', '2', 'Ana', 'menú', '1', '1']) assert.equal((await world.say(text)).code, 200);
    const [row] = world.rows.values();
    assert.equal(row.conversation.flow, 'shop');
    assert.deepEqual([row.name, row.need, row.scheduled_at, row.confirmed], [null, null, null, false]);
    assert.match(world.sent.at(-1), /Producto 10/);
  });
});

test('dos personas a la vez no comparten el paso', async () => {
  await withServices({}, async (world) => {
    const [ana, beto] = [{ from: '573001112233' }, { from: '573004445566' }];
    await Promise.all([world.say('hola', ana), world.say('hola', beto)]);
    await Promise.all([world.say('1', ana), world.say('2', beto)]);
    const flows = [...world.rows].map(([contact, row]) => [contact.slice(0, 12), row.conversation.flow ?? 'tutoring']).sort();
    assert.deepEqual(flows, [['573001112233', 'shop'], ['573004445566', 'tutoring']]);
  });
});

test('un mensaje repetido se responde una sola vez, y si falla el envío se reintenta desde el mismo paso', async () => {
  await withServices({}, async (world) => {
    await world.say('hola');
    await world.say('1', { id: 'REPETIDO' });
    const again = await world.say('1', { id: 'REPETIDO' });
    assert.equal(again.body.duplicate, true);
    assert.equal(world.sent.length, 2);
    assert.equal(world.catalogReads, 1);
  });
  await withServices({ failSends: 1 }, async (world) => {
    assert.equal((await world.say('hola', { id: 'A' })).code, 500);
    assert.equal(world.rows.size, 0);
    assert.equal((await world.say('hola', { id: 'A' })).code, 200);
    assert.match(world.sent[0], /Tienda de streaming/);
  });
});

test('si la base rechaza el catálogo, el cliente recibe un aviso y queda registrado', async () => {
  for (const catalogResponse of [() => new Response('permission denied', { status: 403 }), () => json(null)]) {
    await withServices({ catalogResponse }, async (world) => {
      await world.say('hola');
      assert.equal((await world.say('1')).code, 200);
      assert.match(world.sent.at(-1), /no puedo consultar la tienda/);
      assert.equal(world.errors[0].source, 'shop');
    });
  }
});

test('el panel y las copias dejan fuera a quien solo miró el menú o la tienda', async () => {
  const urls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(new URL(url)); return json([]); };
  try {
    await new SupabaseConversationStore({ url: 'https://example.supabase.co', serviceRoleKey: 'k' }).listRequests();
  } finally { globalThis.fetch = previousFetch; }
  const pending = urls.find((url) => url.pathname.endsWith('/conversations'));
  assert.equal(pending.searchParams.get('conversation->>flow'), 'is.null');
});
