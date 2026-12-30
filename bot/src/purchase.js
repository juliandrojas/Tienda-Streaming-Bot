import { randomUUID } from 'node:crypto';
import { clean, enterAccount, paragraphs, yesOrNo } from './account.js';
import { SHOP_FLOW, enterShop, isBack, money, numbered, simplify } from './shop.js';

/**
 * Comprar una cuenta y pedir una renovación. La base decide si se puede y
 * cobra; aquí solo se muestra y se confirma.
 *
 * Cada resumen con "¿confirmas?" lleva un intento (`attempt`). Si el cliente
 * responde "1" dos veces, o si la primera respuesta se perdió, el intento es el
 * mismo y la base no cobra de nuevo. No basta con el ID del mensaje: el segundo
 * "1" es otro mensaje.
 *
 * Las claves nunca pasan por aquí: se ven en "Mis compras".
 */
const STEPS = { EMAIL: 'buy_email', CONFIRM: 'buy_confirm', RENEWALS: 'renewals', RENEW_CONFIRM: 'renew_confirm' };
const DONE = 'done'; // Lo que se escriba después vuelve a la lista de la tienda.
const WRONG = 'No reconocí esa opción.';
const HINT = 'Escribe *0* para volver o *menú* para ir al inicio.';
const NOT_CHARGED = 'No te cobré nada.';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]+$/;
const MAX_EMAIL = 120;

export const isPurchaseStep = (conversation) => conversation?.flow === SHOP_FLOW && Object.values(STEPS).includes(conversation.step);

const screen = (step, shop, ...parts) => ({
  conversation: { flow: SHOP_FLOW, step, data: {}, shop },
  reply: paragraphs(...parts)
});

/** Los estados que no dependen de lo que se compra o renueva. */
async function leave(result, services, settings, notice = '') {
  if (result.estado === 'sin_conectar') return enterAccount(services, settings, 'Para comprar o renovar por aquí, primero conecta tu cuenta.');
  if (result.estado === 'otra_cuenta') return enterAccount(services, settings, `La cuenta conectada cambió. ${NOT_CHARGED} Empieza otra vez.`);
  const reasons = {
    // Con la tienda cerrada, la lista ya lo explica.
    cerrada: NOT_CHARGED,
    apagado: `Las compras por WhatsApp están apagadas por ahora. ${NOT_CHARGED}`,
    agotado: `Ese producto se agotó. ${NOT_CHARGED}`,
    no_esta: `Eso ya no está disponible. ${NOT_CHARGED}`
  };
  return enterShop(await services.loadCatalog(), notice || (reasons[result.estado] ?? NOT_CHARGED));
}

/** "Mi saldo" ya ofrece recargar con el 1. */
function notEnough(price, balance, info, services, settings) {
  return enterAccount(services, settings, `No te alcanza: vale ${money(price, info)} y tienes ${money(balance, info)} disponibles. Te faltan *${money(price - balance, info)}*. ${NOT_CHARGED}`);
}

// ---------- comprar ----------

function askEmail(purchase, notice) {
  return screen(STEPS.EMAIL, { purchase }, notice,
    'Este producto se activa en tu propia cuenta. Escribe el correo donde lo quieres.', HINT);
}

function askConfirmation(quote, purchase, notice) {
  const facts = [
    '*Revisa tu compra*',
    `Producto: *${clean(quote.producto_nombre, 80)}* (${quote.dias} ${quote.dias === 1 ? 'día' : 'días'})`,
    quote.descuento > 0 ? `Precio: ${money(quote.precio, quote)}\nDescuento: -${money(quote.descuento, quote)}` : '',
    `Total: *${money(quote.total, quote)}*`,
    `Tu saldo: ${money(quote.saldo, quote)} → te quedan ${money(quote.saldo - quote.total, quote)}`,
    purchase.email ? `Correo para activarlo: ${purchase.email}` : ''
  ].filter(Boolean).join('\n');
  return screen(STEPS.CONFIRM, { purchase: { ...purchase, total: quote.total } }, notice,
    quote.reciente ? `Ojo: hace unos minutos ya compraste este producto (pedido #${quote.reciente}). Si confirmas, compras *otro*.` : '',
    facts, `¿Lo compro?\n${numbered(['Sí, comprar', 'No, cancelar'])}`, HINT);
}

/** Vuelve a leer precio y saldo y muestra lo que falte: el correo o el resumen. */
async function review(purchase, services, settings, notice) {
  const quote = await services.purchase.quote(purchase.product);
  if (quote.estado !== 'ok') return leave(quote, services, settings);
  if (purchase.client && purchase.client !== quote.cliente) return leave({ estado: 'otra_cuenta' }, services, settings);
  if (quote.saldo < quote.total) return notEnough(quote.total, quote.saldo, quote, services, settings);
  const current = { ...purchase, client: quote.cliente };
  return quote.pide_correo && !current.email ? askEmail(current, notice) : askConfirmation(quote, current, notice);
}

