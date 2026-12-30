import { advanceAccount, enterAccount, isAccountStep, isWaitingForPhoto } from './account.js';
import { advance } from './conversation.js';
import { advancePurchase, enterRenewals, isPurchaseStep, startPurchase } from './purchase.js';
import { SHOP_FLOW, advanceShop, enterShop, simplify } from './shop.js';

/**
 * Menú único: decide a qué flujo va cada mensaje.
 *
 * Cada conversación dice en qué flujo está con `flow`. Las de tutorías no lo
 * llevan: conservan la forma de siempre, así que las que estaban a medias
 * antes de encender el menú continúan donde iban. Cambiar de flujo empieza una
 * conversación nueva: nada de lo escrito en uno pasa al otro.
 */
export const MENU_FLOW = 'menu';

const MENU_WORDS = ['menu', 'inicio', 'hola'];
const MENU_TEXT = '¿Qué necesitas? Responde con el número.\n\n*1.* Tienda de streaming\n*2.* Tutorías';
const SHOP_DOWN = 'Ahora mismo no puedo consultar la tienda. Intenta de nuevo en unos minutos o escribe *menú* para volver al inicio.';

function showMenu(greeting = '¡Hola! Soy Kazu, tu asistente.') {
  return { conversation: { flow: MENU_FLOW, step: 'menu', data: {} }, reply: `${greeting}\n\n${MENU_TEXT}` };
}

function chosenFlow(answer) {
  const shop = answer === '1' || /\b(tienda|streaming)\b/.test(answer);
  const tutoring = answer === '2' || /\btutor(ia|ias)?\b/.test(answer);
  if (shop === tutoring) return null; // Ninguna, o las dos: hay que preguntar de nuevo.
  return shop ? 'shop' : 'tutoring';
}

/**
 * Versión de `advance` con menú. `services.loadCatalog` lee la tienda,
 * `services.account` la cuenta de quien escribe y `services.purchase` compra y
 * pide renovaciones; si fallan, el cliente recibe un aviso y las tutorías
 * siguen funcionando.
 */
export async function advanceWithMenu(current, incomingText, settings, attachment, services) {
  const text = incomingText?.trim() ?? '';
  const answer = simplify(text);

  // El texto que acompaña al comprobante no es una orden: "hola" con la foto no la descarta.
  const isReceipt = Boolean(attachment) && isWaitingForPhoto(current);
  if (!current || (MENU_WORDS.includes(answer) && !isReceipt)) return showMenu();
  if (current.flow !== MENU_FLOW && current.flow !== SHOP_FLOW) return advance(current, text, settings, attachment);

  const inAccount = isAccountStep(current);
  if (!text && !(inAccount && attachment)) return { conversation: current, reply: 'Aquí solo puedo leer respuestas escritas. Responde con el número de una opción o escribe *menú*.' };

  let turn = async () => {
    if (inAccount) return advanceAccount(current, text, attachment, services, settings);
    if (isPurchaseStep(current)) return advancePurchase(current, text, attachment, services, settings);
    const result = advanceShop(current, text, await services.loadCatalog());
    if (result.buy) return startPurchase(result.buy, services, settings);
    if (result.openRenewals) return enterRenewals(services, settings);
    return result.openAccount ? enterAccount(services, settings) : result;
  };
  if (current.flow === MENU_FLOW) {
    const flow = chosenFlow(answer);
    if (!flow) return showMenu('No reconocí esa opción.');
    if (flow === 'tutoring') {
      const welcome = advance(undefined, text, settings);
      return { ...welcome, reply: `${welcome.reply}\n\n(Si querías otra cosa, escribe *menú*.)` };
    }
    turn = async () => enterShop(await services.loadCatalog());
  }

  try {
    return await turn();
  } catch (error) {
    await services.onCatalogError?.(error);
    return { conversation: current, reply: SHOP_DOWN };
  }
}
