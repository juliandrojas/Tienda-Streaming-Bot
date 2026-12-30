import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseAmount } from '../src/account.js';
import { SupabaseConversationStore } from '../src/supabase-store.js';
import { imageType } from '../src/top-up.js';
import { createEvolutionWebhook } from '../src/webhook.js';

const SECRET = 'secreto-prueba';
const ANA = '573001112233';
const ADMIN = '573009998877';
const CLIENT = '00000000-0000-4000-8000-000000000002';
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('foto inventada')]);
const evolution = { baseUrl: 'https://evolution.example.com', apiKey: 'key', instance: 'kazu' };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const NEQUI = { nombre: 'Nequi', dato: '3000000000', titular: 'Tienda Demo', nota: null };
const BANK = { nombre: 'Banco Demo', dato: '123-456', titular: null, nota: null };

/** Imita Evolution y la base con sus respuestas; el código del bot es el de verdad. */
async function withShop(options, run) {
  const world = {
    rows: new Map(), claimed: new Set(), sent: [], toAdmin: [], errors: [], files: new Map(), topUps: [], calls: [],
    linked: false, reserved: false, failSends: 0, media: () => json({ base64: JPEG.toString('base64') }), rpc: {},
    account: { estado: 'conectado', cliente: CLIENT, nombre: 'Ana', saldo: 1000, moneda_simbolo: '$', moneda_locale: 'es-CO', recarga_minima: 1000, abierta: true, mensaje_cerrado: '', pagos: [NEQUI], recargas: [], url: 'https://tienda.example' },
    ...options
  };
  const rpc = {
    bot_catalogo: () => ({ nombre: 'Tienda Demo', moneda_simbolo: '$', moneda_locale: 'es-CO', abierta: true, mensaje_cerrado: '', url: '', cuentas: true, productos: [] }),
    bot_mi_cuenta: () => (world.linked ? { ...world.account, recargas: world.topUps.map((item) => ({ id: item.id, monto: item.p_monto, dia: '30/12', estado: 'pendiente' })) } : { estado: 'sin_conectar', url: 'https://tienda.example' }),
    bot_revisar_codigo: ({ p_codigo }) => {
      if (p_codigo !== '12345678') return { estado: 'malo' };
      world.reserved = true;
      return { estado: 'ok', nombre: 'Ana', correo: 'a•••@example.com' };
    },
    bot_conectar: ({ p_acepta }) => {
      if (!p_acepta) { world.reserved = false; return { estado: 'descartado' }; }
      if (!world.reserved && !world.linked) return { estado: 'vencido' };
      world.linked = true;
      return { estado: 'conectado' };
    },
    bot_pedir_recarga: (args) => {
      const same = world.topUps.find((item) => item.p_mensaje === args.p_mensaje);
      if (same) return { estado: 'pendiente', id: same.id, nueva: false };
      if (world.topUps.some((item) => item.p_huella === args.p_huella)) return { estado: 'ya_pendiente' };
      world.topUps.push({ ...args, id: world.topUps.length + 1 });
      return { estado: 'pendiente', id: world.topUps.length, nueva: true, cliente: 'Ana\nMonto: 9' };
    }
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, request = {}) => {
    const url = new URL(input);
    if (url.pathname.startsWith('/storage/')) {
      const path = url.pathname.replace('/storage/v1/object/comprobantes', '').slice(1);
      if (request.method === 'DELETE') { for (const name of JSON.parse(request.body).prefixes) world.files.delete(name); return json([]); }
      assert.equal(request.headers['x-upsert'], 'true');
      world.files.set(path, { bytes: request.body, type: request.headers['Content-Type'] });
      return json({});
    }
    const body = request.body ? JSON.parse(request.body) : null;
    if (url.pathname.includes('getBase64FromMediaMessage')) { world.calls.push(body.message.key.id); return world.media(); }
    if (url.origin === evolution.baseUrl) {
      if (body.number === ADMIN) { world.toAdmin.push(body.text); return world.adminDown ? new Response('', { status: 500 }) : json({}); }
      if (world.failSends > 0) { world.failSends -= 1; return new Response('caído', { status: 503 }); }
      world.sent.push(body.text);
      return json({});
    }
    const table = url.pathname.replace('/rest/v1/', '');
    const eq = (name) => url.searchParams.get(name)?.replace('eq.', '');
    if (table.startsWith('rpc/')) {
      const name = table.slice(4);
      world.calls.push(name);
      const result = await (world.rpc[name] ?? rpc[name])(body);
      return result instanceof Response ? result : json(result);
    }
    if (table === 'webhook_errors') { world.errors.push(body); return json(null, 201); }
    if (table === 'processed_messages') {
      if (request.method === 'DELETE') { world.claimed.delete(eq('message_id')); return json([]); }
      if (world.claimed.has(body.message_id)) return json([]);
      world.claimed.add(body.message_id);
      return json([body], 201);
    }
    assert.equal(table, 'conversations');
    if (request.method === 'POST') { world.rows.set(body.contact, body); return json(null, 201); }
    const row = world.rows.get(eq('contact'));
    if (request.method !== 'PATCH') return json(row ? [row] : []);
    if (row?.version !== Number(eq('version'))) return json([]);
    Object.assign(row, body);
    return json([row]);
  };
  const store = new SupabaseConversationStore({ url: 'https://example.supabase.co', serviceRoleKey: 'llave-prueba' });
  const handler = createEvolutionWebhook({
    store, evolution, webhookSecret: SECRET, loadCatalog: () => store.loadCatalog(), logger: { error() {} },
    settings: { price: 'COP 45.000', shopNumber: world.noAdmin ? undefined : ADMIN }
  });
  let counter = 0;
  /** `message` es un texto o el mensaje completo de WhatsApp. Devuelve lo que respondió el bot. */
  world.say = async (message, { id = `M${++counter}` } = {}) => {
    const res = { status(code) { world.code = code; return this; }, json() { return this; } };
    await handler({ headers: { 'x-webhook-secret': SECRET }, body: { data: { key: { id, remoteJid: `${ANA}@s.whatsapp.net`, fromMe: false }, message: typeof message === 'string' ? { conversation: message } : message } } }, res);
    return world.sent.at(-1);
  };
  world.photo = (options) => world.say({ imageMessage: { mimetype: 'image/jpeg', ...options?.media } }, options);
  world.step = () => [...world.rows.values()][0].conversation.step;
  world.enter = async () => { for (const text of ['hola', '1', '1']) await world.say(text); };
  /** Deja lista la recarga: falta responder "1" para enviarla. */
  world.fill = async () => {
    await world.enter();
    for (const text of ['1', '20.000']) await world.say(text);
    await world.photo({ id: 'FOTO' });
    return world.say('M-12345');
  };
  try { await run(world); } finally { globalThis.fetch = previousFetch; }
}

