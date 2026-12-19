import crypto from 'node:crypto';
import { config } from './config.js';

// AES-256-GCM. Output: base64(iv[12] | tag[16] | ciphertext)
export function encrypt(plaintext, key = config.secretKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

export function decrypt(payload, key = config.secretKey) {
  const buf = Buffer.from(payload, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

export const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
