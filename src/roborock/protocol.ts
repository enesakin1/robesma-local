import {
  aesEcbDecrypt,
  aesEcbEncrypt,
  bytesToHex,
  crc32,
  md5Digest,
  randomBytes,
  toBase64,
  tokenFor,
  utf8Decode,
  utf8Encode,
} from './crypto';

export const PROTOCOL_RPC_REQUEST = 101;
export const PROTOCOL_RPC_RESPONSE = 102;
export const PROTOCOL_MAP_RESPONSE = 301;

const HEADER_LEN = 3 + 4 + 4 + 4 + 2 + 2; // version, seq, random, ts, protocol, payload len
const CRC_LEN = 4;
const VERSION = '1.0';

export interface RoborockMessage {
  version: string;
  seq: number;
  random: number;
  timestamp: number;
  protocol: number;
  payload: Uint8Array; // decrypted payload
}

export interface SecurityData {
  endpoint: string;
  nonce: string; // hex lower
}

export function createSecurityData(rriotKey: string): SecurityData {
  const endpointBytes = md5Digest(utf8Encode(rriotKey)).slice(8, 14);
  // base64 of the raw digest slice (mirrors Python Utils.md5(...)[8:14])
  const endpoint = toBase64(endpointBytes);
  return {endpoint, nonce: bytesToHex(randomBytes(16))};
}

function writeU32BE(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function writeU16BE(target: Uint8Array, offset: number, value: number) {
  target[offset] = (value >>> 8) & 0xff;
  target[offset + 1] = value & 0xff;
}

function readU32BE(source: Uint8Array, offset: number): number {
  return (
    ((source[offset] << 24) | (source[offset + 1] << 16) | (source[offset + 2] << 8) | source[offset + 3]) >>>
    0
  );
}

function readU16BE(source: Uint8Array, offset: number): number {
  return (source[offset] << 8) | source[offset + 1];
}

/** Encodes one V1 frame (MQTT flavour, no length prefix) with CRC32. */
export function encodeFrame(message: RoborockMessage, localKey: string): Uint8Array {
  const token = tokenFor(localKey, message.timestamp);
  const encrypted =
    message.payload.length > 0 ? aesEcbEncrypt(message.payload, token) : new Uint8Array(0);
  const frame = new Uint8Array(HEADER_LEN + encrypted.length + CRC_LEN);
  frame.set(utf8Encode(message.version), 0);
  writeU32BE(frame, 3, message.seq);
  writeU32BE(frame, 7, message.random);
  writeU32BE(frame, 11, message.timestamp);
  writeU16BE(frame, 15, message.protocol);
  writeU16BE(frame, 17, encrypted.length);
  frame.set(encrypted, HEADER_LEN);
  writeU32BE(frame, HEADER_LEN + encrypted.length, crc32(frame.slice(0, HEADER_LEN + encrypted.length)));
  return frame;
}

function indexOfVersion(data: Uint8Array, from: number): number {
  for (let i = from; i + 2 < data.length; i++) {
    if (data[i] === 0x31 && data[i + 1] === 0x2e && data[i + 2] === 0x30) return i;
  }
  return -1;
}

/**
 * Decodes as many complete frames as possible from `buffer`.
 * Returns the messages and the unconsumed remainder.
 */
export function decodeFrames(
  buffer: Uint8Array,
  localKey: string,
): {messages: RoborockMessage[]; rest: Uint8Array} {
  const messages: RoborockMessage[] = [];
  let offset = 0;
  let rest = buffer;

  while (offset < buffer.length) {
    const start = indexOfVersion(buffer, offset);
    if (start === -1) {
      rest = buffer.slice(buffer.length); // keep nothing; no sync marker at all
      return {messages, rest};
    }
    if (buffer.length - start < HEADER_LEN) {
      rest = buffer.slice(start);
      return {messages, rest};
    }
    const seq = readU32BE(buffer, start + 3);
    const random = readU32BE(buffer, start + 7);
    const timestamp = readU32BE(buffer, start + 11);
    const protocol = readU16BE(buffer, start + 15);
    const payloadLen = readU16BE(buffer, start + 17);
    const total = HEADER_LEN + payloadLen + CRC_LEN;
    if (buffer.length - start < total) {
      rest = buffer.slice(start);
      return {messages, rest};
    }
    const frameEnd = start + HEADER_LEN + payloadLen;
    const expectedCrc = readU32BE(buffer, frameEnd);
    const actualCrc = crc32(buffer.slice(start, frameEnd));
    if (expectedCrc !== actualCrc) {
      // Corrupt frame: resync after this candidate header.
      offset = start + 1;
      continue;
    }
    const encrypted = buffer.slice(start + HEADER_LEN, frameEnd);
    let payload: Uint8Array = encrypted;
    if (encrypted.length > 0) {
      try {
        payload = aesEcbDecrypt(encrypted, tokenFor(localKey, timestamp));
      } catch {
        offset = start + 1;
        continue;
      }
    }
    messages.push({version: VERSION, seq, random, timestamp, protocol, payload});
    offset = start + total;
  }
  rest = buffer.slice(offset);
  return {messages, rest};
}

/** Builds the JSON payload of an RPC request (the dps envelope). */
export function buildRequestPayload(
  method: string,
  params: unknown,
  requestId: number,
  timestamp: number,
  security?: SecurityData,
): Uint8Array {
  const inner: Record<string, unknown> = {
    id: requestId,
    method,
    params: params ?? [],
  };
  if (security) {
    inner.security = {endpoint: security.endpoint, nonce: security.nonce};
  }
  return utf8Encode(JSON.stringify({dps: {'101': JSON.stringify(inner)}, t: timestamp}));
}

export interface RpcResponse {
  requestId: number | null;
  data: unknown;
  error?: string;
  errorCode?: number;
}

/** Decodes an RPC_RESPONSE (protocol 102) message payload. */
export function decodeRpcResponse(payload: Uint8Array): RpcResponse {
  const parsed = JSON.parse(utf8Decode(payload)) as {dps?: Record<string, string>};
  const datapoint = parsed?.dps?.['102'];
  if (typeof datapoint !== 'string') {
    throw new Error('Invalid V1 message format: missing 102 data point');
  }
  const response = JSON.parse(datapoint) as {
    id?: number;
    result?: unknown;
    error?: {code?: number; message?: string} | string;
  };
  let error: string | undefined;
  let errorCode: number | undefined;
  if (response.error) {
    if (typeof response.error === 'object') {
      errorCode = response.error.code;
      error =
        errorCode === -10007
          ? 'Invalid status: device action locked'
          : response.error.message ?? JSON.stringify(response.error);
    } else {
      error = String(response.error);
    }
  }
  let data: unknown = response.result;
  if (typeof data === 'string') {
    if (data === 'unknown_method') {
      error = error ?? 'The method called is not recognized by the device.';
      errorCode = errorCode ?? -10004;
    } else if (data !== 'ok') {
      error = error ?? `Unexpected API result: ${data}`;
    }
    data = {};
  }
  if (data === undefined) data = {};
  return {requestId: response.id ?? null, data, error, errorCode};
}
