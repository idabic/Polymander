// Encrypts single values with AES-256-GCM. Every value has its own random nonce.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const NONCE = 12;
const TAG = 16;

export class Cipher {
  #key: Buffer;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The key for the chats has the wrong length.');
    this.#key = key;
  }
  static newKey(): Buffer { return randomBytes(32); }

  /**
   * Returns base64 of the nonce (12 bytes), the encrypted text and the tag (16 bytes), in that order.
   * `place` says where the value belongs. A value that was moved to another place does not open.
   */
  seal(text: string, place: string): string {
    const nonce = randomBytes(NONCE);
    const c = createCipheriv('aes-256-gcm', this.#key, nonce, { authTagLength: TAG }).setAAD(Buffer.from(place));
    return Buffer.concat([nonce, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
  }

  open(sealed: string, place: string): string {
    const all = Buffer.from(sealed, 'base64');
    if (all.length < NONCE + TAG) throw new Error('A saved value is damaged.');
    const d = createDecipheriv('aes-256-gcm', this.#key, all.subarray(0, NONCE), { authTagLength: TAG }).setAAD(Buffer.from(place));
    d.setAuthTag(all.subarray(-TAG));
    return Buffer.concat([d.update(all.subarray(NONCE, -TAG)), d.final()]).toString('utf8');
  }
}
