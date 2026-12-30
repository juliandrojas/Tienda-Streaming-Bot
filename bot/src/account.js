import { SHOP_FLOW, closedNotice, enterShop, isBack, money, numbered, simplify } from './shop.js';

/**
 * "Mi saldo y recargas": conectar el WhatsApp con la cuenta de la tienda, ver
 * el saldo y mandar un comprobante. Aquí nada abona saldo: la recarga queda
 * pendiente hasta que el administrador la apruebe en el panel.
 *
 * `services.account` habla con la base (ver top-up.js). La cuenta se vuelve a
 * leer en cada mensaje: manda la base, no lo que diga la conversación.
 */
const STEPS = {
  HOME: 'account', LINK: 'link', LINK_CONFIRM: 'link_confirm', AMOUNT: 'amount',
  METHOD: 'method', PHOTO: 'photo', REFERENCE: 'reference', CONFIRM: 'top_up_confirm'
};
const TOP_UP_STEPS = [STEPS.AMOUNT, STEPS.METHOD, STEPS.PHOTO, STEPS.REFERENCE, STEPS.CONFIRM];
const TOP_UP_STATUS = { pendiente: 'Pendiente de revisión', aprobada: 'Aprobada', rechazada: 'Rechazada', revertida: 'Revertida' };
const WRONG = 'No reconocí esa opción.';
const HINT = 'Escribe *0* para volver o *menú* para ir al inicio.';
const MAX_REFERENCE = 60;

export const isAccountStep = (conversation) => conversation?.flow === SHOP_FLOW && Object.values(STEPS).includes(conversation.step);
export const isWaitingForPhoto = (conversation) => conversation?.flow === SHOP_FLOW && conversation.step === STEPS.PHOTO;

