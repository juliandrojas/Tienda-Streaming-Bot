import test from 'node:test';
import assert from 'node:assert/strict';
import { isAuthorizedCron, requireAdmin, resetLoginAttempts } from '../src/security.js';
import { loadConfig } from '../src/settings.js';
import { contactLabel, incomingContact, isIncoming } from '../src/evolution.js';

function responseRecorder() {
  return {
    code: null, headers: {},
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name] = value; }
  };
}

const basic = (user, password) => ({ headers: { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`, 'x-forwarded-for': '203.0.113.7' } });

test('acepta contraseñas del panel que contienen ":"', () => {
  resetLoginAttempts();
  const response = responseRecorder();
  assert.equal(requireAdmin(basic('admin', 'clave:con:dos-puntos'), response, 'admin', 'clave:con:dos-puntos'), true);
});

test('sin credenciales configuradas el panel no deja pasar', () => {
  const response = responseRecorder();
  assert.equal(requireAdmin(basic('a', 'b'), response, undefined, undefined), false);
  assert.equal(response.code, 503);
});

test('bloquea una IP tras 10 intentos fallidos durante 15 minutos', () => {
  resetLoginAttempts();
  const now = 1_000_000;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = responseRecorder();
    requireAdmin(basic('admin', 'mala'), response, 'admin', 'buena', now);
    assert.equal(response.code, 401);
  }
  const locked = responseRecorder();
  assert.equal(requireAdmin(basic('admin', 'buena'), locked, 'admin', 'buena', now), false);
  assert.equal(locked.code, 429);

  const later = responseRecorder();
  assert.equal(requireAdmin(basic('admin', 'buena'), later, 'admin', 'buena', now + 16 * 60 * 1000), true);
});

test('el cron exige el secreto exacto', () => {
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer abc' } }, 'abc'), true);
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer abd' } }, 'abc'), false);
  assert.equal(isAuthorizedCron({ headers: { authorization: 'Bearer ' } }, undefined), false);
});

test('rechaza horas de jornada inválidas en lugar de aceptar cualquier hora', () => {
  assert.throws(() => loadConfig({ TUTOR_START_HOUR: 'siete' }), /TUTOR_START_HOUR/);
  assert.throws(() => loadConfig({ TUTOR_START_HOUR: '22', TUTOR_END_HOUR: '21' }), /menor que/);
  assert.deepEqual([loadConfig({}).settings.startHour, loadConfig({}).settings.endHour], [7, 21]);
  assert.equal(loadConfig({ REQUEST_RETENTION_DAYS: '365' }).retention.requests, 365);
});

test('modo ensayo: lee los números con espacios o signos y rechaza los dudosos', () => {
  for (const value of [undefined, '', '  ']) assert.equal(loadConfig({ BOT_TEST_NUMBERS: value }).settings.testNumbers, undefined);
  assert.deepEqual(loadConfig({ BOT_TEST_NUMBERS: '+57 300 111-2233, 573004445566' }).settings.testNumbers, ['573001112233', '573004445566']);
  for (const value of ['3001112233', '573001112233,', ',', 'ana', '573001112233;573004445566']) {
    assert.throws(() => loadConfig({ BOT_TEST_NUMBERS: value }), /BOT_TEST_NUMBERS/, value);
  }
});

test('con direccionamiento LID usa el número real si Evolution lo envía', () => {
  const lid = { data: { key: { remoteJid: '123456789@lid', remoteJidAlt: '573001112233@s.whatsapp.net', fromMe: false } } };
  assert.equal(incomingContact(lid), '573001112233@s.whatsapp.net');
  const senderPn = { data: { key: { remoteJid: '123456789@lid', senderPn: '573001112233', fromMe: false } } };
  assert.equal(incomingContact(senderPn), '573001112233@s.whatsapp.net');
  const onlyLid = { data: { key: { remoteJid: '123456789@lid', fromMe: false } } };
  assert.equal(incomingContact(onlyLid), '123456789@lid');
  assert.match(contactLabel('123456789@lid'), /ID privado/);
});

test('ignora estados, difusiones, canales y grupos', () => {
  for (const remoteJid of ['status@broadcast', '123@broadcast', '123@newsletter', '123@g.us']) {
    assert.equal(isIncoming({ data: { key: { remoteJid, fromMe: false } } }), false, remoteJid);
  }
  assert.equal(isIncoming({ data: { key: { remoteJid: '573001112233@s.whatsapp.net', fromMe: false } } }), true);
});