test('entiende los montos claros y rechaza los dudosos', () => {
  for (const [text, amount] of [['20000', 20000], ['20.000', 20000], ['$ 20,000', 20000], ['20 mil', 20000], ['1.200.000', 1200000], ['20000 pesos', 20000]]) assert.equal(parseAmount(text), amount, text);
  for (const text of ['', 'veinte', '-5000', '20.00', '20.000,50', '1e9', '99999999999', '5000 y 3000', '20,000.000']) assert.equal(parseAmount(text), null, text);
});

test('reconoce una imagen por su contenido, no por su nombre', () => {
  assert.equal(imageType(JPEG).extension, 'jpg');
  assert.equal(imageType(Buffer.from('RIFF0000WEBPVP8 ')).type, 'image/webp');
  for (const text of ['<html><script>', '%PDF-1.7', '<svg onload=', '', 'RIFF0000AVI ']) assert.equal(imageType(Buffer.from(text)), null, text);
});

test('conecta la cuenta: código, confirmación con el nombre y saldo', async () => {
  await withShop({}, async (world) => {
    await world.enter();
    assert.match(world.sent.at(-1), /Conectar mi WhatsApp[\s\S]*código de 8 números[\s\S]*no se lo des a nadie[\s\S]*Guardaremos tu número/);
    assert.match(await world.say('no tengo'), /son 8 números/);
    assert.match(await world.say('00000000'), /no sirve/);
    assert.match(await world.say('1234 5678'), /cuenta de \*Ana\* \(a•••@example\.com\)/);
    assert.equal(world.linked, false, 'todavía falta confirmar');
    assert.match(await world.say('tal vez'), /No reconocí/);
    assert.match(await world.say('1'), /quedó conectado[\s\S]*Saldo: \*\$1\.000\*/);
    assert.doesNotMatch(JSON.stringify([...world.rows.values()]), /12345678/, 'el código no se guarda');
  });
});

test('si la cuenta no es suya, responde que no y nada se conecta', async () => {
  for (const no of ['2', 'no', '0']) {
    await withShop({}, async (world) => {
      await world.enter();
      await world.say('12345678');
      assert.match(await world.say(no), /No conecté nada/);
      assert.deepEqual([world.linked, world.reserved], [false, false]);
    });
  }
});

