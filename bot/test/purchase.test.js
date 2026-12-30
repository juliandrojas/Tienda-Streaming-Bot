import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseConversationStore } from '../src/supabase-store.js';
import { createEvolutionWebhook } from '../src/webhook.js';

const SECRET = 'secreto-prueba';
const CONTACT = '573001112233@s.whatsapp.net';
const ADMIN = '573009998877';
const ANA = '00000000-0000-4000-8000-000000000002';
const URL_SHOP = 'https://tienda.example';
const MONEY = { moneda_simbolo: '$', moneda_locale: 'es-CO', url: URL_SHOP };
const evolution = { baseUrl: 'https://evolution.example.com', apiKey: 'key', instance: 'kazu' };
const down = () => { throw new Error('caída'); };

/** El bot de verdad con una tienda en memoria que cobra como la base: una vez por intento. */
async function withShop(options, run) {
  const world = {
    sent: [], toAdmin: [], errors: [], orders: [], requests: [], calls: [], claimed: new Set(), row: undefined, version: null,
    client: ANA, linked: true, open: true, buying: true, balance: 12000, recent: null, failSends: 0,
    products: [
      { id: 11, nombre: 'Cine', tipo: 'pantalla', precio: 5000, precio_antes: null, nota: '', dias: 30, pide_correo: false, disponible: true },
      { id: 12, nombre: 'Series', tipo: 'pantalla', precio: 8000, precio_antes: null, nota: '', dias: 30, pide_correo: false, disponible: true }
    ],
    discount: 0, items: [], ...options
  };
  const who = (estado) => ({ ...MONEY, estado, cliente: world.client, nombre: 'Ana\nTotal: 1', saldo: world.balance });
  const blocked = () => (!world.buying ? 'apagado' : !world.linked ? 'sin_conectar' : !world.open ? 'cerrada' : null);
  const store = {
    claimMessage: async (id) => (world.claimed.has(id) ? false : Boolean(world.claimed.add(id))),
    releaseMessage: async (id) => { world.claimed.delete(id); },
    load: async () => structuredClone({ conversation: world.row, version: world.version }),
    save: async (_contact, conversation, version) => {
      if (version !== world.version) return null;
      world.row = structuredClone(conversation);
      world.version = (version ?? 0) + 1;
      return world.version;
    },
    restore: async (_contact, previous) => { world.row = previous; world.version += 1; },
    logError: async (error) => { world.errors.push(error); },
    loadCatalog: async () => ({ ...MONEY, nombre: 'Tienda Demo', abierta: world.open, mensaje_cerrado: '', cuentas: true, compras: world.buying, productos: world.products }),
    shopAccount: async () => (world.linked ? { ...who('conectado'), nombre: 'Ana', abierta: world.open, pagos: [], recargas: [], recarga_minima: 1000 } : { estado: 'sin_conectar', url: URL_SHOP }),
    quotePurchase: async (contact, id) => {
      assert.equal(contact, CONTACT);
      const product = world.products.find((item) => item.id === id);
      if (blocked()) return who(blocked());
      if (!product) return who('no_esta');
      return { ...who(product.disponible ? 'ok' : 'agotado'), producto: id, producto_nombre: product.nombre, dias: product.dias, pide_correo: product.pide_correo, precio: product.precio, descuento: world.discount, total: product.precio - world.discount, reciente: world.recent };
    },
    buyProduct: async (contact, order) => {
      world.calls.push(order);
      if (order.client !== world.client) return { estado: 'otra_cuenta' };
      const product = world.products.find((item) => item.id === order.product);
      const bought = (item, nueva) => ({ ...who('comprado'), nueva, pedido: item.pedido, total: item.total, producto_nombre: product.nombre, pide_correo: product.pide_correo });
      const quote = await store.quotePurchase(contact, order.product);
      // Desde aquí no hay esperas: como el bloqueo por cliente de la base.
      const before = world.orders.find((item) => item.attempt === order.attempt);
      if (before) return bought(before, false);
      if (quote.estado !== 'ok') return quote;
      if (quote.total !== order.total) return { ...quote, estado: 'precio' };
      if (world.balance < quote.total) return { ...quote, estado: 'saldo' };
      world.balance -= quote.total;
      world.orders.push({ ...order, pedido: world.orders.length + 1 });
      return bought(world.orders.at(-1), true);
    },
    renewableItems: async () => (blocked() ? who(blocked()) : { ...who('ok'), comprometido: world.requests.reduce((sum, item) => sum + item.price, 0), cuentas: world.items.map((item) => ({ ...item, pedida: world.requests.some((entry) => entry.item === item.id) })) }),
    requestRenewal: async (_contact, renewal) => {
      if (world.requests.some((item) => item.attempt === renewal.attempt)) return { ...who('pendiente'), nueva: false };
      const info = await store.renewableItems();
      if (info.estado !== 'ok') return info;
      const item = info.cuentas.find((entry) => entry.id === renewal.item);
      if (item.pedida) return { ...info, estado: 'ya_pedida' };
      if (item.precio !== renewal.price) return { ...info, estado: 'precio' };
      world.requests.push(renewal);
      return { ...info, estado: 'pendiente', nueva: true };
    }
  };
  world.store = store;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (_url, request) => {
    const body = JSON.parse(request.body);
    if (body.number === ADMIN) { world.toAdmin.push(body.text); return new Response('{}', { status: world.adminDown ? 500 : 200 }); }
    if (world.failSends > 0) { world.failSends -= 1; return new Response('caído', { status: 503 }); }
    world.sent.push(body.text);
    return new Response('{}');
  };
  const handler = createEvolutionWebhook({ store, evolution, webhookSecret: SECRET, loadCatalog: store.loadCatalog, logger: { error() {} }, settings: { price: 'COP 45.000', shopNumber: ADMIN } });
  let counter = 0;
  world.say = async (message, id = `M${++counter}`) => {
    const res = { status(code) { world.code = code; return this; }, json() { return this; } };
    await handler({ headers: { 'x-webhook-secret': SECRET }, body: { data: { key: { id, remoteJid: CONTACT, fromMe: false }, message: typeof message === 'string' ? { conversation: message } : message } } }, res);
    return world.sent.at(-1);
  };
  /** Deja en pantalla el resumen del primer producto. */
  world.toConfirm = async () => { for (const text of ['hola', '1', '1', '1', '1']) await world.say(text); return world.sent.at(-1); };
  world.toRenewals = async () => { for (const text of ['hola', '1', '3']) await world.say(text); return world.sent.at(-1); };
  try { await run(world); } finally { globalThis.fetch = previousFetch; }
}
const item = (id, extra) => ({ id, pedido: id * 10, nombre: 'Cine', precio: 5000, dias: 30, vence: '05/01', quedan: 3, ...extra });

