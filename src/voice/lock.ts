import {bytesToHex, randomBytes, sha256Digest, utf8Encode} from '../roborock/crypto';

/** Pure PIN hashing helpers for the optional child lock (no RN imports). */

export function newPinSalt(): string {
  return bytesToHex(randomBytes(16));
}

export function hashPin(saltHex: string, pin: string): string {
  return bytesToHex(sha256Digest(utf8Encode(`${saltHex}:${pin}`)));
}

export function verifyPin(pin: string, saltHex: string, expectedHashHex: string): boolean {
  const actual = hashPin(saltHex, pin);
  if (actual.length !== expectedHashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
  return diff === 0;
}
