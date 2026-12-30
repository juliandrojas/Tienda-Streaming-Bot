import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvolutionWebhook } from '../src/webhook.js';

const SECRET = 'secreto-prueba';
const evolution = { baseUrl: 'https://evolution.example.com', apiKey: 'key', instance: 'kazu' };
const calendar = { calendarId: 'tutor@example.com', accessToken: 'token-prueba' };
const confirmationStep = {
  step: 'confirmation',
  data: { name: 'Ana', need: 'Álgebra', availability: 'Jueves 24 de septiembre de 2026, 5:00 p. m.', scheduledAt: '2026-09-24T17:00:00-05:00', material: 'Sin adjuntos' }
};

function responseRecorder() {
  return {
    code: null,
    body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function incoming(id, message, remoteJid = '573001112233@s.whatsapp.net') {
  return {
    headers: { 'x-webhook-secret': SECRET },
    body: { data: { key: { id, remoteJid, fromMe: false }, message: typeof message === 'string' ? { conversation: message } : message } }
  };
}

/** Almacenamiento en memoria con el mismo contrato que SupabaseConversationStore. */
function memoryStore(initial, { takenSlots = [] } = {}) {
  const state = { conversation: initial, version: initial ? 1 : null, claimed: new Set(), requests: [], errors: [] };
  return {
    state,
    async claimMessage(id) { if (state.claimed.has(id)) return false; state.claimed.add(id); return true; },
    async releaseMessage(id) { state.claimed.delete(id); },
    async load() { return { conversation: structuredClone(state.conversation), version: state.version }; },
    async save(_contact, conversation, expectedVersion) {
      if (expectedVersion !== state.version) return null;
      state.conversation = structuredClone(conversation);
      state.version = (expectedVersion ?? 0) + 1;
      return state.version;
    },
    async restore(_contact, previous, currentVersion) {
      if (currentVersion !== state.version) return;
      state.conversation = previous;
      state.version = previous === undefined ? null : currentVersion + 1;
    },
    async isSlotTaken(scheduledAt) { return takenSlots.includes(scheduledAt); },
    async saveRequest(contact, data, messageId) {
      const existing = state.requests.find((request) => messageId && request.message_id === messageId);
      if (existing) return existing;
      const request = { id: state.requests.length + 1, contact, ...structuredClone(data), message_id: messageId, calendar_event_id: null, tutor_notified_at: null };
      state.requests.push(request);
      return request;
    },
    async setCalendarEvent(id, eventId) { state.requests.find((request) => request.id === id).calendar_event_id = eventId; },
    async markTutorNotified(id) { state.requests.find((request) => request.id === id).tutor_notified_at = 'ahora'; },
    async logError(entry) { state.errors.push(entry); }
  };
}

/** Reemplaza fetch: registra las llamadas y responde según la URL. */
async function withFetch(route, run) {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const call = { url: String(url), options, body: options.body ? JSON.parse(options.body) : null };
    calls.push(call);
    return (await route?.(call)) ?? new Response('{}', { status: 200 });
  };
  try { await run(calls); } finally { globalThis.fetch = previousFetch; }
}

const silentLogger = { error() {} };
const sentTexts = (calls) => calls.filter((call) => call.url.includes('/message/send')).map((call) => call.body);

test('rechaza un webhook sin el secreto configurado', async () => {
  const handler = createEvolutionWebhook({ store: {}, settings: {}, evolution: {}, webhookSecret: SECRET });
  const response = responseRecorder();
  await handler({ body: {}, headers: {} }, response);
  assert.equal(response.code, 401);
});

test('rechaza todo si no hay secreto configurado', async () => {
  const handler = createEvolutionWebhook({ store: {}, settings: {}, evolution: {} });
  const response = responseRecorder();
  await handler(incoming('X', 'hola'), response);
  assert.equal(response.code, 401);
});

test('ignora un reintento con el mismo identificador de WhatsApp', async () => {
  await withFetch(null, async (calls) => {
    const store = memoryStore(undefined);
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000' }, evolution, webhookSecret: SECRET });
    const first = responseRecorder();
    await handler(incoming('ABC123', 'hola'), first);
    const retry = responseRecorder();
    await handler(incoming('ABC123', 'hola'), retry);

    assert.equal(first.code, 200);
    assert.deepEqual(retry.body, { ok: true, ignored: true, duplicate: true });
    assert.equal(store.state.version, 1);
    assert.equal(sentTexts(calls).length, 1);
  });
});

test('ignora los estados de WhatsApp', async () => {
  const handler = createEvolutionWebhook({ store: {}, settings: {}, evolution, webhookSecret: SECRET });
  const response = responseRecorder();
  await handler(incoming('S1', 'mi estado', 'status@broadcast'), response);
  assert.deepEqual(response.body, { ok: true, ignored: true });
});

test('avisa al tutor con el número limpio cuando una solicitud queda confirmada', async () => {
  await withFetch(null, async (calls) => {
    const store = memoryStore(structuredClone(confirmationStep));
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000', tutorNumber: '573009999999' }, evolution, webhookSecret: SECRET });
    const response = responseRecorder();
    await handler(incoming('CONFIRM1', 'sí'), response);

    assert.equal(response.code, 200);
    const [tutor, student] = sentTexts(calls);
    assert.equal(tutor.number, '573009999999');
    assert.match(tutor.text, /Nueva tutoría confirmada/);
    assert.match(tutor.text, /Contacto: 573001112233\n/);
    assert.match(student.text, /Solicitud confirmada/);
    assert.equal(store.state.requests[0].tutor_notified_at, 'ahora');
  });
});

test('crea el evento en Google Calendar al confirmar y lo asocia a la solicitud', async () => {
  await withFetch((call) => (call.url.includes('googleapis.com/calendar') ? new Response(JSON.stringify({ id: 'evento-123' }), { status: 200 }) : null), async (calls) => {
    const store = memoryStore(structuredClone(confirmationStep));
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000' }, evolution, calendar, webhookSecret: SECRET });
    await handler(incoming('CONFIRM-CAL', 'sí'), responseRecorder());

    const calendarCall = calls.find((call) => call.url.includes('googleapis.com/calendar'));
    assert.ok(calendarCall, 'debió llamar a Google Calendar');
    assert.match(calendarCall.url, /calendars\/tutor%40example\.com\/events/);
    assert.equal(calendarCall.options.headers.Authorization, 'Bearer token-prueba');
    assert.match(calendarCall.body.description, /Contacto: 573001112233\n/);
    assert.equal(store.state.requests[0].calendar_event_id, 'evento-123');
  });
});

test('escribir "hola" después de confirmar no borra la solicitud confirmada', async () => {
  await withFetch(null, async () => {
    const store = memoryStore(structuredClone(confirmationStep));
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000' }, evolution, webhookSecret: SECRET });
    await handler(incoming('CONFIRM-HOLA', 'sí'), responseRecorder());
    await handler(incoming('HOLA-DESPUES', 'hola'), responseRecorder());

    assert.equal(store.state.conversation.step, 'contact');
    assert.equal(store.state.requests.length, 1);
    assert.equal(store.state.requests[0].name, 'Ana');
  });
});

test('si falla la respuesta al estudiante, el diálogo no avanza y el reintento funciona', async () => {
  let failNext = true;
  await withFetch((call) => {
    if (call.url.includes('/message/send') && failNext) { failNext = false; return new Response('caído', { status: 503 }); }
    return null;
  }, async (calls) => {
    const store = memoryStore({ step: 'contact', data: {} });
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000' }, evolution, webhookSecret: SECRET, logger: silentLogger });
    const failed = responseRecorder();
    await handler(incoming('NOMBRE', 'Ana'), failed);
    assert.equal(failed.code, 500);
    assert.equal(store.state.conversation.step, 'contact', 'el diálogo debe volver al paso anterior');

    const retry = responseRecorder();
    await handler(incoming('NOMBRE', 'Ana'), retry);
    assert.equal(retry.code, 200);
    assert.equal(store.state.conversation.step, 'need');
    assert.equal(store.state.conversation.data.name, 'Ana');
    assert.equal(sentTexts(calls).length, 2);
  });
});

test('si falla el aviso al tutor, el reintento lo envía y no duplica la solicitud ni el evento', async () => {
  let tutorFailures = 1;
  let calendarCalls = 0;
  await withFetch((call) => {
    if (call.url.includes('googleapis.com/calendar')) { calendarCalls += 1; return new Response(JSON.stringify({ id: 'evento-1' }), { status: 200 }); }
    if (call.body?.number === '573009999999' && tutorFailures > 0) { tutorFailures -= 1; return new Response('caído', { status: 503 }); }
    return null;
  }, async (calls) => {
    const store = memoryStore(structuredClone(confirmationStep));
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000', tutorNumber: '573009999999' }, evolution, calendar, webhookSecret: SECRET, logger: silentLogger });
    const failed = responseRecorder();
    await handler(incoming('CONFIRM-T', 'sí'), failed);
    assert.equal(failed.code, 500);
    assert.equal(store.state.conversation.step, 'confirmation');

    const retry = responseRecorder();
    await handler(incoming('CONFIRM-T', 'sí'), retry);
    assert.equal(retry.code, 200);
    assert.equal(store.state.requests.length, 1);
    assert.equal(calendarCalls, 1);
    assert.equal(sentTexts(calls).filter((body) => body.number === '573009999999' && /Nueva tutoría/.test(body.text)).length, 2, 'un intento fallido y uno exitoso');
    assert.equal(store.state.requests[0].tutor_notified_at, 'ahora');
  });
});

test('varios adjuntos simultáneos se conservan todos', async () => {
  await withFetch(null, async () => {
    const store = memoryStore({ step: 'material', data: { name: 'Ana', need: 'Álgebra' } });
    // Simula la carrera: todos leen el mismo estado antes de que alguno guarde.
    const originalLoad = store.load;
    let pendingLoads = [];
    store.load = async (contact) => {
      const snapshot = await originalLoad(contact);
      if (pendingLoads.length < 3) {
        await new Promise((resolve) => { pendingLoads.push(resolve); if (pendingLoads.length === 3) pendingLoads.forEach((release) => release()); });
      }
      return snapshot;
    };
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000' }, evolution, webhookSecret: SECRET });
    const photo = (id) => incoming(id, { imageMessage: { mimetype: 'image/jpeg' } });
    await Promise.all(['F1', 'F2', 'F3'].map((id) => handler(photo(id), responseRecorder())));

    assert.equal(store.state.conversation.data.materials.length, 3);
    assert.equal(store.state.conversation.data.material, '3 adjunto(s)');
  });
});

test('no confirma un horario que ya tomó otro estudiante', async () => {
  await withFetch(null, async (calls) => {
    const store = memoryStore(structuredClone(confirmationStep), { takenSlots: ['2026-09-24T17:00:00-05:00'] });
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000', tutorNumber: '573009999999' }, evolution, webhookSecret: SECRET });
    await handler(incoming('CONFIRM-TAKEN', 'sí'), responseRecorder());

    assert.equal(store.state.requests.length, 0);
    assert.equal(store.state.conversation.step, 'availability');
    assert.match(sentTexts(calls)[0].text, /ya está reservado/);
  });
});

test('reenvía al tutor los archivos del estudiante', async () => {
  await withFetch((call) => (call.url.includes('getBase64FromMediaMessage')
    ? new Response(JSON.stringify({ base64: 'QUJD', mimetype: 'application/pdf' }), { status: 200 })
    : null), async (calls) => {
    const data = { ...confirmationStep.data, material: '1 adjunto(s)', materials: [{ type: 'documento', name: 'taller.pdf', mimeType: 'application/pdf', messageId: 'DOC1' }] };
    const store = memoryStore({ step: 'confirmation', data });
    const handler = createEvolutionWebhook({ store, settings: { price: 'COP 45.000', tutorNumber: '573009999999' }, evolution, webhookSecret: SECRET });
    await handler(incoming('CONFIRM-FILES', 'sí'), responseRecorder());

    const download = calls.find((call) => call.url.includes('getBase64FromMediaMessage'));
    assert.equal(download.body.message.key.id, 'DOC1');
    const media = calls.find((call) => call.url.includes('/message/sendMedia/'));
    assert.equal(media.body.number, '573009999999');
    assert.equal(media.body.mediatype, 'document');
    assert.equal(media.body.media, 'QUJD');
    assert.equal(media.body.fileName, 'taller.pdf');
  });
});

test('modo ensayo: contesta a los números de la lista y no toca nada de los demás', async () => {
  const store = memoryStore();
  const handler = createEvolutionWebhook({ store, evolution, settings: { price: 'x', testNumbers: ['573001112233'] }, webhookSecret: SECRET, logger: silentLogger });
  await withFetch(null, async (calls) => {
    const others = [
      incoming('E1', 'hola', '573009998877@s.whatsapp.net'),
      incoming('E2', { imageMessage: { mimetype: 'image/jpeg' } }, '573009998877@s.whatsapp.net'),
      incoming('E3', 'hola', '123456789012345@lid')
    ];
    for (const request of others) {
      const response = responseRecorder();
      await handler(request, response);
      assert.deepEqual([response.code, response.body.ignored], [200, true]);
    }
    assert.equal(calls.length, 0);
    assert.deepEqual([store.state.conversation, store.state.claimed.size, store.state.errors.length], [undefined, 0, 0]);

    const hidden = incoming('E4', 'hola', '123456789012345@lid');
    hidden.body.data.key.remoteJidAlt = '573001112233@s.whatsapp.net';
    for (const request of [hidden, incoming('E5', 'hola')]) await handler(request, responseRecorder());
    assert.equal(calls.filter((call) => call.url.includes('/message/send')).length, 2);
  });
});

test('agenda una tutoría completa solo con texto, respondiendo con números', async () => {
  await withFetch(null, async (calls) => {
    const store = memoryStore();
    const settings = { price: '$45.000', tutorNumber: '573009999999', now: '2026-09-18T12:00:00-05:00' };
    const handler = createEvolutionWebhook({ store, settings, evolution, webhookSecret: SECRET });
    const answers = ['hola', 'Ana', 'Álgebra', '2', '1', '1', 'jueves 24 de septiembre de 2026, 6:00 p. m.', '2', 'viernes 25 de septiembre de 2026, 6:00 p. m.', '1'];
    for (const [index, answer] of answers.entries()) {
      const response = responseRecorder();
      await handler(incoming(`T${index}`, answer, '1234567890123@lid'), response);
      assert.equal(response.code, 200, answer);
    }
    assert.ok(calls.every((call) => call.url.includes('/message/sendText/')));
    const student = sentTexts(calls).filter((message) => message.number === '1234567890123@lid').map((message) => message.text);
    assert.equal(student.length, answers.length);
    assert.equal(student.filter((text) => text.endsWith('1. Sí\n2. No')).length, 5);
    assert.match(student.at(-1), /Solicitud confirmada/);
    assert.equal(store.state.requests.length, 1);
    assert.equal(store.state.requests[0].scheduledAt, '2026-09-25T18:00:00-05:00');
    assert.equal(sentTexts(calls).filter((message) => message.number === '573009999999').length, 1);
  });
});