test('compra completa: resumen, confirmación, enlace y aviso, sin claves', async () => {
  await withShop({ discount: 350 }, async (world) => {
    for (const text of ['hola', '1', '1']) await world.say(text);
    assert.match(await world.say('1'), /\*Cine\*[\s\S]*\*1\.\* Comprar/);
    assert.match(await world.say('1'), /Precio: \$5\.000\nDescuento: -\$350\nTotal: \*\$4\.650\*\nTu saldo: \$12\.000 → te quedan \$7\.350[\s\S]*Sí, comprar/);
    assert.equal(world.orders.length, 0, 'sin confirmar no se compra');
    const reply = await world.say('1');
    assert.match(reply, /pedido #1\) por \$4\.650\. Tu saldo es \$7\.350[\s\S]*Mis compras[\s\S]*https:\/\/tienda\.example\/\?ver=compras/);
    assert.deepEqual([world.orders[0].product, world.orders[0].total, world.orders[0].client], [11, 4650, ANA]);
    assert.equal(world.toAdmin.length, 1);
    assert.match(world.toAdmin[0], /pedido #1\)\nCliente: Ana Total: 1\nProducto: Cine\nTotal: 4\.650$/, 'el nombre no puede inventar renglones');
    assert.deepEqual(world.row.shop, {});
    assert.match(await world.say('0'), /¿Qué quieres ver\?/);
  });
});

test('si falla la respuesta de WhatsApp, el reintento no cobra ni avisa otra vez', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    world.failSends = 1;
    await world.say('1', 'SI');
    assert.equal(world.code, 500);
    assert.match(await world.say('1', 'SI'), /¡Listo!/);
    await world.say('1', 'SI');
    assert.deepEqual([world.orders.length, world.balance, world.toAdmin.length], [1, 7000, 1]);
  });
});