export const paragraphs = (...parts) => parts.filter(Boolean).join('\n\n');
const screen = (step, topUp, ...parts) => ({
  conversation: { flow: SHOP_FLOW, step, data: {}, shop: topUp ? { topUp } : {} },
  reply: paragraphs(...parts)
});
/** Lo escribió otra persona: una sola línea y sin signos que cambien el formato. */
export const clean = (text, max = 60) => String(text ?? '').replace(/[*_~`\s]+/g, ' ').trim().slice(0, max);

export function yesOrNo(answer) {
  if (['1', 'si', 'confirmo', 'correcto'].includes(answer)) return true;
  if (['2', 'no', 'cancelar'].includes(answer)) return false;
  return null;
}

/** "20.000", "$20,000", "20 mil" o "20000". Devuelve null si no es un monto claro. */
export function parseAmount(text) {
  const value = simplify(text).replace(/^\$\s*/, '').replace(/\s*(pesos|cop)$/, '');
  const thousands = value.match(/^(\d{1,5})\s*mil$/);
  if (thousands) return Number(thousands[1]) * 1000;
  if (/^\d{1,9}$/.test(value)) return Number(value);
  return /^\d{1,3}(\.\d{3}){1,2}$|^\d{1,3}(,\d{3}){1,2}$|^\d{1,3}( \d{3}){1,2}$/.test(value) ? Number(value.replace(/\D/g, '')) : null;
}

// ---------- conectar ----------

function askCode(account, settings, notice) {
  const where = account.url ? `Entra con tu cuenta a ${account.url}` : 'Entra con tu cuenta a la página de la tienda';
  const policy = settings.privacyPolicyUrl ? ` Política de datos: ${settings.privacyPolicyUrl}` : '';
  return screen(STEPS.LINK, null, notice,
    'Para ver tu saldo y recargar, conecta este WhatsApp con tu cuenta de la tienda:',
    `${numbered([`${where}.`, 'En *Mi plata*, toca *Conectar mi WhatsApp*.', 'Escribe aquí el código de 8 números.'])}`,
    'Usa solo un código que hayas sacado tú, y no se lo des a nadie.',
    `Guardaremos tu número de WhatsApp para reconocer tu cuenta. Puedes desconectarlo en la página cuando quieras.${policy}`,
    HINT);
}

async function readCode(text, account, services, settings) {
  const code = text.replace(/[\s-]/g, '');
  if (!/^\d{8}$/.test(code)) return askCode(account, settings, 'Ese no parece un código: son 8 números.');
  const result = await services.account.checkCode(code);
  if (result.estado === 'ok') {
    return screen(STEPS.LINK_CONFIRM, null,
      `¿Conecto este WhatsApp con la cuenta de *${clean(result.nombre) || 'la tienda'}* (${clean(result.correo)})?`,
      numbered(['Sí, es mi cuenta', 'No']), 'Si no la reconoces, responde *2*: alguien podría haberte dado el código de otra cuenta.');
  }
  if (result.estado === 'espera') return askCode(account, settings, 'Hubo varios códigos incorrectos. Espera una hora y vuelve a intentarlo.');
  if (result.estado === 'malo') return askCode(account, settings, 'Ese código no sirve: puede estar mal escrito, vencido o ya usado. Saca uno nuevo en la página.');
  return enterAccount(services, settings);
}

async function confirmLink(answer, services, settings) {
  const accepted = isBack(answer) ? false : yesOrNo(answer);
  if (accepted === null) return null;
  const { estado } = await services.account.connect(accepted);
  const notices = {
    conectado: 'Listo, este WhatsApp quedó conectado con tu cuenta.',
    descartado: 'No conecté nada. Ese código ya no sirve.',
    vencido: 'El código venció antes de confirmar. Saca uno nuevo en la página.',
    ya_conectado: 'Este WhatsApp o esa cuenta ya tienen una conexión. Desconéctala primero en la página.'
  };
  return enterAccount(services, settings, notices[estado]);
}

// ---------- la cuenta ----------

function showAccount(account, notice) {
  const topUps = account.recargas.map((item) => `• ${item.dia} · ${money(item.monto, account)} · ${TOP_UP_STATUS[item.estado] ?? item.estado}`);
  return screen(STEPS.HOME, null, notice,
    `*${clean(account.nombre) || 'Tu cuenta'}*\nSaldo: *${money(account.saldo, account)}*`,
    topUps.length ? `Tus últimas recargas:\n${topUps.join('\n')}` : '',
    numbered(['Recargar saldo']), HINT);
}

export async function enterAccount(services, settings, notice = '') {
  const account = await services.account.read();
  if (account.estado === 'conectado') return showAccount(account, notice);
  if (account.estado === 'sin_conectar') return askCode(account, settings, notice);
  return enterShop(await services.loadCatalog(), 'La consulta de saldo está apagada por ahora.');
}

// ---------- recargar ----------

function askAmount(account, topUp, notice) {
  return screen(STEPS.AMOUNT, topUp, notice,
    `¿Cuánto vas a recargar? Escribe solo el monto, por ejemplo *20000*. El mínimo es ${money(account.recarga_minima, account)}.`, HINT);
}

const sameMethod = (left, right) => left.nombre === right.nombre && left.dato === right.dato;

function askMethod(account, topUp, notice) {
  const options = account.pagos.map(({ nombre, dato }) => ({ nombre, dato }));
  if (options.length === 1) return askPhoto(account, { ...topUp, method: options[0] }, notice);
  return screen(STEPS.METHOD, { ...topUp, options }, notice,
    '¿Por dónde vas a pagar? Responde con el número.', numbered(options.map((option) => clean(option.nombre) || clean(option.dato))), HINT);
}

function askPhoto(account, topUp, notice) {
  const method = account.pagos.find((item) => sameMethod(item, topUp.method));
  if (!method) return askMethod(account, topUp, 'Ese medio de pago cambió. Elige otra vez.');
  const facts = [`*${clean(method.nombre) || 'Pago'}*`, method.dato, method.titular ? `A nombre de ${method.titular}` : '', method.nota].filter(Boolean).join('\n');
  return screen(STEPS.PHOTO, { ...topUp, photo: undefined }, notice, facts,
    `Paga *${money(topUp.amount, account)}* y envíame aquí la foto o captura del comprobante. Si ya pagaste, envíala de una vez.`, HINT);
}

function askReference(topUp, notice) {
  return screen(STEPS.REFERENCE, topUp, notice,
    'Escribe el número de referencia del comprobante. Si no lo ves, escribe *no*.', HINT);
}

function askConfirmation(account, topUp, notice) {
  return screen(STEPS.CONFIRM, topUp, notice, [
    'Revisa tu recarga:',
    `Cuenta: *${clean(account.nombre) || 'la tuya'}*`,
    `Monto: *${money(topUp.amount, account)}*`,
    `Medio: ${clean(topUp.method.nombre)}`,
    `Referencia: ${topUp.reference ?? 'sin referencia'}`,
    'Comprobante: recibido'
  ].join('\n'), `¿La envío?\n${numbered(['Sí, enviar', 'No, cancelar'])}`, HINT);
}

function receivePhoto(attachment, account, topUp) {
  const isImage = attachment?.type === 'imagen' || (attachment?.type === 'documento' && attachment.mimeType?.startsWith('image/'));
  if (!attachment) return askPhoto(account, topUp, 'Me falta la foto del comprobante.');
  if (!isImage || !attachment.messageId) return askPhoto(account, topUp, 'Solo puedo recibir imágenes. Si tienes un PDF, envíame una captura de pantalla.');
  return askReference({ ...topUp, photo: { messageId: attachment.messageId } }, 'Recibí la foto.');
}

function readReference(text, account, topUp) {
  const reference = text.replace(/\s+/g, ' ').trim();
  if (simplify(text) === 'no') return askConfirmation(account, { ...topUp, reference: null });
  if (reference.length > MAX_REFERENCE || !/\d/.test(reference)) return askReference(topUp, 'Eso no parece un número de referencia.');
  return askConfirmation(account, { ...topUp, reference: clean(reference) });
}

async function sendTopUp(account, topUp, services, settings) {
  const estado = await services.account.submit(topUp);
  if (estado === 'foto') return askPhoto(account, topUp, 'No pude abrir esa foto, así que no registré la recarga. Envíala otra vez como imagen, de máximo 6 MB.');
  if (estado === 'monto') return askAmount(account, { client: topUp.client }, 'Ese monto está por debajo del mínimo.');
  return enterAccount(services, settings, {
    pendiente: `Recibí tu comprobante. La recarga de ${money(topUp.amount, account)} quedó *pendiente de revisión*. Tu saldo sube cuando la tienda la apruebe.`,
    ya_pendiente: 'Ese comprobante ya estaba registrado y sigue pendiente de revisión.',
    repetida: 'Esa foto ya se usó en otra recarga, así que no la registré. Si es un error, escríbele a la tienda.',
    muchas: 'Ya tienes 3 recargas pendientes. Espera a que las revisen antes de enviar otra. No registré esta.',
    cerrada: 'La tienda está cerrada, así que no registré la recarga. Inténtalo cuando abra.'
  }[estado]);
}

async function advanceTopUp(current, text, attachment, account, services, settings) {
  const topUp = current.shop.topUp;
  const answer = simplify(text);
  const back = isBack(answer);

  switch (current.step) {
    case STEPS.AMOUNT: {
      if (back) return showAccount(account);
      const amount = parseAmount(text);
      if (amount === null) return askAmount(account, topUp, 'No entendí el monto.');
      if (amount < account.recarga_minima) return askAmount(account, topUp, 'Ese monto está por debajo del mínimo.');
      return askMethod(account, { ...topUp, amount });
    }
    case STEPS.METHOD: {
      if (back) return askAmount(account, topUp);
      const choice = /^\d{1,2}$/.test(answer) ? topUp.options[Number(answer) - 1] : undefined;
      if (!choice) return askMethod(account, topUp, WRONG);
      return askPhoto(account, { ...topUp, method: choice, options: undefined });
    }
    case STEPS.PHOTO:
      if (back && !attachment) return account.pagos.length > 1 ? askMethod(account, topUp) : askAmount(account, topUp);
      return receivePhoto(attachment, account, topUp);
    case STEPS.REFERENCE:
      if (attachment) return askReference(topUp, 'Ya tengo una foto. Para cambiarla, escribe *0*.');
      if (back) return askPhoto(account, topUp);
      return readReference(text, account, topUp);
    default: {
      if (back) return askReference(topUp);
      const accepted = attachment ? null : yesOrNo(answer);
      if (accepted === null) return askConfirmation(account, topUp, WRONG);
      if (!accepted) return showAccount(account, 'Cancelado. No envié ninguna recarga.');
      return sendTopUp(account, topUp, services, settings);
    }
  }
}

/** Avanza un paso dentro de "Mi saldo y recargas". */
export async function advanceAccount(current, text, attachment, services, settings) {
  const answer = simplify(text);
  if (current.step === STEPS.LINK_CONFIRM) {
    return (attachment ? null : await confirmLink(answer, services, settings))
      ?? { conversation: current, reply: paragraphs(WRONG, '¿Conecto este WhatsApp con esa cuenta?', numbered(['Sí, es mi cuenta', 'No'])) };
  }

  const leaving = isBack(answer) && !attachment;
  if (leaving && [STEPS.HOME, STEPS.LINK].includes(current.step)) return enterShop(await services.loadCatalog());

  const account = await services.account.read();
  if (account.estado !== 'conectado') {
    if (account.estado === 'sin_conectar' && current.step === STEPS.LINK) return readCode(text, account, services, settings);
    return enterAccount(services, settings, 'Este WhatsApp ya no está conectado.');
  }

  if (TOP_UP_STEPS.includes(current.step)) {
    // Si en medio se conectó otra cuenta, lo escrito era para la anterior.
    if (current.shop?.topUp?.client !== account.cliente) return showAccount(account, 'La cuenta conectada cambió. Empieza la recarga otra vez.');
    if (!account.abierta) return showAccount(account, closedNotice(account));
    if (!account.pagos.length) return showAccount(account, 'La tienda todavía no tiene datos de pago. Escríbele para que te los pase.');
    return advanceTopUp(current, text, attachment, account, services, settings);
  }

  if (current.step === STEPS.LINK) return showAccount(account);
  if (answer !== '1' || attachment) return showAccount(account, WRONG);
  if (!account.abierta) return showAccount(account, closedNotice(account));
  if (!account.pagos.length) return showAccount(account, 'La tienda todavía no tiene datos de pago. Escríbele para que te los pase.');
  return askAmount(account, { client: account.cliente });
}
