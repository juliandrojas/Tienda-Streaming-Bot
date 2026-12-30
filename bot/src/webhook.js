import { clean } from './account.js';
import { advance, slotTaken } from './conversation.js';
import { advanceWithMenu } from './menu.js';
import { contactLabel, forwardMedia, incomingAttachment, incomingContact, incomingMessageId, incomingText, isAllowedContact, isIncoming, sendList, sendText } from './evolution.js';
import { hasValidWebhookSecret } from './security.js';
import { createCalendarEvent } from './calendar.js';
import { createPurchaseService } from './purchase.js';
import { createAccountService } from './top-up.js';

const MAX_SAVE_ATTEMPTS = 5;
const MAX_FORWARDED_FILES = 10;

function topUpNotice({ customer, amount, method, reference }) {
  return `Nueva recarga por aprobar\nCliente: ${clean(customer)}\nMonto: ${Number(amount).toLocaleString('es-CO')}\nMedio: ${clean(method)}\nReferencia: ${reference ?? 'sin referencia'}\nRevisa el pago en tu banco y apruébala en el panel.`;
}

/**
 * Crea el manejador HTTP independiente de Express o Vercel. Con `loadCatalog`
 * (la lectura de la tienda) ofrece el menú "Tienda o Tutorías"; sin él, el bot
 * solo atiende tutorías.
 *
 * Orden de las operaciones:
 * 1. Se lee el diálogo, se avanza y se guarda con bloqueo optimista. Si otro
 *    mensaje del mismo contacto (por ejemplo, varias fotos a la vez) guardó
 *    antes, se vuelve a leer y a procesar, así no se pierde ningún adjunto.
 * 2. Se ejecutan los efectos: solicitud, calendario, aviso al tutor y respuesta.
 * 3. Si un efecto falla, se restaura el diálogo anterior y se libera el mensaje
 *    para que el reintento de Evolution lo procese desde el mismo punto.
 */
