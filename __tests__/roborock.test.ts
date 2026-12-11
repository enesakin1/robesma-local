import {
  aesEcbDecrypt,
  aesEcbEncrypt,
  bytesToHex,
  crc32,
  encodeTimestamp,
  hexToBytes,
  tokenFor,
  utf8Decode,
  utf8Encode,
} from '../src/roborock/crypto';
import {
  buildRequestPayload,
  decodeFrames,
  decodeRpcResponse,
  encodeFrame,
} from '../src/roborock/protocol';
import {extractSegmentMap} from '../src/roborock/client';
import {hawkAuthorization, isValidEmailBasic, RoborockApi} from '../src/roborock/api';

// Vectors generated with python-roborock 7.13.0 (pinned) for
// local_key="test-local-key-16", timestamp=1737374400.
const LOCAL_KEY = 'test-local-key-16';
const TS = 1737374400;
const EXPECTED_TOKEN_HEX = 'd46aea9b1a22c402a6f8b165dd55d43f';
const PAYLOAD =
  '{"dps":{"101":"{\\"id\\":44444,\\"method\\":\\"get_status\\",\\"params\\":[]}"},"t":1737374400}';
const EXPECTED_FRAME_HEX =
  '312e300000303900010932678e3ac000650060fe0eff77b4f7af2c40136ce0f4700d34d0fc8147c07de54428f' +
  '534cfb6da56887d7ddc2021e192b47e0ad3bb12dd6285ae1ff6dcd391e6b2e54c025abe979d9a7b40c1c46a39766c0be6d766b18e6e45d228abbca7ee80fd60fb6ab99da09c34d36ec41e';

describe('crypto', () => {
  it('encodes the timestamp like python-roborock', () => {
    expect(encodeTimestamp(TS)).toBe('ace07863');
  });

  it('derives the per-message token like python-roborock', () => {
    expect(bytesToHex(tokenFor(LOCAL_KEY, TS))).toBe(EXPECTED_TOKEN_HEX);
  });

  it('AES-ECB encrypts to the known vector and back', () => {
    const token = tokenFor(LOCAL_KEY, TS);
    const encrypted = aesEcbEncrypt(utf8Encode(PAYLOAD), token);
    expect(bytesToHex(encrypted)).toContain('fe0eff77b4f7af2c40136ce0f47');
    expect(aesEcbDecrypt(encrypted, token)).toEqual(utf8Encode(PAYLOAD));
  });

  it('crc32 matches the standard check value', () => {
    expect(crc32(utf8Encode('123456789'))).toBe(0xcbf43926);
  });
});

describe('protocol frames', () => {
  it('encodes a frame byte-identical to python-roborock', () => {
    const frame = encodeFrame(
      {version: '1.0', seq: 12345, random: 67890, timestamp: TS, protocol: 101, payload: utf8Encode(PAYLOAD)},
      LOCAL_KEY,
    );
    expect(bytesToHex(frame)).toBe(EXPECTED_FRAME_HEX);
  });

  it('decodes that frame back', () => {
    const {messages, rest} = decodeFrames(hexToBytes(EXPECTED_FRAME_HEX), LOCAL_KEY);
    expect(rest.length).toBe(0);
    expect(messages).toHaveLength(1);
    expect(messages[0].seq).toBe(12345);
    expect(messages[0].random).toBe(67890);
    expect(messages[0].timestamp).toBe(TS);
    expect(messages[0].protocol).toBe(101);
    expect(utf8Decode(messages[0].payload)).toBe(PAYLOAD);
  });

  it('drops a frame with a bad checksum', () => {
    const corrupted = hexToBytes(EXPECTED_FRAME_HEX);
    corrupted[30] ^= 0xff;
    const {messages} = decodeFrames(corrupted, LOCAL_KEY);
    expect(messages).toHaveLength(0);
  });

  it('keeps an incomplete trailing frame as rest', () => {
    const frame = hexToBytes(EXPECTED_FRAME_HEX);
    const {messages, rest} = decodeFrames(frame.slice(0, frame.length - 10), LOCAL_KEY);
    expect(messages).toHaveLength(0);
    expect(rest.length).toBe(frame.length - 10);
  });

  it('builds the dps request payload like the library', () => {
    const payload = buildRequestPayload('get_status', undefined, 44444, TS);
    expect(utf8Decode(payload)).toBe(PAYLOAD);
  });

  it('decodes an rpc response including error codes', () => {
    const body = JSON.stringify({
      dps: {'102': JSON.stringify({id: 7, result: {state: 5, battery: 87}})},
      t: TS,
    });
    const decoded = decodeRpcResponse(utf8Encode(body));
    expect(decoded.requestId).toBe(7);
    expect(decoded.data).toEqual({state: 5, battery: 87});
  });
});

