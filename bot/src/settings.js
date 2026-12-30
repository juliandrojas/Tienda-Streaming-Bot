function hourFrom(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 24) throw new Error(`${name} debe ser una hora entera entre 0 y 24 (valor actual: "${raw}").`);
  return value;
}

function daysFrom(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} debe ser un número entero de días mayor que 0.`);
  return value;
}

function switchFrom(env, name) {
  const value = (env[name] ?? '').trim().toLowerCase();
  if (['', 'no', 'false', '0'].includes(value)) return false;
  if (['si', 'sí', 'true', '1'].includes(value)) return true;
  throw new Error(`${name} debe ser "si" o "no" (valor actual: "${env[name]}").`);
}

/**
 * Números del modo ensayo. Un número mal escrito detiene el bot: es más seguro
 * que contestarle a todo el mundo. Sin la variable, el modo está apagado.
 */
function testNumbersFrom(env) {
  const raw = (env.BOT_TEST_NUMBERS ?? '').trim();
  if (!raw) return undefined;
  const numbers = raw.split(',').map((number) => number.replace(/[\s+()-]/g, ''));
  if (!numbers.every((number) => /^\d{11,15}$/.test(number))) {
    throw new Error('BOT_TEST_NUMBERS debe llevar números con indicativo, separados por comas (ejemplo: 573001112233).');
  }
  return numbers;
}

/**
 * Lee la configuración del bot desde las variables de entorno. Lanza un error
 * claro si una variable tiene un valor inválido, en lugar de aceptar en
 * silencio cualquier horario.
 */
export function loadConfig(env = process.env) {
  const startHour = hourFrom(env, 'TUTOR_START_HOUR', 7);
  const endHour = hourFrom(env, 'TUTOR_END_HOUR', 21);
  if (startHour >= endHour) throw new Error('TUTOR_START_HOUR debe ser menor que TUTOR_END_HOUR.');

  return {
    settings: {
      price: env.TUTOR_PRICE ?? 'COP 45.000 por hora',
      tutorNumber: env.TUTOR_NOTIFY_NUMBER,
      shopNumber: env.SHOP_NOTIFY_NUMBER || undefined,
      testNumbers: testNumbersFrom(env),
      privacyPolicyUrl: env.PRIVACY_POLICY_URL || undefined,
      startHour,
      endHour
    },
    evolution: { baseUrl: env.EVOLUTION_API_URL, apiKey: env.EVOLUTION_API_KEY, instance: env.EVOLUTION_INSTANCE },
    calendar: {
      calendarId: env.GOOGLE_CALENDAR_ID,
      accessToken: env.GOOGLE_CALENDAR_ACCESS_TOKEN,
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      refreshToken: env.GOOGLE_REFRESH_TOKEN
    },
    shopMenu: switchFrom(env, 'SHOP_MENU'),
    webhookSecret: env.WEBHOOK_SECRET,
    retention: { requests: daysFrom(env, 'REQUEST_RETENTION_DAYS') }
  };
}