export function createEvolutionWebhook({ store, evolution, settings, webhookSecret, calendar, loadCatalog, logger = console }) {
  async function logError(source, error, messageId) {
    logger.error(`[${source}]`, error.message);
    try { await store.logError?.({ source, message: error.message, messageId }); } catch (logFailure) { logger.error('No se pudo registrar el error:', logFailure.message); }
  }

  /** Lo que el menú necesita de la tienda para este mensaje. `notices` reúne los avisos para el administrador. */
  function shopServices(contact, messageId, notices) {
    const onError = (error) => logError('shop', error, messageId);
    const account = createAccountService({ store, evolution, contact, messageId, onError, onNewTopUp: (topUp) => notices.push({ source: 'notify-top-up', text: topUpNotice(topUp) }) });
    const purchase = createPurchaseService({ store, contact, messageId, onNotice: (text) => notices.push({ source: 'notify-purchase', text }) });
    return { loadCatalog, account, purchase, onCatalogError: onError };
  }

  async function advanceAndSave(contact, message, attachment, services) {
    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt += 1) {
      const { conversation: previous, version } = await store.load(contact);
      let result = services
        ? await advanceWithMenu(previous, message, settings, attachment, services)
        : advance(previous, message, settings, attachment);
      if (result.slot && await store.isSlotTaken(result.slot, contact)) result = slotTaken(result.conversation);
      const savedVersion = await store.save(contact, result.conversation, version);
      if (savedVersion !== null) return { previous, result, savedVersion };
    }
    throw new Error('No se pudo guardar la conversación por mensajes simultáneos.');
  }

  /** Notifica al tutor y le reenvía los adjuntos. Los adjuntos son de mejor esfuerzo. */
  async function notifyTutor(contact, request, messageId) {
    await sendText({
      ...evolution, number: settings.tutorNumber,
      text: `Nueva tutoría confirmada\nEstudiante: ${request.name}\nContacto: ${contactLabel(contact)}\nTema: ${request.need}\nHorario: ${request.availability}\nMaterial: ${request.material ?? 'Sin adjuntos'}`
    });
    const files = (request.materials ?? []).filter((attachment) => attachment.messageId);
    let failed = files.length > MAX_FORWARDED_FILES ? files.length - MAX_FORWARDED_FILES : 0;
    for (const [index, attachment] of files.slice(0, MAX_FORWARDED_FILES).entries()) {
      try {
        await forwardMedia({ ...evolution, number: settings.tutorNumber, attachment, caption: `Material de ${request.name} (${index + 1}/${files.length})` });
      } catch (error) {
        failed += 1;
        await logError('forward-media', error, messageId);
      }
    }
    if (failed > 0) {
      await sendText({ ...evolution, number: settings.tutorNumber, text: `No pude reenviar ${failed} adjunto(s) de ${request.name}. Revísalos en el chat del bot con ${contactLabel(contact)}.` });
    }
  }

  /** Avisa al administrador. Si falla, la recarga, la compra o la renovación igual están en el panel. */
  async function notifyShop(notices, messageId) {
    if (!settings.shopNumber) return;
    for (const { source, text } of notices) {
      try {
        await sendText({ ...evolution, number: settings.shopNumber, text });
      } catch (error) {
        await logError(source, error, messageId);
      }
    }
  }

  async function completeRequest(contact, data, messageId) {
    const request = await store.saveRequest(contact, data, messageId);
    if (!request?.id) throw new Error('No se pudo guardar la solicitud confirmada.');

    if (!request.calendar_event_id && calendar?.calendarId && (calendar?.accessToken || calendar?.refreshToken)) {
      try {
        const event = await createCalendarEvent({ ...calendar, request: { ...data, contact: contactLabel(contact) } });
        if (event?.id) await store.setCalendarEvent(request.id, event.id);
      } catch (calendarError) {
        // El calendario no bloquea la solicitud: queda "Pendiente" en el panel.
        await logError('calendar', calendarError, messageId);
      }
    }

    if (settings.tutorNumber && !request.tutor_notified_at) {
      await notifyTutor(contact, data, messageId);
      await store.markTutorNotified(request.id);
    }
  }

  return async (req, res) => {
    if (!hasValidWebhookSecret(req, webhookSecret)) return res.status(401).json({ ok: false, error: 'Webhook no autorizado.' });
    if (!isIncoming(req.body)) return res.status(200).json({ ok: true, ignored: true });

    const contact = incomingContact(req.body);
    if (!isAllowedContact(contact, settings.testNumbers)) {
      // Sin el número en el registro: es de alguien que no participa en el ensayo.
      if (contact.endsWith('@lid')) logger.error('Modo ensayo: WhatsApp no envió el número de un contacto y no se le contestó.');
      return res.status(200).json({ ok: true, ignored: true });
    }
    const message = incomingText(req.body);
    const attachment = incomingAttachment(req.body);
    if (!message && !attachment) return res.status(200).json({ ok: true, ignored: true });

    const messageId = incomingMessageId(req.body);
    let claimedMessage = false;
    try {
      if (messageId) {
        claimedMessage = await store.claimMessage(messageId);
        if (!claimedMessage) return res.status(200).json({ ok: true, ignored: true, duplicate: true });
      }

      const notices = [];
      const services = loadCatalog ? shopServices(contact, messageId, notices) : null;
      const { previous, result, savedVersion } = await advanceAndSave(contact, message, attachment, services);
      try {
        await notifyShop(notices, messageId);
        if (result.confirmed) await completeRequest(contact, result.conversation.data, messageId);
        if (result.options) await sendList({ ...evolution, number: contact, text: result.reply, options: result.options });
        else await sendText({ ...evolution, number: contact, text: result.reply });
      } catch (effectError) {
        try {
          await store.restore(contact, previous, savedVersion);
        } catch (restoreError) {
          logger.error('No se pudo restaurar la conversación:', restoreError.message);
        }
        throw effectError;
      }
      return res.status(200).json({ ok: true });
    } catch (error) {
      if (claimedMessage) {
        try {
          await store.releaseMessage(messageId);
        } catch (releaseError) {
          logger.error('No se pudo liberar el mensaje para reintento:', releaseError.message);
        }
      }
      await logError('webhook', error, messageId);
      return res.status(500).json({ ok: false });
    }
  };
}