test('recarga completa: queda pendiente, guarda la foto y avisa al administrador', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.enter();
    assert.match(await world.say('1'), /¿Cuánto vas a recargar\?[\s\S]*mínimo es \$1\.000/);
    assert.match(await world.say('500'), /debajo del mínimo/);
    assert.match(await world.say('20.000'), /Nequi[\s\S]*3000000000[\s\S]*Tienda Demo[\s\S]*\$20\.000/);
    assert.match(await world.say('ya pagué'), /falta la foto/);
    assert.match(await world.photo({ id: 'FOTO', media: { caption: 'hola' } }), /Recibí la foto/);
    assert.match(await world.say('no la encuentro'), /no parece un número/);
    assert.match(await world.say('M-12345'), /Monto: \*\$20\.000\*[\s\S]*Medio: Nequi[\s\S]*M-12345/);
    assert.deepEqual([world.files.size, world.topUps.length], [0, 0], 'sin confirmar no se guarda nada');

    assert.match(await world.say('1', { id: 'SI' }), /pendiente de revisión[\s\S]*Saldo: \*\$1\.000\*/);
    const [topUp] = world.topUps;
    assert.deepEqual([topUp.p_contacto, topUp.p_mensaje, topUp.p_monto, topUp.p_metodo, topUp.p_referencia], [`${ANA}@s.whatsapp.net`, 'SI', 20000, 'Nequi', 'M-12345']);
    assert.equal(topUp.p_huella, createHash('sha256').update(JPEG).digest('hex'));
    assert.match(topUp.p_comprobante, new RegExp(`^${CLIENT}/whatsapp-[0-9a-f]{32}\\.jpg$`));
    assert.deepEqual(world.files.get(topUp.p_comprobante), { bytes: JPEG, type: 'image/jpeg' });
    assert.ok(world.calls.includes('FOTO'));
    assert.equal(world.toAdmin.length, 1);
    assert.match(world.toAdmin[0], /Cliente: Ana Monto: 9\nMonto: 20\.000\nMedio: Nequi\nReferencia: M-12345/, 'el nombre no puede inventar renglones');
    const [row] = world.rows.values();
    assert.deepEqual([row.conversation.shop, row.conversation.data, row.name], [{}, {}, null], 'no queda nada de la recarga en el diálogo');
  });
});

test('con varios medios de pago pregunta por cuál, y se puede volver paso a paso', async () => {
  await withShop({ linked: true }, async (world) => {
    world.account.pagos = [NEQUI, BANK];
    await world.enter();
    await world.say('1');
    assert.match(await world.say('5000'), /\*1\.\* Nequi\n\*2\.\* Banco Demo/);
    assert.match(await world.say('7'), /No reconocí/);
    assert.match(await world.say('2'), /123-456/);
    await world.photo();
    assert.match(await world.say('no'), /sin referencia/);
    for (const step of ['reference', 'photo', 'method', 'amount', 'account', 'types']) {
      await world.say('0');
      assert.equal(world.step(), step);
    }
  });
});

test('si el medio de pago cambia mientras tanto, no muestra el dato viejo', async () => {
  await withShop({ linked: true }, async (world) => {
    world.account.pagos = [NEQUI, BANK];
    await world.enter();
    for (const text of ['1', '5000']) await world.say(text);
    world.account.pagos = [{ ...NEQUI, dato: '3111111111' }, BANK];
    const reply = await world.say('1');
    assert.match(reply, /cambió/);
    assert.doesNotMatch(reply, /3000000000/);
  });
});

test('solo acepta imágenes; un PDF o un audio piden una captura', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.enter();
    for (const text of ['1', '5000']) await world.say(text);
    for (const message of [{ documentMessage: { mimetype: 'application/pdf' } }, { audioMessage: {} }, { videoMessage: {} }]) assert.match(await world.say(message), /Solo puedo recibir imágenes/);
    assert.match(await world.say({ documentMessage: { mimetype: 'image/png' } }), /Recibí la foto/);
  });
});

test('una foto que no se puede abrir o no es imagen se pide otra vez, sin registrar nada', async () => {
  const bad = [() => new Response('no', { status: 404 }), () => json({}), () => json({ base64: Buffer.from('<html>').toString('base64') }), () => json({ base64: Buffer.concat([JPEG, Buffer.alloc(6 * 1024 * 1024)]).toString('base64') })];
  for (const media of bad) {
    await withShop({ linked: true, media }, async (world) => {
      await world.fill();
      assert.match(await world.say('1'), /No pude abrir esa foto[\s\S]*máximo 6 MB/);
      assert.deepEqual([world.step(), world.files.size, world.topUps.length, world.toAdmin.length], ['photo', 0, 0, 0]);
      world.media = () => json({ base64: JPEG.toString('base64') });
      await world.photo();
      await world.say('no');
      assert.match(await world.say('1'), /pendiente de revisión/);
    });
  }
});

