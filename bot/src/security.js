import { timingSafeEqual } from 'node:crypto';

/** Compara secretos en tiempo constante. */
export function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left ?? '');
  const rightBuffer = Buffer.from(right ?? '');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function header(req, name) {
  return req.get?.(name) ?? req.headers?.[name];
}

/**
 * Verifica el encabezado x-webhook-secret que Evolution API envía en cada
 * webhook. Sin secreto configurado, rechaza todo (falla de forma segura).
 */
export function hasValidWebhookSecret(req, secret) {
  if (!secret) return false;
  const supplied = header(req, 'x-webhook-secret');
  return Boolean(supplied) && safeEqual(supplied, secret);
}

/** Verifica el "Authorization: Bearer <CRON_SECRET>" que envía Vercel Cron. */
export function isAuthorizedCron(req, secret) {
  if (!secret) return false;
  return safeEqual(header(req, 'authorization') ?? '', `Bearer ${secret}`);
}

// Bloqueo por fuerza bruta: tras MAX_FAILURES intentos fallidos desde una misma
// IP, el panel responde 429 durante LOCK_MS. Vive en memoria: en Docker protege
// todo el servidor; en Vercel protege cada instancia activa de la función.
const MAX_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map();

function clientIp(req) {
  const forwarded = header(req, 'x-forwarded-for');
  return (forwarded ? String(forwarded).split(',')[0].trim() : null) ?? req.ip ?? req.socket?.remoteAddress ?? 'desconocida';
}

function isLocked(ip, now) {
  const entry = failures.get(ip);
  if (!entry) return false;
  if (now - entry.firstAt > LOCK_MS) {
    failures.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

function recordFailure(ip, now) {
  const entry = failures.get(ip);
  if (!entry || now - entry.firstAt > LOCK_MS) failures.set(ip, { count: 1, firstAt: now });
  else entry.count += 1;
}

/** Solo para pruebas. */
export function resetLoginAttempts() {
  failures.clear();
}

export function requireAdmin(req, res, adminUsername, adminPassword, now = Date.now()) {
  if (!adminUsername || !adminPassword) {
    res.status(503).json({ ok: false, error: 'Panel no configurado.' });
    return false;
  }
  const ip = clientIp(req);
  if (isLocked(ip, now)) {
    res.setHeader?.('Retry-After', String(Math.ceil(LOCK_MS / 1000)));
    res.status(429).json({ ok: false, error: 'Demasiados intentos fallidos. Intenta de nuevo en 15 minutos.' });
    return false;
  }

  const authorization = header(req, 'authorization') ?? '';
  const encoded = authorization.startsWith('Basic ') ? authorization.slice(6) : '';
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  // Solo el primer ":" separa usuario y contraseña: la contraseña puede contener ":".
  const separator = decoded.indexOf(':');
  const username = separator >= 0 ? decoded.slice(0, separator) : '';
  const password = separator >= 0 ? decoded.slice(separator + 1) : '';
  const validUser = safeEqual(username, adminUsername);
  const validPassword = safeEqual(password, adminPassword);
  if (!validUser || !validPassword) {
    if (authorization) recordFailure(ip, now);
    res.setHeader?.('WWW-Authenticate', 'Basic realm="Kazu administración", charset="UTF-8"');
    res.status(401).json({ ok: false, error: 'No autorizado.' });
    return false;
  }
  failures.delete(ip);
  return true;
}
