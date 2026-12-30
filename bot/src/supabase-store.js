const DAY = 24 * 60 * 60 * 1000;
const SESSION_MS = 60 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 8000;
const RECEIPT_TIMEOUT_MS = 20000;

/** Quita números de teléfono e identificadores de WhatsApp de un texto de error. */
export function redactPersonalData(text) {
  return String(text)
    .replace(/\d+@(s\.whatsapp\.net|lid|g\.us)/g, '[contacto]')
    .replace(/\+?\d{7,}/g, '[número]');
}

/** Almacenamiento persistente de conversaciones mediante la API REST de Supabase. */
export class SupabaseConversationStore {
  constructor({ url, serviceRoleKey }) {
    if (!url || !serviceRoleKey) {
      throw new Error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.');
    }
    this.url = url.replace(/\/$/, '');
    this.serviceRoleKey = serviceRoleKey;
  }

  headers(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      ...extra
    };
  }

  async request(path, options = {}, errorMessage = 'Supabase respondió') {
    const response = await fetch(`${this.url}/rest/v1/${path}`, { ...options, headers: this.headers(options.headers) });
    if (!response.ok) throw new Error(`${errorMessage} ${response.status}: ${await response.text()}`);
    return response;
  }

  /** Devuelve el diálogo y su versión; la versión es null si el contacto es nuevo. */
  async load(contact) {
    const response = await this.request(`conversations?contact=eq.${encodeURIComponent(contact)}&select=conversation,version`);
    const [record] = await response.json();
    return record ? { conversation: record.conversation, version: record.version ?? 0 } : { conversation: undefined, version: null };
  }

  /**
   * Guarda el diálogo solo si nadie lo cambió desde que se leyó (bloqueo
   * optimista). Devuelve la nueva versión, o null si hubo un conflicto; en ese
   * caso hay que volver a leer y procesar el mensaje otra vez.
   */
  async save(contact, conversation, expectedVersion) {
    const nextVersion = (expectedVersion ?? 0) + 1;
    const row = {
      name: conversation.data?.name ?? null,
      need: conversation.data?.need ?? null,
      material: conversation.data?.material ?? null,
      materials: conversation.data?.materials ?? [],
      availability: conversation.data?.availability ?? null,
      scheduled_at: conversation.data?.scheduledAt ?? null,
      confirmed: conversation.step === 'completed',
      confirmed_at: conversation.data?.confirmedAt ?? null,
      conversation,
      version: nextVersion,
      updated_at: new Date().toISOString()
    };

    if (expectedVersion === null || expectedVersion === undefined) {
      const response = await fetch(`${this.url}/rest/v1/conversations`, {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({ contact, ...row })
      });
      if (response.status === 409) return null; // Otro mensaje del mismo contacto lo creó primero.
      if (!response.ok) throw new Error(`Supabase respondió ${response.status}: ${await response.text()}`);
      return nextVersion;
    }

    const response = await this.request(
      `conversations?contact=eq.${encodeURIComponent(contact)}&version=eq.${expectedVersion}&select=contact`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify(row) }
    );
    return (await response.json()).length > 0 ? nextVersion : null;
  }

  /** Deshace un guardado si nadie más escribió después (se usa cuando falla el envío). */
  async restore(contact, previous, currentVersion) {
    if (previous === undefined) {
      await this.request(`conversations?contact=eq.${encodeURIComponent(contact)}&version=eq.${currentVersion}`, { method: 'DELETE' });
      return;
    }
    await this.save(contact, previous, currentVersion);
  }

  /**
   * Registra un evento una sola vez. Un conflicto de clave primaria indica que
   * Evolution API está reintentando exactamente el mismo mensaje.
   */
  async claimMessage(messageId) {
    const response = await this.request('processed_messages?on_conflict=message_id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({ message_id: messageId })
    });
    const records = await response.json();
    return records.length > 0;
  }

  async releaseMessage(messageId) {
    await this.request(`processed_messages?message_id=eq.${encodeURIComponent(messageId)}`, { method: 'DELETE' });
  }

  async logError({ source, message, messageId = null }) {
    const response = await fetch(`${this.url}/rest/v1/webhook_errors`, {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify({ source, message: redactPersonalData(message).slice(0, 1000), message_id: messageId })
    });
    if (!response.ok) throw new Error(`No se pudo registrar el error (${response.status}).`);
  }

  /**
   * Guarda una solicitud confirmada en su propia fila, para que un nuevo
   * diálogo del mismo contacto no la sobrescriba. Si Evolution reintenta el
   * mismo mensaje, devuelve la fila ya guardada en lugar de duplicarla.
   */
  async saveRequest(contact, data, messageId = null) {
    const response = await this.request('tutoring_requests?on_conflict=message_id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({
        contact,
        name: data?.name ?? null,
        need: data?.need ?? null,
        material: data?.material ?? null,
        materials: data?.materials ?? [],
        availability: data?.availability ?? null,
        scheduled_at: data?.scheduledAt ?? null,
        confirmed_at: data?.confirmedAt ?? new Date().toISOString(),
        privacy_accepted_at: data?.privacyAcceptedAt ?? null,
        message_id: messageId
      })
    }, 'No se pudo guardar la solicitud:');
    const [created] = await response.json();
    if (created || !messageId) return created ?? null;

    const existing = await this.request(
      `tutoring_requests?message_id=eq.${encodeURIComponent(messageId)}&select=id,calendar_event_id,tutor_notified_at`,
      {}, 'No se pudo consultar la solicitud:'
    );
    return (await existing.json())[0] ?? null;
  }

  async setCalendarEvent(requestId, calendarEventId) {
    await this.request(`tutoring_requests?id=eq.${encodeURIComponent(requestId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ calendar_event_id: calendarEventId, updated_at: new Date().toISOString() })
    }, 'No se pudo guardar el evento de calendario:');
  }

  async markTutorNotified(requestId) {
    await this.request(`tutoring_requests?id=eq.${encodeURIComponent(requestId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ tutor_notified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    }, 'No se pudo marcar el aviso al tutor:');
  }

  /** ¿Otro estudiante ya tiene una tutoría de una hora que se cruce con este inicio? */
  async isSlotTaken(scheduledAt, contact) {
    const start = new Date(scheduledAt).getTime();
    const from = new Date(start - SESSION_MS).toISOString();
    const to = new Date(start + SESSION_MS).toISOString();
    const response = await this.request(
      `tutoring_requests?select=id&scheduled_at=gt.${from}&scheduled_at=lt.${to}&contact=neq.${encodeURIComponent(contact)}&limit=1`,
      {}, 'No se pudo verificar el horario:'
    );
    return (await response.json()).length > 0;
  }

  /** Llama una función bot_* de la tienda. Falla pronto: hay un cliente esperando. */
  async shopCall(name, args = {}) {
    const response = await this.request(`rpc/${name}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS)
    }, 'No se pudo leer la tienda:');
    return response.json();
  }

  /** Lo que el bot muestra de la tienda. */
  async loadCatalog() {
    const catalog = await this.shopCall('bot_catalogo');
    if (!Array.isArray(catalog?.productos)) throw new Error('La tienda respondió sin catálogo.');
    return catalog;
  }

  /** Las respuestas sobre la cuenta siempre traen `estado`. */
  async accountCall(name, args) {
    const result = await this.shopCall(name, args);
    if (typeof result?.estado !== 'string') throw new Error(`La tienda respondió sin estado (${name}).`);
    return result;
  }

  shopAccount(contact) {
    return this.accountCall('bot_mi_cuenta', { p_contacto: contact });
  }

  checkLinkCode(contact, code, messageId) {
    return this.accountCall('bot_revisar_codigo', { p_contacto: contact, p_codigo: code, p_mensaje: messageId });
  }

  connectWhatsApp(contact, accepted, messageId) {
    return this.accountCall('bot_conectar', { p_contacto: contact, p_acepta: accepted, p_mensaje: messageId });
  }

  requestTopUp({ contact, messageId, amount, method, reference, path, hash }) {
    return this.accountCall('bot_pedir_recarga', {
      p_contacto: contact, p_mensaje: messageId, p_monto: amount, p_metodo: method, p_referencia: reference, p_comprobante: path, p_huella: hash
    });
  }

  quotePurchase(contact, product) {
    return this.accountCall('bot_cotizar', { p_contacto: contact, p_producto: product });
  }

  /** Compra una unidad. Repetirlo con el mismo `attempt` devuelve la misma compra. */
  buyProduct(contact, { client, product, total, attempt, email = null }) {
    return this.accountCall('bot_comprar', {
      p_contacto: contact, p_cliente: client, p_producto: product, p_total: total, p_intento: attempt, p_correo: email
    });
  }

  renewableItems(contact) {
    return this.accountCall('bot_renovables', { p_contacto: contact });
  }

  requestRenewal(contact, { client, item, price, attempt }) {
    return this.accountCall('bot_pedir_renovacion', {
      p_contacto: contact, p_cliente: client, p_item: item, p_precio: price, p_intento: attempt
    });
  }

  /** Sube la foto a la carpeta privada de comprobantes. Repetirlo deja la misma. */
  async uploadReceipt(path, bytes, type) {
    const response = await fetch(`${this.url}/storage/v1/object/comprobantes/${path}`, {
      method: 'POST', headers: this.headers({ 'Content-Type': type, 'x-upsert': 'true' }), body: bytes, signal: AbortSignal.timeout(RECEIPT_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`No se pudo guardar el comprobante ${response.status}: ${await response.text()}`);
  }

  async deleteReceipt(path) {
    const response = await fetch(`${this.url}/storage/v1/object/comprobantes`, {
      method: 'DELETE', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes: [path] }), signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`No se pudo borrar un comprobante sobrante (${response.status}).`);
  }

  /**
   * Solicitudes confirmadas más los diálogos de tutorías en curso. Los del menú
   * y la tienda llevan `flow` y se dejan fuera: no son solicitudes.
   */
  async listRequests() {
    const [confirmedResponse, pendingResponse] = await Promise.all([
      fetch(`${this.url}/rest/v1/tutoring_requests?select=id,contact,name,need,material,availability,scheduled_at,confirmed_at,calendar_event_id,updated_at&order=updated_at.desc&limit=100`, { headers: this.headers() }),
      fetch(`${this.url}/rest/v1/conversations?confirmed=eq.false&conversation->>flow=is.null&select=contact,name,need,material,availability,scheduled_at,updated_at&order=updated_at.desc&limit=100`, { headers: this.headers() })
    ]);
    if (!confirmedResponse.ok) throw new Error(`No se pudieron consultar solicitudes (${confirmedResponse.status}).`);
    if (!pendingResponse.ok) throw new Error(`No se pudieron consultar solicitudes (${pendingResponse.status}).`);
    const confirmed = (await confirmedResponse.json()).map((request) => ({ ...request, confirmed: true }));
    const pending = (await pendingResponse.json()).map((request) => ({ ...request, confirmed: false, confirmed_at: null, calendar_event_id: null }));
    return [...confirmed, ...pending]
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, 100);
  }

  async createBackup() {
    const requests = await this.listRequests();
    const response = await fetch(`${this.url}/rest/v1/request_backups`, {
      method: 'POST', headers: this.headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
      body: JSON.stringify({ snapshot: requests })
    });
    if (!response.ok) throw new Error(`No se pudo crear la copia de seguridad (${response.status}).`);
    return requests.length;
  }

  /**
   * Política de retención: borra lo que ya no hace falta para operar. Las
   * solicitudes confirmadas solo se borran si se define requestRetentionDays.
   */
  async purgeExpired({ now = new Date(), retention = {} } = {}) {
    const days = { processedMessages: 30, webhookErrors: 90, backups: 30, conversations: 90, ...retention };
    const before = (count) => new Date(now.getTime() - count * DAY).toISOString();
    const targets = [
      `processed_messages?processed_at=lt.${before(days.processedMessages)}`,
      `webhook_errors?created_at=lt.${before(days.webhookErrors)}`,
      `request_backups?created_at=lt.${before(days.backups)}`,
      `conversations?updated_at=lt.${before(days.conversations)}`
    ];
    if (days.requests) targets.push(`tutoring_requests?created_at=lt.${before(days.requests)}`);
    for (const target of targets) {
      await this.request(target, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }, 'No se pudo aplicar la retención:');
    }
    return targets.length;
  }
}