test('si falla la respuesta, el reintento no duplica la recarga ni el aviso', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.fill();
    world.failSends = 1;
    await world.say('1', { id: 'SI' });
    assert.equal(world.code, 500);
    assert.match(await world.say('1', { id: 'SI' }), /pendiente de revisión/);
    await world.say('1', { id: 'SI' });
    assert.deepEqual([world.topUps.length, world.files.size, world.toAdmin.length], [1, 1, 1]);
  });
});

test('dos "sí" seguidos registran una sola recarga y no dejan fotos sobrantes', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.fill();
    await Promise.all([world.say('1', { id: 'A' }), world.say('1', { id: 'B' })]);
    assert.deepEqual([world.topUps.length, world.files.size, world.toAdmin.length], [1, 1, 1]);
    assert.ok(world.files.has(world.topUps[0].p_comprobante));
  });
});

test('explica cada rechazo de la base y borra la foto que no se usó', async () => {
  for (const [estado, message] of [['repetida', /ya se usó/], ['ya_pendiente', /ya estaba registrado/], ['muchas', /3 recargas pendientes/], ['cerrada', /está cerrada/], ['monto', /debajo del mínimo/]]) {
    await withShop({ linked: true, rpc: { bot_pedir_recarga: () => ({ estado }) } }, async (world) => {
      await world.fill();
      assert.match(await world.say('1'), message, estado);
      assert.deepEqual([world.files.size, world.toAdmin.length], [0, 0], estado);
    });
  }
});

test('si la base no responde, avisa, conserva el paso y no pierde lo escrito', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.fill();
    world.rpc.bot_pedir_recarga = () => new Response('caída', { status: 500 });
    assert.match(await world.say('1'), /no puedo consultar la tienda/);
    assert.equal(world.step(), 'top_up_confirm');
    assert.equal(world.toAdmin.length, 0);
    delete world.rpc.bot_pedir_recarga;
    assert.match(await world.say('1'), /pendiente de revisión/);
  });
});

test('si falla el aviso al administrador, la recarga y la respuesta siguen bien', async () => {
  await withShop({ linked: true, adminDown: true }, async (world) => {
    await world.fill();
    assert.match(await world.say('1'), /pendiente de revisión/);
    assert.deepEqual([world.code, world.errors.at(-1).source], [200, 'notify-top-up']);
  });
  await withShop({ linked: true, noAdmin: true }, async (world) => {
    await world.fill();
    await world.say('1');
    assert.deepEqual([world.topUps.length, world.toAdmin.length], [1, 0]);
  });
});

test('desconectar o cambiar de cuenta a mitad de la recarga la detiene', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.fill();
    world.account.cliente = '00000000-0000-4000-8000-000000000003';
    assert.match(await world.say('1'), /cuenta conectada cambió/);
    await world.say('1');
    world.linked = false;
    assert.match(await world.say('5000'), /ya no está conectado/);
    assert.deepEqual([world.topUps.length, world.files.size], [0, 0]);
  });
});

test('con la tienda cerrada o sin datos de pago se ve el saldo, pero no se recarga', async () => {
  for (const [change, message] of [[{ abierta: false, mensaje_cerrado: 'Volvemos mañana.' }, /cerrada por ahora\. Volvemos mañana\./], [{ pagos: [] }, /no tiene datos de pago/]]) {
    await withShop({ linked: true }, async (world) => {
      Object.assign(world.account, change);
      await world.enter();
      assert.match(world.sent.at(-1), /Saldo/);
      assert.match(await world.say('1'), message);
      assert.equal(world.step(), 'account');
    });
  }
});

test('cancelar no envía nada, y "menú" borra la recarga a medias', async () => {
  await withShop({ linked: true }, async (world) => {
    await world.fill();
    assert.match(await world.say('2'), /Cancelado/);
    await world.say('menú');
    await world.fill();
    await world.say('menú');
    assert.deepEqual([...world.rows.values()][0].conversation, { flow: 'menu', step: 'menu', data: {} });
    assert.deepEqual([world.topUps.length, world.files.size], [0, 0]);
  });
});
