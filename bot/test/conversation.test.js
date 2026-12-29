import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, firstMessage, slotTaken } from '../src/conversation.js';

// Fecha fija: las pruebas no deben depender del día en que se ejecutan.
const settings = { price: 'COP 45.000', now: '2026-09-18T12:00:00-05:00' };

test('recorre una solicitud hasta la confirmación', () => {
  let result = advance(undefined, 'Buenas, quiero una clase', settings);
  let state = result.conversation;
  assert.equal(result.reply, firstMessage);
  assert.equal(state.step, 'contact');
  result = advance(state, 'Ana', settings); state = result.conversation;
  assert.match(result.reply, /Mucho gusto, Ana/);
  assert.ok(state.data.privacyAcceptedAt);
  result = advance(state, 'Álgebra para el viernes', settings); state = result.conversation;
  result = advance(state, 'no', settings); state = result.conversation;
  result = advance(state, 'sí', settings); state = result.conversation;
  assert.match(result.reply, /45.000/);
  result = advance(state, 'sí', settings); state = result.conversation;
  result = advance(state, 'Jueves 24 de septiembre de 2026, 6:00 p. m.', settings); state = result.conversation;
  assert.equal(result.conversation.data.scheduledAt, '2026-09-24T18:00:00-05:00');
  assert.equal(result.conversation.data.availability, 'Jueves 24 de septiembre de 2026, 6:00 p. m.');
  assert.equal(result.slot, '2026-09-24T18:00:00-05:00');
  result = advance(state, 'sí', settings);
  assert.match(result.reply, /Solicitud confirmada/);
  assert.doesNotMatch(result.reply, /\d\/8|📍|Mapa:/);
  assert.equal(result.conversation.step, 'completed');
  assert.equal(result.confirmed, true);
  assert.equal(result.slot, '2026-09-24T18:00:00-05:00');
});

test('la bienvenida incluye el aviso de tratamiento de datos', () => {
  assert.match(firstMessage, /Ley 1581 de 2012/);
  const withPolicy = advance(undefined, 'hola', { ...settings, privacyPolicyUrl: 'https://example.com/datos' });
  assert.match(withPolicy.reply, /https:\/\/example\.com\/datos/);
});

test('pide una fecha completa y consistente con el día de la semana', () => {
  const current = { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } };
  const result = advance(current, 'lunes 22 de septiembre de 2026, 12:00 p. m.', settings);

  assert.equal(result.conversation, current);
  assert.match(result.reply, /día de la semana no coincide/);
});

test('inicio reinicia el flujo', () => {
  const result = advance({ step: 'completed', data: { name: 'Ana' } }, 'inicio', settings);
  assert.equal(result.reply, firstMessage);
  assert.match(result.reply, /responde mensajes entre 12:00 m\. y 1:00 p\. m\., o después de las 5:00 p\. m\./);
  assert.equal(result.conversation.step, 'contact');
});

test('registra adjuntos y no permite horarios fuera de la jornada', () => {
  const material = advance(
    { step: 'material', data: { name: 'Ana', need: 'Álgebra' } },
    '', settings,
    { type: 'documento', name: 'taller.pdf', mimeType: 'application/pdf', messageId: 'M1' }
  );
  assert.equal(material.conversation.data.material, '1 adjunto(s)');
  assert.equal(material.conversation.data.materials[0].name, 'taller.pdf');

  const availability = advance(
    { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } },
    'viernes 25 de septiembre de 2026, 6:00 a. m.',
    { ...settings, startHour: 7, endHour: 21 }
  );
  assert.equal(availability.conversation.step, 'availability');
  assert.match(availability.reply, /Solo podemos agendar entre 7:00 y 21:00/);
});

test('bloquea el horario laboral y los domingos, pero permite sábados', () => {
  const current = { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } };
  const sunday = advance(current, 'domingo 20 de septiembre de 2026, 10:00 a. m.', settings);
  const workHour = advance(current, 'lunes 21 de septiembre de 2026, 2:00 p. m.', settings);
  const saturday = advance(current, 'sábado 19 de septiembre de 2026, 10:00 a. m.', settings);

  assert.match(sunday.reply, /No agendamos tutorías los domingos/);
  assert.match(workHour.reply, /No podemos agendar en horario laboral/);
  assert.equal(saturday.conversation.step, 'confirmation');
});

test('la sesión de una hora completa debe quedar fuera del horario laboral y dentro de la jornada', () => {
  const current = { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } };
  const rejected = ['lunes 21 de septiembre de 2026, 7:30 a. m.', 'lunes 21 de septiembre de 2026, 12:30 p. m.', 'lunes 21 de septiembre de 2026, 8:30 p. m.'];
  for (const text of rejected) assert.equal(advance(current, text, settings).conversation.step, 'availability', text);

  const accepted = ['lunes 21 de septiembre de 2026, 7:00 a. m.', 'lunes 21 de septiembre de 2026, 12:00 p. m.', 'lunes 21 de septiembre de 2026, 8:00 p. m.'];
  for (const text of accepted) assert.equal(advance(current, text, settings).conversation.step, 'confirmation', text);
});

test('sin año, una fecha de enero escrita en diciembre se agenda para el año siguiente', () => {
  const current = { step: 'availability', data: { name: 'Ana', need: 'Álgebra' } };
  const result = advance(current, 'lunes 4 de enero, 6:00 p. m.', { ...settings, now: '2026-12-20T10:00:00-05:00' });
  assert.equal(result.conversation.step, 'confirmation');
  assert.equal(result.conversation.data.scheduledAt, '2027-01-04T18:00:00-05:00');
});

test('un adjunto fuera del paso de material no se toma como respuesta', () => {
  const current = { step: 'contact', data: {} };
  const result = advance(current, '', settings, { type: 'imagen', name: null });
  assert.equal(result.conversation, current);
  assert.match(result.reply, /necesito una respuesta escrita/);
  assert.match(result.reply, /¿Cómo te llamas\?/);
});

test('limita la longitud del nombre, del tema y del mensaje', () => {
  const name = advance({ step: 'contact', data: {} }, 'A'.repeat(81), settings);
  assert.equal(name.conversation.step, 'contact');
  const need = advance({ step: 'need', data: { name: 'Ana' } }, 'x'.repeat(501), settings);
  assert.equal(need.conversation.step, 'need');
  const long = advance({ step: 'need', data: { name: 'Ana' } }, 'x'.repeat(1001), settings);
  assert.match(long.reply, /muy largo/);
});

test('si el horario ya está reservado, vuelve a pedirlo sin conservar el anterior', () => {
  const result = slotTaken({ step: 'confirmation', data: { name: 'Ana', availability: 'X', scheduledAt: '2026-09-24T18:00:00-05:00' } });
  assert.equal(result.conversation.step, 'availability');
  assert.equal(result.conversation.data.scheduledAt, undefined);
  assert.equal(result.conversation.data.name, 'Ana');
});
