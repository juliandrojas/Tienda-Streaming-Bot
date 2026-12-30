/**
 * La tienda dentro del bot: muestra el catálogo, no vende. No conoce WhatsApp
 * ni la base de datos; recibe el catálogo ya leído con bot_catalogo(). El saldo
 * y las recargas están en account.js.
 *
 * El diálogo guarda en `shop.options` lo que cada número significaba cuando el
 * cliente lo vio. Así, si el catálogo cambia, el número no apunta a otro producto.
 */
export const SHOP_FLOW = 'shop';

const STEPS = { TYPES: 'types', PRODUCTS: 'products', PRODUCT: 'product' };
const ACCOUNT_OPTION = 'account';
const TYPES = { pantalla: 'Pantallas', cuenta: 'Cuentas completas', servicio: 'Servicios' };
const BACK_WORDS = ['0', 'volver', 'atras'];
const HINT_MENU = 'Escribe *menú* para volver al inicio.';
const HINT_BACK = 'Escribe *0* para volver o *menú* para ir al inicio.';

/** Minúsculas, sin tildes ni signos al final: "Menú!" y "menu" son lo mismo. */
export function simplify(text) {
  return (text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/[\s.,!?)]+$/, '');
}

export const isBack = (answer) => BACK_WORDS.includes(answer);
export const numbered = (lines) => lines.map((line, index) => `*${index + 1}.* ${line}`).join('\n');
const availability = (product) => (product.disponible ? 'Disponible' : 'Agotado');

export function money(amount, catalog) {
  const symbol = catalog.moneda_simbolo ?? '$';
  try { return symbol + Number(amount).toLocaleString(catalog.moneda_locale || 'es-CO'); } catch { return symbol + Number(amount).toLocaleString('es-CO'); }
}

export function closedNotice(catalog) {
  return `La tienda está cerrada por ahora.${catalog.mensaje_cerrado ? ` ${catalog.mensaje_cerrado}` : ''}`;
}

function state(step, shop) {
  // `data` queda vacío: es el cajón de las tutorías y aquí no se usa.
  return { flow: SHOP_FLOW, step, data: {}, shop };
}

function showTypes(catalog, notice = '') {
  const types = Object.keys(TYPES).filter((type) => catalog.productos.some((product) => product.tipo === type));
  const intro = [notice, catalog.abierta ? '' : `${closedNotice(catalog)} Igual puedes mirar los productos.`].filter(Boolean);
  if (!types.length) intro.push('Todavía no hay productos para mostrar.');
  const options = catalog.cuentas ? [...types, ACCOUNT_OPTION] : types;
  if (!options.length) return { conversation: state(STEPS.TYPES, { options }), reply: [...intro, HINT_MENU].join('\n\n') };
  return {
    conversation: state(STEPS.TYPES, { options }),
    reply: [...intro, `*${catalog.nombre}*\n¿Qué quieres ver? Responde con el número.`, numbered(options.map((option) => TYPES[option] ?? 'Mi saldo y recargas')), HINT_MENU].join('\n\n')
  };
}

function showProducts(type, catalog, notice = '') {
  const products = catalog.productos.filter((product) => product.tipo === type);
  if (!products.length) return showTypes(catalog, notice || `Ya no hay productos en ${TYPES[type] ?? 'esa sección'}.`);
  return {
    conversation: state(STEPS.PRODUCTS, { type, options: products.map((product) => product.id) }),
    reply: [
      notice,
      `*${TYPES[type]}*`,
      numbered(products.map((product) => `${product.nombre}: ${money(product.precio, catalog)} · ${availability(product)}`)),
      `Responde con el número para ver el detalle. ${HINT_BACK}`
    ].filter(Boolean).join('\n\n')
  };
}

function buyingHelp(product, catalog) {
  if (!catalog.abierta) return closedNotice(catalog);
  if (!product.disponible) return 'Ahora mismo no quedan. Puedes elegir otro producto.';
  return catalog.url ? `Para comprarlo, entra a la tienda: ${catalog.url}` : 'Para comprarlo, entra a la página de la tienda.';
}

function showProduct(product, shop, catalog) {
  const before = product.precio_antes ? ` (antes ${money(product.precio_antes, catalog)})` : '';
  const facts = [
    `*${product.nombre}*`,
    product.nota,
    `Precio: *${money(product.precio, catalog)}*${before}`,
    `Duración: ${product.dias} ${product.dias === 1 ? 'día' : 'días'}`,
    `Estado: *${availability(product)}*`,
    product.pide_correo ? 'Se activa en tu propia cuenta: después de comprar se te pide el correo.' : ''
  ].filter(Boolean).join('\n');
  return { conversation: state(STEPS.PRODUCT, shop), reply: [facts, buyingHelp(product, catalog), HINT_BACK].join('\n\n') };
}

export function enterShop(catalog, notice = '') {
  return showTypes(catalog, notice);
}

/** Avanza un paso dentro de la tienda. `openAccount` pide pasar a account.js. */
export function advanceShop(current, text, catalog) {
  const { type, options = [] } = current.shop ?? {};
  const answer = simplify(text);
  const choice = /^\d{1,3}$/.test(answer) ? options[Number(answer) - 1] : undefined;
  const wrong = 'No reconocí esa opción.';

  if (current.step === STEPS.PRODUCTS || current.step === STEPS.PRODUCT) {
    if (isBack(answer)) return current.step === STEPS.PRODUCT ? showProducts(type, catalog) : showTypes(catalog);
    if (choice === undefined) return showProducts(type, catalog, wrong);
    const product = catalog.productos.find((item) => item.id === choice);
    if (!product) return showProducts(type, catalog, 'Ese producto ya no está en la tienda. Esta es la lista actual.');
    return showProduct(product, { type, options }, catalog);
  }

  if (choice === ACCOUNT_OPTION) return { openAccount: true };
  if (choice !== undefined) return showProducts(choice, catalog);
  return showTypes(catalog, isBack(answer) ? '' : wrong);
}
