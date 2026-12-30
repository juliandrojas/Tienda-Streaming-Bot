function endpoint(baseUrl, path, instance) {
  return `${baseUrl.replace(/\/$/, '')}/${path}/${encodeURIComponent(instance)}`;
}

async function post({ baseUrl, apiKey, instance, signal }, path, body) {
  const response = await fetch(endpoint(baseUrl, path, instance), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: apiKey },
    body: JSON.stringify(body),
    signal
  });
  if (!response.ok) throw new Error(`Evolution API respondió ${response.status}: ${await response.text()}`);
  return response;
}

export async function sendText({ number, text, ...evolution }) {
  await post(evolution, 'message/sendText', { number, text, options: { delay: 800, presence: 'composing' } });
}

/** Envía una lista nativa de WhatsApp mediante Evolution API v2. */
export async function sendList({ number, text, options, ...evolution }) {
  await post(evolution, 'message/sendList', {
    number, title: options.title ?? 'Kazu Tutorías', description: text,
    buttonText: options.buttonText ?? 'Elegir', footerText: 'Kazu Tutorías',
    sections: [{ title: options.sectionTitle ?? 'Elige una opción', rows: options.rows.map(({ id, title, description }) => ({ rowId: id, title, description })) }]
  });
}

const MEDIA_TYPES = { imagen: 'image', video: 'video', documento: 'document', audio: 'document' };

/** Evolution descarga y descifra el archivo con el identificador del mensaje original. */
export async function downloadMedia({ messageId, ...evolution }) {
  const download = await post(evolution, 'chat/getBase64FromMediaMessage', { message: { key: { id: messageId } }, convertToMp4: false });
  const media = await download.json();
  if (typeof media?.base64 !== 'string' || !media.base64) throw new Error('Evolution API no devolvió el contenido del adjunto.');
  return media;
}

/** Reenvía al tutor un adjunto que el estudiante mandó al bot. */
export async function forwardMedia({ number, attachment, caption, ...evolution }) {
  const media = await downloadMedia({ ...evolution, messageId: attachment.messageId });
  const mimetype = media.mimetype ?? attachment.mimeType ?? 'application/octet-stream';
  const extension = mimetype.split('/')[1]?.split(';')[0] ?? 'bin';
  await post(evolution, 'message/sendMedia', {
    number,
    mediatype: MEDIA_TYPES[attachment.type] ?? 'document',
    mimetype,
    caption,
    media: media.base64,
    fileName: attachment.name ?? media.fileName ?? `${attachment.type ?? 'adjunto'}.${extension}`
  });
}

export function incomingText(payload) {
  const message = payload?.data?.message ?? payload?.message;
  const selected = message?.listResponseMessage?.singleSelectReply?.selectedRowId ?? message?.buttonsResponseMessage?.selectedButtonId;
  if (selected) return selected.endsWith('_yes') ? 'sí' : selected.endsWith('_no') ? 'no' : selected;
  return message?.conversation ?? message?.extendedTextMessage?.text ?? message?.imageMessage?.caption
    ?? message?.videoMessage?.caption ?? message?.documentMessage?.caption ?? '';
}

export function incomingAttachment(payload) {
  const message = payload?.data?.message ?? payload?.message;
  for (const [key, type] of [['imageMessage', 'imagen'], ['documentMessage', 'documento'], ['videoMessage', 'video'], ['audioMessage', 'audio']]) {
    const media = message?.[key];
    if (media) return { type, name: media.fileName ?? null, mimeType: media.mimetype ?? null, caption: media.caption ?? null, messageId: incomingMessageId(payload) ?? null, receivedAt: new Date().toISOString() };
  }
  return null;
}

function asPhoneJid(value) {
  if (!value || typeof value !== 'string') return null;
  if (value.endsWith('@s.whatsapp.net')) return value;
  return /^\d+$/.test(value) ? `${value}@s.whatsapp.net` : null;
}

/**
 * Identificador del contacto. Con el direccionamiento "LID" de WhatsApp,
 * remoteJid es un identificador privado (…@lid); en ese caso se prefiere el
 * número real que Evolution envía en remoteJidAlt o senderPn.
 */
export function incomingContact(payload) {
  const key = payload?.data?.key ?? payload?.key;
  const remoteJid = key?.remoteJid;
  if (remoteJid?.endsWith('@lid')) {
    return asPhoneJid(key.remoteJidAlt) ?? asPhoneJid(key.senderPn) ?? asPhoneJid(payload?.data?.senderPn) ?? remoteJid;
  }
  return remoteJid;
}

/** En modo ensayo solo se atiende a los números de la lista; sin lista, a todos. */
export function isAllowedContact(contact, testNumbers) {
  return !testNumbers || testNumbers.includes(String(contact).split(/[:@]/)[0]);
}

/** Texto legible del contacto para el aviso al tutor. */
export function contactLabel(contact) {
  if (contact?.endsWith('@s.whatsapp.net')) return contact.replace(/@s\.whatsapp\.net$/, '');
  if (contact?.endsWith('@lid')) return `${contact.replace(/@lid$/, '')} (ID privado de WhatsApp: responde desde el chat del bot)`;
  return contact;
}

/** Identificador estable que Evolution API conserva cuando reintenta un mismo evento. */
export function incomingMessageId(payload) {
  return payload?.data?.key?.id ?? payload?.key?.id;
}

const IGNORED_SUFFIXES = ['@g.us', '@broadcast', '@newsletter'];

/** Solo mensajes de personas: sin grupos, estados (status@broadcast), listas de difusión ni canales. */
export function isIncoming(payload) {
  const key = payload?.data?.key ?? payload?.key;
  return Boolean(key?.remoteJid) && !key.fromMe && !IGNORED_SUFFIXES.some((suffix) => key.remoteJid.endsWith(suffix));
}
