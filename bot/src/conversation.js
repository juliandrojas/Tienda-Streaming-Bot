const STEPS = {
  CONTACT: 'contact',
  NEED: 'need',
  MATERIAL: 'material',
  RECOMMENDATION: 'recommendation',
  RATE: 'rate',
  AVAILABILITY: 'availability',
  CONFIRMATION: 'confirmation',
  COMPLETED: 'completed'
};

const RESPONSE_WINDOW = 'El tutor responde mensajes entre 12:00 m. y 1:00 p. m., o después de las 5:00 p. m.';
const SESSION_MINUTES = 60;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_NAME_LENGTH = 80;
const MAX_NEED_LENGTH = 500;

/** Aviso de tratamiento de datos personales (Ley 1581 de 2012 y Decreto 1377 de 2013). */
function privacyNotice(settings = {}) {
  const policy = settings.privacyPolicyUrl ? ` Consulta la política de tratamiento de datos en ${settings.privacyPolicyUrl}.` : '';
  return `Tratamiento de datos: usaremos tu nombre, número, tema y horario solo para gestionar tu tutoría (Ley 1581 de 2012). Puedes pedir en cualquier momento que consultemos, corrijamos o eliminemos tus datos.${policy} Si me escribes tu nombre, autorizas este tratamiento.`;
}

export function welcomeMessage(settings = {}) {
  return `¡Hola! Soy Kazu, el asistente de tutorías. Te ayudaré a organizar tu clase.\n\n${RESPONSE_WINDOW}\n\n${privacyNotice(settings)}\n\n¿Cómo te llamas?`;
}

export const firstMessage = welcomeMessage();

/** Pregunta pendiente de cada paso, para repetirla cuando la respuesta no sirve. */
const STEP_PROMPTS = {
  [STEPS.CONTACT]: '¿Cómo te llamas?',
  [STEPS.NEED]: '¿Qué materia o tema necesitas reforzar y para cuándo?',
  [STEPS.MATERIAL]: 'Responde *sí* para enviar material o *no* si no lo tienes.',
  [STEPS.RECOMMENDATION]: '¿Te parece bien esta preparación? Responde *sí* para continuar.',
  [STEPS.RATE]: '¿Quieres continuar con la tarifa indicada? Responde *sí* o *no*.',
  [STEPS.AVAILABILITY]: 'Escríbeme el día, la fecha y la hora que prefieres.',
  [STEPS.CONFIRMATION]: 'Responde *sí* para confirmar o *no* para cambiar el horario.',
  [STEPS.COMPLETED]: 'Tu solicitud ya está registrada. Escribe *inicio* si quieres crear una nueva.'
};

function normalize(text) {
  return text.trim().toLowerCase();
}

function isYes(text) {
  return ['si', 'sí', 's', 'yes'].includes(normalize(text));
}

function isNo(text) {
  return ['no', 'n'].includes(normalize(text));
}

function choices(prefix) {
  return {
    buttonText: 'Elegir',
    rows: [
      { id: `${prefix}_yes`, title: 'Sí, continuar', description: 'Confirmar esta opción' },
      { id: `${prefix}_no`, title: 'No', description: 'Cambiar o finalizar' }
    ]
  };
}

const months = {
  enero: 0,
  febrero: 1,
  marzo: 2,
  abril: 3,
  mayo: 4,
  junio: 5,
  julio: 6,
  agosto: 7,
  septiembre: 8,
  setiembre: 8,
  octubre: 9,
  noviembre: 10,
  diciembre: 11
};

const weekdays = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  'miércoles': 3,
  miercoles: 3,
  jueves: 4,
  viernes: 5,
  sábado: 6,
  sabado: 6
};

const WORK_SCHEDULE = 'lunes a viernes, de 8:00 a. m. a 12:00 m. y de 1:00 p. m. a 5:00 p. m.';
const WORK_BLOCKS = [[8 * 60, 12 * 60], [13 * 60, 17 * 60]];

/** La tutoría dura una hora: ningún minuto de la sesión puede caer en horario laboral. */
function conflictsWithWorkSchedule(weekday, startMinutes) {
  const endMinutes = startMinutes + SESSION_MINUTES;
  return weekday >= 1 && weekday <= 5 && WORK_BLOCKS.some(([blockStart, blockEnd]) => startMinutes < blockEnd && endMinutes > blockStart);
}

