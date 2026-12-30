import { createHash } from 'node:crypto';
import { downloadMedia } from './evolution.js';

const DOWNLOAD_TIMEOUT_MS = 20000;
const MAX_BYTES = 6 * 1024 * 1024; // El mismo límite de la carpeta "comprobantes".
const DELETE_AFTER = ['repetida', 'ya_pendiente', 'muchas', 'monto', 'cerrada'];
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** El tipo sale de los primeros bytes, no de lo que diga quien envía el archivo. */
export function imageType(bytes) {
  const starts = (hex) => bytes.subarray(0, hex.length / 2).toString('hex') === hex;
  if (starts('ffd8ff')) return { type: 'image/jpeg', extension: 'jpg' };
  if (starts('89504e470d0a1a0a')) return { type: 'image/png', extension: 'png' };
  if (starts('47494638')) return { type: 'image/gif', extension: 'gif' };
  if (starts('52494646') && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'image/webp', extension: 'webp' };
  return null;
}

async function readReceipt(evolution, photo) {
  const { base64 } = await downloadMedia({ ...evolution, messageId: photo.messageId, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (base64.length > MAX_BYTES * 1.4) throw new Error('El comprobante es demasiado grande.');
  const bytes = Buffer.from(base64.replace(/^data:[^,]*,/, ''), 'base64');
  const image = imageType(bytes);
  if (!image || bytes.length > MAX_BYTES) throw new Error('El comprobante no es una imagen válida.');
  return { bytes, ...image };
}

/**
 * Lo que "Mi saldo y recargas" le pide a la base, ya atado a quien escribe: ni
 * el diálogo ni el cliente eligen el contacto. Todo se puede repetir con el
 * mismo mensaje sin duplicar nada, porque el webhook reintenta.
 */
export function createAccountService({ store, evolution, contact, messageId, onNewTopUp, onError }) {
  return {
    read: () => store.shopAccount(contact),
    checkCode: (code) => store.checkLinkCode(contact, code, messageId),
    connect: (accepted) => store.connectWhatsApp(contact, accepted, messageId),

    /** Guarda la foto y anota la recarga pendiente. Devuelve cómo quedó. */
    async submit({ client, amount, method, reference, photo }) {
      let receipt;
      try {
        receipt = await readReceipt(evolution, photo);
      } catch (error) {
        await onError(error);
        return 'foto';
      }
      const path = `${client}/whatsapp-${sha256(messageId).slice(0, 32)}.${receipt.extension}`;
      await store.uploadReceipt(path, receipt.bytes, receipt.type);
      const result = await store.requestTopUp({ contact, messageId, amount, method: method.nombre, reference, path, hash: sha256(receipt.bytes) });
      if (DELETE_AFTER.includes(result.estado)) {
        try { await store.deleteReceipt(path); } catch (error) { await onError(error); }
      }
      if (result.nueva) onNewTopUp({ customer: result.cliente, amount, method: method.nombre, reference });
      return result.estado;
    }
  };
}
