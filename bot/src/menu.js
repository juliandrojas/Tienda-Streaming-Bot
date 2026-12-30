import { advance } from './conversation.js';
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
 * Versión de `advance` con menú. `loadCatalog` lee la tienda; si falla, el
 * cliente recibe un aviso y las tutorías siguen funcionando.
 */
export async function advanceWithMenu(current, incomingText, settings, attachment, { loadCatalog, onCatalogError }) {
  const text = incomingText?.trim() ?? '';
  const answer = simplify(text);

  if (!current || MENU_WORDS.includes(answer)) return showMenu();
  if (current.flow !== MENU_FLOW && current.flow !== SHOP_FLOW) return advance(current, text, settings, attachment);

  if (!text) return { conversation: current, reply: 'Aquí solo puedo leer respuestas escritas. Responde con el número de una opción o escribe *menú*.' };

  let turn = (catalog) => advanceShop(current, text, catalog);
  if (current.flow === MENU_FLOW) {
    const flow = chosenFlow(answer);
    if (!flow) return showMenu('No reconocí esa opción.');
    if (flow === 'tutoring') {
      const welcome = advance(undefined, text, settings);
      return { ...welcome, reply: `${welcome.reply}\n\n(Si querías otra cosa, escribe *menú*.)` };
    }
    turn = enterShop;
  }

  let catalog;
  try {
    catalog = await loadCatalog();
  } catch (error) {
    await onCatalogError?.(error);
    return { conversation: current, reply: SHOP_DOWN };
  }
  return turn(catalog);
}