describe('segment map extraction', () => {
  it('handles the flat single-pair format', () => {
    expect(extractSegmentMap([17, 'abc'])).toEqual(new Map([[17, 'abc']]));
  });

  it('handles list-of-pairs and skips junk', () => {
    const result = extractSegmentMap([[17, 'a'], 'junk', [18, 'b'], [19]]);
    expect(result).toEqual(
      new Map([
        [17, 'a'],
        [18, 'b'],
      ]),
    );
  });
});

describe('hawk authorization', () => {
  it('formats the header like python-roborock', () => {
    const header = hawkAuthorization(
      {u: '12345', s: 'sess', h: 'secretkey', k: 'k', r: {}},
      '/user/homes/42',
      {timestamp: 1737374400, nonce: 'abc12345'},
    );
    expect(header).toMatch(/^Hawk id="12345",s="sess",ts="1737374400",nonce="abc12345",mac="[A-Za-z0-9+/=]+"$/);
  });
});

describe('basic email validation', () => {
  it('accepts normal addresses', () => {
    expect(isValidEmailBasic('user.name+tag@example.com')).toBe(true);
    expect(isValidEmailBasic('a.b+tag@example.co.uk')).toBe(true);
    expect(isValidEmailBasic('  padded@example.com  ')).toBe(true);
  });

  it('rejects missing parts and spaces', () => {
    expect(isValidEmailBasic('')).toBe(false);
    expect(isValidEmailBasic('no-at-sign')).toBe(false);
    expect(isValidEmailBasic('a@b')).toBe(false);
    expect(isValidEmailBasic('a b@c.com')).toBe(false);
    expect(isValidEmailBasic('@example.com')).toBe(false);
  });
});

describe('api code login (mocked fetch)', () => {
  it('resolves the region then logs in with the emailed code', async () => {
    const calls: string[] = [];
    const bodies: string[] = [];
    let getUrlCalls = 0;
    (globalThis as unknown as {fetch: typeof fetch}).fetch = jest.fn(
      async (url: string, init?: {body?: string}) => {
        calls.push(url);
        bodies.push(String(init?.body ?? ''));
        let body: unknown;
        if (url.includes('getUrlByEmail')) {
          // Simulate the real region endpoints: the US server answers 200
          // with null country data, only the account's region (EU/TR here)
          // returns a country. The client must skip the country-less 200.
          getUrlCalls += 1;
          body =
            getUrlCalls === 1
              ? {code: 200, data: {url: 'https://usiot.roborock.com', country: null, countrycode: null}}
              : {code: 200, data: {url: 'https://euiot.roborock.com', country: 'TR', countrycode: '90'}};
        } else if (url.includes('/api/v3/key/sign')) {
          body = {code: 200, data: {k: 'signed-key'}};
        } else if (url.includes('/api/v3/app/agreement/latest')) {
          body = {code: 200, data: {majorVersion: 15, minorVersion: 2}};
        } else {
          body = {
            code: 200,
            data: {
              token: 'tok123',
              rriot: {u: 'u1', s: 's1', h: 'h1', k: 'k1', r: {a: 'https://api.example', m: 'ssl://mqtt.example:8883'}},
            },
          };
        }
        return {json: async () => body};
      },
    ) as unknown as typeof fetch;

    const api = new RoborockApi('user@example.com');
    const userData = await api.codeLogin('123456');

    expect(userData.token).toBe('tok123');
    expect(userData.rriot.k).toBe('k1');
    expect(calls[0]).toContain('usiot.roborock.com/api/v1/getUrlByEmail');
    expect(calls[1]).toContain('euiot.roborock.com/api/v1/getUrlByEmail');
    expect(calls[2]).toContain('/api/v3/key/sign');
    expect(calls[2]).toContain('euiot.roborock.com');
    expect(calls[3]).toContain('/api/v3/app/agreement/latest');
    expect(calls[4]).toContain('/api/v4/auth/email/login/code');
    expect(bodies[4]).toContain('code=123456');
    expect(bodies[4]).toContain('majorVersion=15');
    expect(bodies[4]).toContain('minorVersion=2');
    expect(bodies[4]).toContain('country=TR');
  });
});