test('si la base compra pero su respuesta se pierde, contestar "1" otra vez no cobra de nuevo', async () => {
  for (const answer of ['1', '2', '0', '¿y entonces?']) {
    await withShop({ balance: 5000 }, async (world) => {
      await world.toConfirm();
      const { buyProduct } = world.store;
      world.store.buyProduct = async (...args) => { await buyProduct(...args); down(); };
      assert.match(await world.say('1'), /no se cobra ni se registra dos veces/);
      world.store.buyProduct = buyProduct;
      assert.match(await world.say(answer), /¡Listo![\s\S]*pedido #1/, answer);
      assert.deepEqual([world.orders.length, world.balance], [1, 0], answer);
    });
  }
});

test('si la base no compró, cancelar después de la duda no compra', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    const { buyProduct } = world.store;
    world.store.buyProduct = down;
    await world.say('1');
    world.store.buyProduct = buyProduct;
    assert.match(await world.say('2'), /No compré nada/);
    assert.deepEqual([world.orders.length, world.balance], [0, 12000]);
  });
});

test('dos "1" seguidos compran una sola', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    await Promise.all([world.say('1'), world.say('1')]);
    assert.deepEqual([world.orders.length, world.toAdmin.length, world.balance], [1, 1, 7000]);
    assert.deepEqual([world.calls.length, new Set(world.calls.map((order) => order.attempt)).size], [2, 1], 'los dos llegaron a la base con el mismo intento');
  });
});

test('comprar otra vez es otro intento, y recuerda la compra reciente', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    await world.say('1');
    world.recent = 1;
    assert.match(await world.toConfirm(), /ya compraste este producto \(pedido #1\)[\s\S]*compras \*otro\*/);
    await world.say('1');
    assert.equal(new Set(world.orders.map((order) => order.attempt)).size, 2);
  });
});

test('sin saldo suficiente dice cuánto falta y ofrece recargar', async () => {
  await withShop({ balance: 1500 }, async (world) => {
    assert.match(await world.toConfirm(), /te faltan \*\$3\.500\*[\s\S]*No te cobré nada[\s\S]*Recargar saldo/i);
    assert.equal(world.row.step, 'account');
  });
  await withShop({}, async (world) => {
    await world.toConfirm();
    world.balance = 100;
    assert.match(await world.say('1'), /Te faltan \*\$4\.900\*/);
    assert.equal(world.orders.length, 0);
  });
});

test('si el precio cambia, muestra el nuevo y pide confirmar otra vez', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    world.products[0].precio = 6000;
    assert.match(await world.say('1'), /El precio cambió\. No te cobré nada[\s\S]*Total: \*\$6\.000\*/);
    assert.equal(world.orders.length, 0);
    await world.say('1');
    assert.equal(world.orders[0].total, 6000);
  });
});

test('agotado, cerrada, apagada, retirado o cuenta distinta: explica y no cobra', async () => {
  for (const [change, message] of [
    [(world) => { world.products[0].disponible = false; }, /se agotó\. No te cobré/], [(world) => { world.open = false; }, /No te cobré nada[\s\S]*cerrada/],
    [(world) => { world.buying = false; }, /apagadas/], [(world) => { world.products.shift(); }, /ya no está disponible/],
    [(world) => { world.linked = false; world.client = null; }, /cuenta conectada cambió/], [(world) => { world.client = 'otra'; }, /cuenta conectada cambió/]
  ]) {
    await withShop({}, async (world) => {
      await world.toConfirm();
      change(world);
      assert.match(await world.say('1'), message);
      assert.deepEqual([world.orders.length, world.balance, world.toAdmin.length], [0, 12000, 0], String(change));
    });
  }
});

test('sin WhatsApp conectado, comprar lleva a conectar la cuenta', async () => {
  await withShop({ linked: false }, async (world) => {
    assert.match(await world.toConfirm(), /primero conecta tu cuenta[\s\S]*código de 8 números/);
    assert.equal(world.row.step, 'link');
  });
});

test('un producto que se activa por correo lo pide antes de cobrar', async () => {
  await withShop({}, async (world) => {
    world.products[0].pide_correo = true;
    assert.match(await world.toConfirm(), /Escribe el correo/);
    for (const text of ['no sé', 'ana@', 'ana@x', 'ana y beto@x.com']) assert.match(await world.say(text), /no parece un correo/, text);
    assert.match(await world.say('Ana@Correo.example'), /Correo para activarlo: ana@correo\.example/);
    assert.match(await world.say('1'), /activará en el correo que escribiste/);
    assert.equal(world.orders[0].email, 'ana@correo.example');
    assert.match(world.toAdmin[0], /Falta activarla/);
    assert.doesNotMatch(world.toAdmin[0] + JSON.stringify(world.row), /correo\.example/, 'el correo no se queda en el diálogo ni en el aviso');
  });
});

