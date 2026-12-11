import AES from 'aes-js';
import {md5} from 'js-md5';
// hash.js is a small pure-JS hash implementation (sha256/hmac; it has no MD5).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const hash: any = require('hash.js');

const SALT = 'TXdfu$jyZ#TZHsg4';

export function utf8Encode(text: string): Uint8Array {
  const encoded = unescape(encodeURIComponent(text));
  const bytes = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i) & 0xff;
  return bytes;
}

export function utf8Decode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(binary));
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[a >> 2];
    out += BASE64_ALPHABET[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[c & 63] : '=';
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function md5Digest(data: Uint8Array): Uint8Array {
  return hexToBytes(md5(data));
}

export function sha256Digest(data: Uint8Array): Uint8Array {
  return new Uint8Array(hash.sha256().update(data).digest());
}

export function hmacSha256Digest(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(hash.hmac(hash.sha256, key).update(data).digest());
}

/** Roborock's permuted hex timestamp encoding (see python-roborock Utils). */
export function encodeTimestamp(timestamp: number): string {
  const hex = timestamp.toString(16).padStart(8, '0');
  return [5, 6, 3, 7, 1, 2, 0, 4].map(i => hex[i]).join('');
}

/** Per-message AES key: MD5(encode_timestamp(ts) + local_key + SALT). */
export function tokenFor(localKey: string, timestamp: number): Uint8Array {
  const parts = [
    utf8Encode(encodeTimestamp(timestamp)),
    utf8Encode(localKey),
    utf8Encode(SALT),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return md5Digest(joined);
}

function pkcs7Pad(data: Uint8Array): Uint8Array {
  const padLen = 16 - (data.length % 16);
  const out = new Uint8Array(data.length + padLen);
  out.set(data);
  out.fill(padLen, data.length);
  return out;
}

function pkcs7Unpad(data: Uint8Array): Uint8Array {
  if (data.length === 0) return data;
  const padLen = data[data.length - 1];
  if (padLen < 1 || padLen > 16 || padLen > data.length) {
    throw new Error('Invalid PKCS7 padding');
  }
  for (let i = data.length - padLen; i < data.length; i++) {
    if (data[i] !== padLen) throw new Error('Invalid PKCS7 padding');
  }
  return data.slice(0, data.length - padLen);
}

export function aesEcbEncrypt(plaintext: Uint8Array, token: Uint8Array): Uint8Array {
  if (plaintext.length === 0) return plaintext;
  if (token.length !== 16) throw new Error('Wrong token length');
  const cipher = new AES.ModeOfOperation.ecb(token);
  return cipher.encrypt(pkcs7Pad(plaintext));
}

export function aesEcbDecrypt(ciphertext: Uint8Array, token: Uint8Array): Uint8Array {
  if (ciphertext.length === 0) return ciphertext;
  if (token.length !== 16) throw new Error('Wrong token length');
  const decipher = new AES.ModeOfOperation.ecb(token);
  return pkcs7Unpad(new Uint8Array(decipher.decrypt(ciphertext)));
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/** Standard CRC-32 (IEEE), as used by the V1 frame checksum. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

type NativeRandomSource = (count: number) => Promise<string>;

let nativeRandomSource: NativeRandomSource | null = null;
let randomPool = new Uint8Array(0);
let poolRefill: Promise<void> | null = null;

function hasNativeSecureRandom(): boolean {
  const cryptoObject = (globalThis as {crypto?: {getRandomValues?: (a: Uint8Array) => void}}).crypto;
  return typeof cryptoObject?.getRandomValues === 'function';
}

/** Registers the platform CSPRNG (hex string fetcher) used on runtimes without crypto.getRandomValues (Hermes has none). */
export function setNativeRandomSource(source: NativeRandomSource): void {
  nativeRandomSource = source;
}

function refillPool(): Promise<void> {
  if (poolRefill || !nativeRandomSource) return poolRefill ?? Promise.resolve();
  poolRefill = (async () => {
    try {
      const hex = await nativeRandomSource!(8192);
      const fresh = hexToBytes(hex);
      const merged = new Uint8Array(randomPool.length + fresh.length);
      merged.set(randomPool);
      merged.set(fresh, randomPool.length);
      randomPool = merged;
    } catch {
      // A later call retries; randomBytes surfaces "not ready" meanwhile.
    } finally {
      poolRefill = null;
    }
  })();
  return poolRefill;
}

/** Warms the native random pool at startup (no-op when getRandomValues exists). */
export function primeSecureRandom(): void {
  if (!hasNativeSecureRandom()) void refillPool();
}

export function randomBytes(length: number): Uint8Array {
  const cryptoObject = (globalThis as {crypto?: {getRandomValues?: (a: Uint8Array) => void}}).crypto;
  if (typeof cryptoObject?.getRandomValues === 'function') {
    const out = new Uint8Array(length);
    cryptoObject.getRandomValues(out);
    return out;
  }
  // Hermes/RN has no getRandomValues: draw from the SecureRandom-backed
  // pool. Never fall back to Math.random — nonces/tokens must be
  // unpredictable. If the pool is not primed yet, ask again and fail
  // loudly so the caller can retry.
  if (randomPool.length >= length) {
    const out = randomPool.slice(0, length);
    randomPool = randomPool.slice(length);
    if (randomPool.length < 2048) void refillPool();
    return out;
  }
  void refillPool();
  throw new Error('Secure random pool not ready yet, please retry');
}

export function randomUint32(): number {
  const bytes = randomBytes(4);
  return ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
}