export function startPurchase(product, services, settings) {
  return review({ product, attempt: services.purchase.attempt }, services, settings);
}

function showBought(result) {
  const link = result.url ? `${result.url}/?ver=compras` : '';
  return screen(DONE, {},
    `¡Listo! Compraste *${clean(result.producto_nombre, 80)}* (pedido #${result.pedido}) por ${money(result.total, result)}. Tu saldo es ${money(result.saldo, result)}.`,
    result.pide_correo
      ? 'La tienda la activará en el correo que escribiste. Mira el estado en *Mis compras*:'
      : 'Los datos para entrar están en *Mis compras*. Por seguridad no los envío por aquí:',
    link ? `${link}\nEntra con tu cuenta de la tienda.` : 'Entra con tu cuenta a la página de la tienda.',
    'Escribe *0* para seguir en la tienda o *menú* para ir al inicio.');
}

/** Si la base no contestó, la compra pudo quedar hecha: repetir el mismo intento lo aclara. */
async function unsure(current, error, services) {
  await services.onCatalogError?.(error);
  return { conversation: { ...current, shop: { ...current.shop, unsure: true } }, reply: 'La tienda no me respondió y no sé si quedó registrado. Espera un momento y responde *1* otra vez: no se cobra ni se registra dos veces.' };
}

async function confirmPurchase(current, services, settings) {
  const { purchase } = current.shop;
  let result;
  try { result = await services.purchase.buy(purchase); } catch (error) { return unsure(current, error, services); }
  switch (result.estado) {
    case 'comprado': return showBought(result);
    case 'precio': return review(purchase, services, settings, `El precio cambió. ${NOT_CHARGED} Revisa el nuevo total.`);
    case 'saldo': return notEnough(result.total, result.saldo, result, services, settings);
    case 'correo': return askEmail({ ...purchase, email: undefined }, 'Ese correo no sirve.');
    default: return leave(result, services, settings);
  }
}

// ---------- renovar ----------

function dueText({ quedan, vence }) {
  if (quedan < 0) return `venció el ${vence}`;
  if (quedan === 0) return 'vence hoy';
  return `vence el ${vence} (${quedan === 1 ? 'queda 1 día' : `quedan ${quedan} días`})`;
}

function showRenewals(info, notice) {
  const lines = info.cuentas.map((item) => `${clean(item.nombre, 80)} · pedido #${item.pedido}\n${dueText(item)} · ${item.pedida ? '*ya pedida, en revisión*' : money(item.precio, info)}`);
  return screen(STEPS.RENEWALS, { options: info.cuentas.map((item) => item.id) }, notice,
    '*Renovar una cuenta*\n¿Cuál quieres renovar? Responde con el número.', numbered(lines), HINT);
}

export async function enterRenewals(services, settings, notice = '') {
  const info = await services.purchase.renewals();
  if (info.estado !== 'ok') return leave(info, services, settings);
  if (!info.cuentas.length) return leave(info, services, settings, paragraphs(notice, 'No tienes cuentas para renovar. Aparecen aquí cuando les quedan 7 días o menos.'));
  return showRenewals(info, notice);
}

async function chooseRenewal(choice, services, settings) {
  const info = await services.purchase.renewals();
  if (info.estado !== 'ok') return leave(info, services, settings);
  const item = info.cuentas.find((entry) => entry.id === choice);
  if (!item) return enterRenewals(services, settings, choice === undefined ? WRONG : 'Esa cuenta ya no se puede renovar por aquí.');
  if (item.pedida) return showRenewals(info, 'Esa ya la pediste. La tienda la está revisando.');
  const available = info.saldo - info.comprometido;
  if (available < item.precio) return notEnough(item.precio, available, info, services, settings);
  return screen(STEPS.RENEW_CONFIRM, { renewal: { item: item.id, price: item.precio, client: info.cliente, attempt: services.purchase.attempt } },
    `*Revisa tu renovación*\nCuenta: *${clean(item.nombre, 80)}* (pedido #${item.pedido}), ${dueText(item)}\nPrecio: *${money(item.precio, info)}*\nSe le suman: ${item.dias} ${item.dias === 1 ? 'día' : 'días'}`,
    'Todavía *no te cobro*. La tienda confirma que pueda renovar esa cuenta y, al aprobarla, se descuenta de tu saldo.',
    `¿La pido?\n${numbered(['Sí, pedirla', 'No, cancelar'])}`, HINT);
}