test('una foto, aunque diga "1", no confirma; cancelar y "menú" tampoco compran', async () => {
  await withShop({}, async (world) => {
    await world.toConfirm();
    assert.match(await world.say({ imageMessage: { mimetype: 'image/jpeg', caption: '1' } }), /No reconocí/);
    assert.match(await world.say('2'), /Cancelado\. No compré nada/);
    await world.toConfirm();
    await world.say('menú');
    assert.deepEqual([world.orders.length, world.row], [0, { flow: 'menu', step: 'menu', data: {} }]);
  });
});

test('con las compras apagadas el catálogo sigue siendo solo para mirar', async () => {
  await withShop({ buying: false }, async (world) => {
    for (const text of ['hola', '1']) await world.say(text);
    assert.doesNotMatch(world.sent.at(-1), /Renovar/);
    for (const text of ['1', '2']) await world.say(text);
    assert.match(world.sent.at(-1), /entra a la tienda: https/);
    assert.match(await world.say('1'), /\*Cine\*/, 'el número sigue siendo el de la lista');
  });
});

test('renovar: se pide, no se cobra, y avisa que falta aprobarla', async () => {
  await withShop({ items: [item(1), item(2, { quedan: -2, vence: '28/12' }), item(3, { quedan: 0 })] }, async (world) => {
    assert.match(await world.toRenewals(), /pedido #10\nvence el 05\/01 \(quedan 3 días\) · \$5\.000[\s\S]*venció el 28\/12[\s\S]*vence hoy/);
    assert.match(await world.say('9'), /No reconocí/);
    assert.match(await world.say('1'), /no te cobro[\s\S]*Sí, pedirla/);
    assert.match(await world.say('quizá'), /No reconocí/);
    assert.match(await world.say('1'), /pendiente de aprobación\*: deja \$5\.000/);
    assert.deepEqual([world.balance, world.requests.length, world.toAdmin.length], [12000, 1, 1]);
    assert.match(world.toAdmin[0], /Renovación por aprobar[\s\S]*pedido #10[\s\S]*Todavía no se cobró/);
    assert.match(await world.toRenewals(), /ya pedida, en revisión/);
    assert.match(await world.say('1'), /ya la pediste/);
    await world.say('2');
    await world.say('1');
    await world.toRenewals();
    assert.match(await world.say('3'), /tienes \$2\.000 disponibles/, 'cuenta lo prometido en las otras');
    assert.equal(world.requests.length, 2);
  });
});

test('una renovación tampoco se pide dos veces si la respuesta se pierde', async () => {
  await withShop({ items: [item(1)] }, async (world) => {
    await world.toRenewals();
    await world.say('1');
    const { requestRenewal } = world.store;
    world.store.requestRenewal = async (...args) => { await requestRenewal(...args); down(); };
    assert.match(await world.say('1'), /no se cobra ni se registra dos veces/);
    world.store.requestRenewal = requestRenewal;
    assert.match(await world.say('1'), /pendiente de aprobación/);
    assert.equal(world.requests.length, 1);
  });
});

test('sin cuentas por vencer lo dice, y si falla el aviso al administrador todo sigue', async () => {
  await withShop({ adminDown: true }, async (world) => {
    assert.match(await world.toRenewals(), /No tienes cuentas para renovar/);
    await world.toConfirm();
    assert.match(await world.say('1'), /¡Listo!/);
    assert.deepEqual([world.code, world.errors.at(-1).source], [200, 'notify-purchase']);
  });
});

test('llama a la base con los nombres que ella espera', async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, request) => { calls.push([new URL(url).pathname.split('/').at(-1), JSON.parse(request.body)]); return new Response('{"estado":"ok"}'); };
  try {
    const store = new SupabaseConversationStore({ url: 'https://example.supabase.co', serviceRoleKey: 'llave-prueba' });
    await store.quotePurchase('c', 1);
    await store.buyProduct('c', { client: 'u', product: 1, total: 5, attempt: 'i' });
    await store.renewableItems('c');
    await store.requestRenewal('c', { client: 'u', item: 2, price: 5, attempt: 'i' });
  } finally { globalThis.fetch = previousFetch; }
  assert.deepEqual(calls, [
    ['bot_cotizar', { p_contacto: 'c', p_producto: 1 }],
    ['bot_comprar', { p_contacto: 'c', p_cliente: 'u', p_producto: 1, p_total: 5, p_intento: 'i', p_correo: null }],
    ['bot_renovables', { p_contacto: 'c' }],
    ['bot_pedir_renovacion', { p_contacto: 'c', p_cliente: 'u', p_item: 2, p_precio: 5, p_intento: 'i' }]
  ]);
});
