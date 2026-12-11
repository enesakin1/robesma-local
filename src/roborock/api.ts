import {
  bytesToHex,
  hmacSha256Digest,
  md5Digest,
  randomBytes,
  toBase64,
  utf8Encode,
} from './crypto';

export interface RRiotRef {
  a?: string;
  m?: string;
}

export interface RRiot {
  u: string;
  s: string;
  h: string;
  k: string;
  r: RRiotRef;
}

export interface UserData {
  token: string;
  rriot: RRiot;
  uid?: number;
  region?: string;
  countrycode?: number;
  country?: string;
  nickname?: string;
  [key: string]: unknown;
}

export interface VacuumDevice {
  duid: string;
  name: string;
  localKey: string;
  pv: string | null;
  online: boolean | null;
  productModel: string;
  productName: string;
}

const BASE_URLS = [
  'https://usiot.roborock.com',
  'https://euiot.roborock.com',
  'https://cniot.roborock.com',
  'https://ruiot.roborock.com',
];

interface IotLoginInfo {
  baseUrl: string;
  country: string | null;
  countryCode: string | number | null;
}

function randomUrlSafeToken(byteLength: number): string {
  return toBase64(randomBytes(byteLength)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function hawkAuthorization(
  rriot: RRiot,
  urlPath: string,
  opts?: {timestamp?: number; nonce?: string},
): string {
  const timestamp = opts?.timestamp ?? Math.floor(Date.now() / 1000);
  const nonce = opts?.nonce ?? randomUrlSafeToken(6);
  const prestr = [
    rriot.u,
    rriot.s,
    nonce,
    String(timestamp),
    bytesToHex(md5Digest(utf8Encode(urlPath))),
    '',
    '',
  ].join(':');
  const mac = toBase64(hmacSha256Digest(utf8Encode(rriot.h), utf8Encode(prestr)));
  return `Hawk id="${rriot.u}",s="${rriot.s}",ts="${timestamp}",nonce="${nonce}",mac="${mac}"`;
}

/** Basic email shape check (mirrors the backend's validator). */
export function isValidEmailBasic(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export class RoborockApi {
  private iotInfo: IotLoginInfo | null = null;
  private baseUrls: string[] = [...BASE_URLS];
  private readonly deviceIdentifier = randomUrlSafeToken(16);

  constructor(public readonly username: string) {}

  private headerClientId(): string {
    const joined = new Uint8Array([
      ...utf8Encode(this.username),
      ...utf8Encode(this.deviceIdentifier),
    ]);
    return toBase64(md5Digest(joined));
  }

  private async requestJson(
    baseUrl: string,
    method: string,
    path: string,
    opts?: {
      params?: Record<string, string>;
      headers?: Record<string, string>;
      form?: Record<string, string | number>;
    },
  ): Promise<Record<string, unknown>> {
    const url = new URL(path, baseUrl);
    if (opts?.params) {
      for (const [key, value] of Object.entries(opts.params)) url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {...(opts?.headers ?? {})};
    let body: string | undefined;
    if (opts?.form) {
      body = Object.entries(opts.form)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('&');
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/x-www-form-urlencoded';
    }
    const response = await fetch(url.toString(), {
      method,
      headers,
      body,
    });
    return (await response.json()) as Record<string, unknown>;
  }

  private async iotLoginInfo(): Promise<IotLoginInfo> {
    if (this.iotInfo) return this.iotInfo;
    for (const iotUrl of this.baseUrls) {
      const response = await this.requestJson(iotUrl, 'POST', '/api/v1/getUrlByEmail', {
        params: {email: this.username, needtwostepauth: 'false'},
      }).catch(() => null);
      if (!response) continue;
      if (response.code !== 200) {
        if (response.code === 2003) throw new Error('That email address is not valid.');
        if (response.code === 1001) throw new Error('Missing parameters. Did you enter your email?');
        throw new Error(`getUrlByEmail failed (${response.code}): ${String(response.msg ?? '')}`);
      }
      const data = response.data as {url?: string; country?: string; countrycode?: string | number};
      // Every region answers 200, but only the account's own region returns
      // country data. Accepting a country-less 200 picks the wrong region
      // and the code request then fails with 2008 (account not found).
      if (data?.url && (data.country != null || data.countrycode != null)) {
        this.iotInfo = {
          baseUrl: data.url,
          country: data.country ?? null,
          countryCode: data.countrycode ?? null,
        };
        return this.iotInfo;
      }
    }
    throw new Error('No account was found for any Roborock region. Check your email.');
  }

  async baseUrl(): Promise<string> {
    return (await this.iotLoginInfo()).baseUrl;
  }

  async requestCode(): Promise<void> {
    const info = await this.iotLoginInfo();
    if (info.country === null || info.countryCode === null) {
      return this.requestCodeV1();
    }
    for (let attempt = 0; attempt < this.baseUrls.length; attempt++) {
      const baseUrl = (await this.iotLoginInfo()).baseUrl;
      const response = await this.requestJson(baseUrl, 'POST', '/api/v4/email/code/send', {
        headers: {
          header_clientid: this.headerClientId(),
          header_clientlang: 'en',
        },
        form: {email: this.username, type: 'login', platform: ''},
      });
      if (response.code === 200) return;
      if (response.code === 2008 && this.baseUrls.length > 1) {
        // The account may live on another region than the resolved base:
        // drop this base and try the next candidate region.
        this.baseUrls = this.baseUrls.filter(url => url !== baseUrl);
        this.iotInfo = null;
        continue;
      }
      if (response.code === 2008) throw new Error('No Roborock account found for that email.');
      if (response.code === 9002) {
        throw new Error('Too many code requests. Please wait a few minutes.');
      }
      if (response.code === 3030 && this.baseUrls.length > 1) {
        // Wrong region base URL: drop it and resolve the next candidate.
        this.baseUrls = this.baseUrls.filter(url => url !== baseUrl);
        this.iotInfo = null;
        continue;
      }
      throw new Error(`Could not send the code (${response.code}): ${String(response.msg ?? '')}`);
    }
    throw new Error('Could not send the code on any Roborock region.');
  }

  private async requestCodeV1(): Promise<void> {
    const response = await this.requestJson(await this.baseUrl(), 'POST', '/api/v1/sendEmailCode', {
      params: {username: this.username, type: 'auth'},
      headers: {header_clientid: this.headerClientId()},
    });
    if (response.code !== 200) {
      if (response.code === 2008) throw new Error('No Roborock account found for that email.');
      if (response.code === 9002) throw new Error('Too many code requests. Please wait a few minutes.');
      throw new Error(`Could not send the code (${response.code}): ${String(response.msg ?? '')}`);
    }
  }

  private async signKeyV3(s: string): Promise<string> {
    const response = await this.requestJson(await this.baseUrl(), 'POST', '/api/v3/key/sign', {
      params: {s},
      headers: {header_clientid: this.headerClientId()},
    });
    const data = response.data as {k?: string} | undefined;
    if (response.code !== 200 || !data?.k) {
      throw new Error(`Could not sign the login request (${response.code}).`);
    }
    return data.k;
  }

  private async agreementVersion(country: string): Promise<{majorVersion: number; minorVersion: number}> {
    try {
      const response = await this.requestJson(await this.baseUrl(), 'GET', '/api/v3/app/agreement/latest', {
        params: {country},
        headers: {header_clientlang: 'en'},
      });
      const data = response.data as {majorVersion?: number; minorVersion?: number} | undefined;
      if (response.code === 200 && typeof data?.majorVersion === 'number' && typeof data?.minorVersion === 'number') {
        return {majorVersion: data.majorVersion, minorVersion: data.minorVersion};
      }
    } catch {
      // Fall through to the last known defaults below.
    }
    return {majorVersion: 14, minorVersion: 0};
  }

  async codeLogin(code: string): Promise<UserData> {
    const info = await this.iotLoginInfo();
    if (info.country === null || info.countryCode === null) {
      return this.codeLoginV1(code);
    }
    const mercyKs = randomUrlSafeToken(12).slice(0, 16);
    const mercyK = await this.signKeyV3(mercyKs);
    const agreement = await this.agreementVersion(info.country);
    const response = await this.requestJson(info.baseUrl, 'POST', '/api/v4/auth/email/login/code', {
      headers: {
        header_clientid: this.headerClientId(),
        'x-mercy-ks': mercyKs,
        'x-mercy-k': mercyK,
        header_clientlang: 'en',
        header_appversion: '4.54.02',
        header_phonesystem: 'iOS',
        header_phonemodel: 'iPhone16,1',
      },
      form: {
        country: info.country,
        countryCode: info.countryCode,
        email: this.username,
        code,
        majorVersion: agreement.majorVersion,
        minorVersion: agreement.minorVersion,
      },
    });
    if (response.code !== 200) {
      if (response.code === 2018) throw new Error('That verification code is invalid.');
      if (response.code === 3009) {
        throw new Error('Accept the Roborock user agreement in the Roborock app first.');
      }
      if (response.code === 3006) {
        throw new Error(
          'The Roborock agreement needs to be accepted again. Open the Roborock app, sign in and accept the updated agreement, then try again.',
        );
      }
      if (response.code === 3039) {
        throw new Error('No account found for that email in this region. Check the email address.');
      }
      throw new Error(`Login failed (${response.code}): ${String(response.msg ?? '')}`);
    }
    return response.data as UserData;
  }

  private async codeLoginV1(code: string): Promise<UserData> {
    const response = await this.requestJson(await this.baseUrl(), 'POST', '/api/v1/loginWithCode', {
      params: {
        username: this.username,
        verifycode: code,
        verifycodetype: 'AUTH_EMAIL_CODE',
      },
      headers: {header_clientid: this.headerClientId()},
    });
    if (response.code !== 200) {
      if (response.code === 2018) throw new Error('That verification code is invalid.');
      if (response.code === 3009) {
        throw new Error('Accept the Roborock user agreement in the Roborock app first.');
      }
      if (response.code === 3006) {
        throw new Error(
          'The Roborock agreement needs to be accepted again. Open the Roborock app, sign in and accept the updated agreement, then try again.',
        );
      }
      throw new Error(`Login failed (${response.code}): ${String(response.msg ?? '')}`);
    }
    return response.data as UserData;
  }

  private async homeId(userData: UserData): Promise<number> {
    const response = await this.requestJson(await this.baseUrl(), 'GET', '/api/v1/getHomeDetail', {
      headers: {
        Authorization: userData.token,
        header_clientid: this.headerClientId(),
      },
    });
    if (response.code !== 200) {
      throw new Error(`Could not load your home (${response.code}): ${String(response.msg ?? '')}`);
    }
    return (response.data as {rrHomeId: number}).rrHomeId;
  }

  async getHomeData(userData: UserData): Promise<{devices: VacuumDevice[]}> {
    const homeId = await this.homeId(userData);
    const apiBase = userData.rriot.r.a;
    if (!apiBase) throw new Error('Missing API URL in the login data.');
    const path = `/user/homes/${homeId}`;
    const response = await this.requestJson(apiBase, 'GET', path, {
      headers: {Authorization: hawkAuthorization(userData.rriot, path)},
    });
    if (!response.success) {
      throw new Error(`Could not load home data: ${String(response.msg ?? response.code ?? '')}`);
    }
    const result = (response.result ?? {}) as Record<string, unknown>;
    const products = new Map<string, {model: string; name: string; category: string}>();
    for (const raw of (result.products as Array<Record<string, unknown>>) ?? []) {
      products.set(String(raw.id), {
        model: String(raw.model ?? ''),
        name: String(raw.name ?? ''),
        category: String(raw.category ?? ''),
      });
    }
    const devices: VacuumDevice[] = [];
    for (const raw of (result.devices as Array<Record<string, unknown>>) ?? []) {
      const product = products.get(String(raw.productId ?? raw.product_id ?? ''));
      devices.push({
        duid: String(raw.duid ?? ''),
        name: String(raw.name ?? 'Roborock'),
        localKey: String(raw.localKey ?? raw.local_key ?? ''),
        pv: (raw.pv as string | null) ?? null,
        online: (raw.online as boolean | null) ?? null,
        productModel: product?.model ?? '',
        productName: product?.name ?? product?.model ?? '',
      });
    }
    return {devices};
  }

  /** Room iot-id -> display name from the cloud (best effort, may be empty). */
  async getRoomNames(userData: UserData): Promise<Map<string, string>> {
    try {
      const homeId = await this.homeId(userData);
      const apiBase = userData.rriot.r.a;
      if (!apiBase) return new Map();
      const path = `/user/homes/${homeId}/rooms`;
      const response = await this.requestJson(apiBase, 'GET', path, {
        headers: {Authorization: hawkAuthorization(userData.rriot, path)},
      });
      if (!response.success || !Array.isArray(response.result)) return new Map();
      const names = new Map<string, string>();
      for (const room of response.result as Array<Record<string, unknown>>) {
        const id = room.id ?? room.roomId;
        if (id !== undefined && room.name) names.set(String(id), String(room.name));
      }
      return names;
    } catch {
      return new Map();
    }
  }
}