async function confirmRenewal(current, services, settings) {
  const { renewal } = current.shop;
  let result;
  try { result = await services.purchase.requestRenewal(renewal); } catch (error) { return unsure(current, error, services); }
  switch (result.estado) {
    case 'pendiente':
      return screen(DONE, {}, `Listo, la tienda recibió tu solicitud. Quedó *pendiente de aprobación*: deja ${money(renewal.price, result)} en tu saldo para que la puedan aprobar.`,
        'La nueva fecha saldrá en *Mis compras*. Escribe *0* para seguir en la tienda o *menú* para ir al inicio.');
    case 'ya_pedida': return enterRenewals(services, settings, 'Esa ya la pediste. La tienda la está revisando.');
    case 'precio': return enterRenewals(services, settings, `El precio cambió. ${NOT_CHARGED} Elige otra vez.`);
    case 'saldo': return notEnough(renewal.price, result.saldo - result.comprometido, result, services, settings);
    default: return leave(result, services, settings);
  }
}

/** Avanza un paso de una compra o una renovación. */
export async function advancePurchase(current, text, attachment, services, settings) {
  // Una foto no confirma nada, aunque traiga un "1" escrito.
  const answer = attachment ? '' : simplify(text);
  const goBack = isBack(answer);

  if (current.step === STEPS.EMAIL) {
    if (goBack) return enterShop(await services.loadCatalog());
    const email = attachment ? '' : text.trim().toLowerCase();
    const { purchase } = current.shop;
    if (!EMAIL.test(email) || email.length > MAX_EMAIL) return askEmail(purchase, 'Eso no parece un correo.');
    return review({ ...purchase, email }, services, settings);
  }
  if (current.step === STEPS.RENEWALS) {
    if (goBack) return enterShop(await services.loadCatalog());
    return chooseRenewal(/^\d{1,3}$/.test(answer) ? current.shop.options[Number(answer) - 1] : undefined, services, settings);
  }

  const buying = current.step === STEPS.CONFIRM;
  const accepted = goBack ? false : yesOrNo(answer);
  // Antes de decir "no te cobré", averigua si la compra dudosa quedó hecha. Con total 0 la base nunca compra.
  if (buying && !accepted && current.shop.unsure) {
    const result = await services.purchase.buy({ ...current.shop.purchase, total: 0 });
    if (result.estado === 'comprado') return showBought(result);
  }
  if (accepted === null) {
    return buying ? review(current.shop.purchase, services, settings, WRONG)
      : { conversation: current, reply: paragraphs(WRONG, `¿Pido la renovación?\n${numbered(['Sí, pedirla', 'No, cancelar'])}`, HINT) };
  }
  if (accepted) return buying ? confirmPurchase(current, services, settings) : confirmRenewal(current, services, settings);
  if (!buying) return enterRenewals(services, settings, goBack || current.shop.unsure ? '' : 'Cancelado. No pedí ninguna renovación.');
  return enterShop(await services.loadCatalog(), goBack ? '' : 'Cancelado. No compré nada.');
}

// ---------- lo que se le pide a la base ----------

/** Atado a quien escribe: ni el diálogo ni el cliente eligen el contacto. */
export function createPurchaseService({ store, contact, messageId, onNotice }) {
  return {
    /** El que usará el próximo resumen. El reintento del mismo mensaje da el mismo. */
    attempt: messageId ?? randomUUID(),
    quote: (product) => store.quotePurchase(contact, product),
    renewals: () => store.renewableItems(contact),

    async buy(purchase) {
      const result = await store.buyProduct(contact, purchase);
      if (result.nueva) {
        onNotice([`Nueva compra por WhatsApp (pedido #${result.pedido})`, `Cliente: ${clean(result.nombre)}`, `Producto: ${clean(result.producto_nombre, 80)}`, `Total: ${Number(result.total).toLocaleString('es-CO')}`,
          result.pide_correo ? 'Falta activarla: el correo del cliente está en el chat del panel.' : ''].filter(Boolean).join('\n'));
      }
      return result;
    },

    async requestRenewal(renewal) {
      const result = await store.requestRenewal(contact, renewal);
      if (result.nueva) {
        const item = result.cuentas.find((entry) => entry.id === renewal.item);
        onNotice([`Renovación por aprobar`, `Cliente: ${clean(result.nombre)}`, `Cuenta: ${clean(item?.nombre, 80)} (pedido #${item?.pedido})`, `Precio: ${Number(renewal.price).toLocaleString('es-CO')}`,
          'Confírmala con tu proveedor y apruébala en el panel, en Vencen. Todavía no se cobró.'].join('\n'));
      }
      return result;
    }
  };
}
