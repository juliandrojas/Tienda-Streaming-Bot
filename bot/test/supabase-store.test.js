import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseConversationStore, redactPersonalData } from '../src/supabase-store.js';

const store = () => new SupabaseConversationStore({ url: 'https://example.supabase.co/', serviceRoleKey: 'service-role-key' });

async function withFetch(responses, run) {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options, body: options.body ? JSON.parse(options.body) : null });
    const next = typeof responses === 'function' ? responses(String(url)) : responses.shift();
    return next ?? new Response('[]', { status: 200 });
  };
  try { await run(calls); } finally { globalThis.fetch = previousFetch; }
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

const conversation = {
  step: 'completed',
  data: { name: 'Ana', need: 'Álgebra', material: 'Recibido', availability: 'Jueves 5 pm', scheduledAt: '2026-09-24T17:00:00-05:00', confirmedAt: '2026-09-17T17:00:00.000Z' }
};

test('crea la conversación de un contacto nuevo con versión 1', async () => {
  await withFetch([new Response(null, { status: 201 })], async (calls) => {
    assert.equal(await store().save('573001112233', conversation, null), 1);
    assert.equal(calls[0].url, 'https://example.supabase.co/rest/v1/conversations');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].body.contact, '573001112233');
    assert.equal(calls[0].body.name, 'Ana');
    assert.equal(calls[0].body.scheduled_at, '2026-09-24T17:00:00-05:00');
    assert.equal(calls[0].body.confirmed, true);
    assert.equal(calls[0].body.version, 1);
  });
});

test('detecta que otro mensaje creó la conversación primero', async () => {
  await withFetch([new Response('duplicate', { status: 409 })], async () => {
    assert.equal(await store().save('573001112233', conversation, null), null);
  });
});

test('actualiza solo si la versión no cambió (bloqueo optimista)', async () => {
  await withFetch([json([{ contact: '573001112233' }]), json([])], async (calls) => {
    assert.equal(await store().save('573001112233', conversation, 4), 5);
    assert.match(calls[0].url, /conversations\?contact=eq\.573001112233&version=eq\.4/);
    assert.equal(calls[0].options.method, 'PATCH');
    assert.equal(calls[0].body.version, 5);
    assert.equal(await store().save('573001112233', conversation, 4), null, 'sin filas actualizadas = conflicto');
  });
});

test('lee el diálogo con su versión', async () => {
  await withFetch([json([{ conversation, version: 3 }]), json([])], async () => {
    assert.deepEqual(await store().load('573001112233'), { conversation, version: 3 });
    assert.deepEqual(await store().load('573001112233'), { conversation: undefined, version: null });
  });
});

test('reclama un mensaje solo cuando Supabase lo inserta por primera vez', async () => {
  await withFetch([json([{ message_id: 'ABC123' }], 201), json([], 201)], async () => {
    assert.equal(await store().claimMessage('ABC123'), true);
    assert.equal(await store().claimMessage('ABC123'), false);
  });
});

test('guarda la solicitud en tutoring_requests y reutiliza la existente en un reintento', async () => {
  await withFetch([
    json([{ id: 7, calendar_event_id: null }], 201),
    json([], 201),
    json([{ id: 7, calendar_event_id: 'evento-123', tutor_notified_at: '2026-09-17T17:00:00Z' }])
  ], async (calls) => {
    const data = { ...conversation.data, privacyAcceptedAt: '2026-09-17T16:00:00.000Z' };
    assert.deepEqual(await store().saveRequest('573001112233', data, 'MSG1'), { id: 7, calendar_event_id: null });
    assert.equal(calls[0].url, 'https://example.supabase.co/rest/v1/tutoring_requests?on_conflict=message_id');
    assert.equal(calls[0].body.contact, '573001112233');
    assert.equal(calls[0].body.message_id, 'MSG1');
    assert.equal(calls[0].body.privacy_accepted_at, '2026-09-17T16:00:00.000Z');

    const existing = await store().saveRequest('573001112233', data, 'MSG1');
    assert.equal(existing.tutor_notified_at, '2026-09-17T17:00:00Z');
    assert.match(calls[2].url, /tutoring_requests\?message_id=eq\.MSG1/);
  });
});

test('busca cruces de horario de una hora con otros contactos', async () => {
  await withFetch([json([{ id: 1 }])], async (calls) => {
    assert.equal(await store().isSlotTaken('2026-09-24T17:00:00-05:00', '573001112233'), true);
    assert.match(calls[0].url, /scheduled_at=gt\.2026-09-24T21:00:00\.000Z/);
    assert.match(calls[0].url, /scheduled_at=lt\.2026-09-24T23:00:00\.000Z/);
    assert.match(calls[0].url, /contact=neq\.573001112233/);
  });
});

test('el panel combina solicitudes confirmadas y diálogos en curso', async () => {
  await withFetch((url) => (url.includes('tutoring_requests')
    ? json([{ id: 1, contact: 'a', name: 'Ana', updated_at: '2026-09-17T10:00:00Z', calendar_event_id: 'ev' }])
    : json([{ contact: 'b', name: 'Beto', updated_at: '2026-09-18T10:00:00Z' }])), async () => {
    const list = await store().listRequests();
    assert.deepEqual(list.map((request) => [request.name, request.confirmed]), [['Beto', false], ['Ana', true]]);
  });
});

test('la retención borra datos viejos y solo toca solicitudes si se configura', async () => {
  const now = new Date('2026-12-01T00:00:00Z');
  await withFetch(() => new Response(null, { status: 204 }), async (calls) => {
    await store().purgeExpired({ now });
    assert.equal(calls.length, 4);
    assert.ok(calls.every((call) => call.options.method === 'DELETE'));
    assert.ok(calls.some((call) => call.url.includes('processed_messages?processed_at=lt.2026-11-01')));
    assert.ok(!calls.some((call) => call.url.includes('tutoring_requests')));
  });
  await withFetch(() => new Response(null, { status: 204 }), async (calls) => {
    await store().purgeExpired({ now, retention: { requests: 365 } });
    assert.ok(calls.some((call) => call.url.includes('tutoring_requests?created_at=lt.2025-12-01')));
  });
});

test('los errores se registran sin números de teléfono', async () => {
  assert.equal(redactPersonalData('Evolution 400: número 573001112233@s.whatsapp.net inválido'), 'Evolution 400: número [contacto] inválido');
  assert.equal(redactPersonalData('enviar a +573001112233 falló'), 'enviar a [número] falló');
  await withFetch([new Response(null, { status: 201 })], async (calls) => {
    await store().logError({ source: 'webhook', message: 'Fallo con 573001112233' });
    assert.equal(calls[0].body.message, 'Fallo con [número]');
  });
});