function formatHour(hour, minute, period) {
  const displayHour = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  const displayPeriod = period
    ? (period.startsWith('a') ? 'a. m.' : 'p. m.')
    : (hour >= 12 ? 'p. m.' : 'a. m.');
  return `${displayHour}:${String(minute).padStart(2, '0')} ${displayPeriod}`;
}

/** Fecha de hoy en Colombia (UTC-5, sin horario de verano). */
function bogotaToday(now) {
  const local = new Date(now.getTime() - 5 * 60 * 60 * 1000);
  return { year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate() };
}

/**
 * Acepta, por ejemplo, "lunes 21 de septiembre de 2026, 5:00 p. m.".
 * Valida que la fecha y el día de la semana realmente coincidan.
 */
function parseAvailability(text, settings) {
  const pattern = /^(domingo|lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado)\s+(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s+de\s+(\d{4}))?\s*,?\s*(?:a\s+las\s+)?(\d{1,2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?$/i;
  const match = text.trim().match(pattern);
  if (!match) return { error: 'format' };

  const [, weekdayName, dayText, monthName, yearText, hourText, minuteText, periodText] = match;
  const weekday = normalize(weekdayName);
  const month = normalize(monthName);
  const day = Number(dayText);
  const now = settings.now ? new Date(settings.now) : new Date();
  const today = bogotaToday(now);
  let year = yearText ? Number(yearText) : today.year;
  // Sin año explícito, una fecha que ya pasó este año se refiere al próximo
  // (por ejemplo, "lunes 4 de enero" escrito en diciembre).
  if (!yearText && (months[month] < today.month || (months[month] === today.month && day < today.day))) year += 1;
  let hour = Number(hourText);
  const minute = minuteText ? Number(minuteText) : 0;
  const period = periodText ? normalize(periodText).replace(/\s/g, '') : null;

  if (minute > 59 || hour < 0 || hour > 23 || !Object.hasOwn(months, month)) return { error: 'time' };
  if (period) {
    if (hour < 1 || hour > 12) return { error: 'time' };
    if (period.startsWith('a') && hour === 12) hour = 0;
    if (period.startsWith('p') && hour !== 12) hour += 12;
  } else if (hour < 13) {
    return { error: 'period' };
  }

  const date = new Date(Date.UTC(year, months[month], day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== months[month] ||
    date.getUTCDate() !== day ||
    date.getUTCDay() !== weekdays[weekday]
  ) return { error: 'date' };

  const formattedWeekday = `${weekday[0].toUpperCase()}${weekday.slice(1)}`;
  const formattedMonth = month === 'setiembre' ? 'septiembre' : month;
  const scheduledAt = `${year}-${String(months[month] + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-05:00`;
  const startMinutes = hour * 60 + minute;
  if (new Date(scheduledAt) <= now) return { error: 'past' };
  if (weekdays[weekday] === 0) return { error: 'sunday' };
  if (startMinutes < (settings.startHour ?? 7) * 60 || startMinutes + SESSION_MINUTES > (settings.endHour ?? 21) * 60) return { error: 'businessHours' };
  if (conflictsWithWorkSchedule(weekdays[weekday], startMinutes)) return { error: 'workSchedule' };

  return {
    availability: `${formattedWeekday} ${day} de ${formattedMonth} de ${year}, ${formatHour(hour, minute, period)}`,
    scheduledAt
  };
}

function exampleDate(settings) {
  const year = bogotaToday(settings.now ? new Date(settings.now) : new Date()).year;
  return `“lunes 21 de septiembre de ${year}, 6:00 p. m.”`;
}

function availabilityErrorReply(error, settings) {
  const example = exampleDate(settings);
  switch (error) {
    case 'past':
      return 'Ese horario ya pasó. Elige una fecha y hora posteriores a este momento.';
    case 'businessHours':
      return `Solo podemos agendar entre ${settings.startHour ?? 7}:00 y ${settings.endHour ?? 21}:00. La tutoría dura una hora, así que debe terminar a más tardar a las ${settings.endHour ?? 21}:00. Elige otra hora.`;
    case 'workSchedule':
      return `No podemos agendar en horario laboral: ${WORK_SCHEDULE} La tutoría dura una hora, así que tampoco puede cruzarse con ese horario. Elige otra hora.`;
    case 'sunday':
      return 'No agendamos tutorías los domingos. Elige otro día, por favor.';
    case 'date':
      return 'El día de la semana no coincide con la fecha, o esa fecha no existe. Revísala e intenta de nuevo.';
    case 'period':
      return `Falta indicar si la hora es a. m. o p. m. Por ejemplo: ${example}.`;
    case 'time':
      return 'La hora no es válida. Usa una hora entre 1:00 y 12:59 con a. m. o p. m.';
    default:
      return `Escríbeme el día, la fecha y la hora. Por ejemplo: ${example}.`;
  }
}

function reset() {
  return { step: STEPS.CONTACT, data: {} };
}

/**
 * Respuesta cuando otro estudiante ya reservó un horario que se cruza. El
 * webhook la usa porque solo él puede consultar la base de datos.
 */
export function slotTaken(conversation) {
  const { availability, scheduledAt, ...data } = conversation?.data ?? {};
  return {
    conversation: { step: STEPS.AVAILABILITY, data },
    reply: 'Ese horario ya está reservado por otro estudiante. Indícame otro día y hora, por favor.'
  };
}

/**
 * Avanza una conversación. No conoce WhatsApp ni HTTP: por eso es fácil de probar.
 * Si el resultado propone o confirma un horario, lo devuelve en `slot` para que
 * el webhook verifique que no se cruce con otra tutoría.
 */
export function advance(current, incomingText, settings, attachment = null) {
  const text = incomingText?.trim() ?? '';

  // Un contacto nuevo siempre recibe primero la bienvenida y el aviso de datos;
  // así su primer mensaje ("Buenas, quiero clases") no se guarda como nombre.
  if (!current) return { conversation: reset(), reply: welcomeMessage(settings) };

  if (text && ['menu', 'inicio', 'hola'].includes(normalize(text))) {
    return { conversation: reset(), reply: welcomeMessage(settings) };
  }

  const conversation = current;
  const data = conversation.data ?? {};

  if (attachment && conversation.step === STEPS.MATERIAL) {
    const materials = [...(data.materials ?? []), attachment];
    return {
      conversation: { step: STEPS.MATERIAL, data: { ...data, materials, material: `${materials.length} adjunto(s)` } },
      reply: `Recibí ${attachment.name ? `*${attachment.name}*` : `un(a) ${attachment.type}`}. Puedes enviar más archivos o escribe *listo* para continuar.`
    };
  }
  if (attachment && !text) {
    return {
      conversation,
      reply: `Recibí tu archivo, pero en este paso necesito una respuesta escrita.\n\n${STEP_PROMPTS[conversation.step] ?? STEP_PROMPTS[STEPS.CONTACT]}`
    };
  }
  if (!text) return { conversation, reply: 'No alcancé a leer tu mensaje. ¿Podrías escribirlo de nuevo?' };
  if (text.length > MAX_MESSAGE_LENGTH) {
    return { conversation, reply: `Tu mensaje es muy largo. Resúmelo en menos de ${MAX_MESSAGE_LENGTH} caracteres, por favor.` };
  }

  switch (conversation.step) {
    case STEPS.CONTACT:
      if (text.length > MAX_NAME_LENGTH) return { conversation, reply: `Escríbeme solo tu nombre, en menos de ${MAX_NAME_LENGTH} caracteres.` };
      return {
        conversation: { step: STEPS.NEED, data: { ...data, name: text, privacyAcceptedAt: new Date().toISOString() } },
        reply: `¡Mucho gusto, ${text}!\n\n${STEP_PROMPTS[STEPS.NEED]}`
      };
    case STEPS.NEED:
      if (text.length > MAX_NEED_LENGTH) return { conversation, reply: `Resume el tema en menos de ${MAX_NEED_LENGTH} caracteres, por favor.` };
      return {
        conversation: { step: STEPS.MATERIAL, data: { ...data, need: text } },
        reply: '¿Tienes una guía, taller, fotos o apuntes para revisar? Puedes adjuntar imágenes, documentos, audio o video.',
        options: choices('material')
      };
    case STEPS.MATERIAL:
      if (isNo(text)) {
        return {
          conversation: { step: STEPS.RECOMMENDATION, data: { ...data, material: 'No tiene material' } },
          reply: 'No hay problema. Recomiendo tener a mano el temario, los últimos apuntes y las dudas puntuales antes de iniciar.\n\n¿Te parece bien esta preparación?',
          options: choices('recommendation')
        };
      }
      if (isYes(text)) {
        return {
          conversation: { step: STEPS.MATERIAL, data: { ...data, material: 'Pendiente de recibir' } },
          reply: 'Perfecto. Envía ahora las fotos, PDF o enlace. Cuando termines, escribe *listo*.'
        };
      }
      if (normalize(text) === 'listo') {
        return {
          conversation: { step: STEPS.RECOMMENDATION, data: { ...data, material: data.material ?? 'Recibido' } },
          reply: 'Gracias. Revisaremos el material antes de la sesión y empezaremos por los ejercicios que más te cuesten.\n\n¿Te parece bien esta preparación?',
          options: choices('recommendation')
        };
      }
      return { conversation, reply: STEP_PROMPTS[STEPS.MATERIAL] };
    case STEPS.RECOMMENDATION:
      if (!isYes(text)) return { conversation, reply: 'Para continuar, responde *sí*. Si quieres cambiar la necesidad, escribe *inicio* y empezamos de nuevo.' };
      return {
        conversation: { step: STEPS.RATE, data },
        reply: `La tarifa es *${settings.price}* una hora de tutoría.\n\n¿Quieres continuar?`,
        options: choices('rate')
      };
    case STEPS.RATE:
      if (isNo(text)) return { conversation: reset(), reply: 'Entiendo. Si más adelante quieres agendar una tutoría, escribe *inicio*. ¡Gracias!' };
      if (!isYes(text)) return { conversation, reply: 'Por favor responde *sí* para continuar o *no* para finalizar.' };
      return {
        conversation: { step: STEPS.AVAILABILITY, data },
        reply: `¿Qué día, fecha y hora te quedan mejor? La tutoría dura una hora. No agendamos los domingos ni en horario laboral (${WORK_SCHEDULE}). Solo podemos agendar horarios futuros. Por ejemplo: ${exampleDate(settings)}.`
      };
    case STEPS.AVAILABILITY: {
      const schedule = parseAvailability(text, settings);
      if (schedule.error) {
        return {
          conversation,
          reply: availabilityErrorReply(schedule.error, settings)
        };
      }
      return {
        conversation: { step: STEPS.CONFIRMATION, data: { ...data, ...schedule } },
        reply: `Resumen de solicitud\n• Estudiante: *${data.name}*\n• Tema: *${data.need}*\n• Material: *${data.material ?? 'Sin adjuntos'}*\n• Fecha: *${schedule.availability}*\n\n¿Confirmas la solicitud?`,
        options: choices('confirmation'),
        slot: schedule.scheduledAt
      };
    }
    case STEPS.CONFIRMATION:
      if (isNo(text)) return { conversation: { step: STEPS.AVAILABILITY, data }, reply: 'De acuerdo. Indícame otro día y hora que te sirvan.' };
      if (!isYes(text)) return { conversation, reply: STEP_PROMPTS[STEPS.CONFIRMATION] };
      return {
        conversation: { step: STEPS.COMPLETED, data: { ...data, confirmedAt: new Date().toISOString() } },
        reply: `¡Solicitud confirmada! Tu solicitud fue enviada al tutor para revisar la disponibilidad final.\n\n${RESPONSE_WINDOW}\n\nEscribe *inicio* si necesitas otra tutoría.`,
        confirmed: true,
        slot: data.scheduledAt
      };
    case STEPS.COMPLETED:
      return { conversation, reply: STEP_PROMPTS[STEPS.COMPLETED] };
    default:
      return { conversation: reset(), reply: welcomeMessage(settings) };
  }
}
