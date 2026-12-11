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
  countryCode: number | null;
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

export class RoborockApi {
  private iotInfo: IotLoginInfo | null = null;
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
    opts?: {params?: Record<string, string>; headers?: Record<string, string>},
  ): Promise<Record<string, unknown>> {
    const url = new URL(path, baseUrl);
    if (opts?.params) {
      for (const [key, value] of Object.entries(opts.params)) url.searchParams.set(key, value);
    }
    const response = await fetch(url.toString(), {
      method,
      headers: opts?.headers,
    });
    return (await response.json()) as Record<string, unknown>;
  }

  private async iotLoginInfo(): Promise<IotLoginInfo> {
    if (this.iotInfo) return this.iotInfo;
    for (const iotUrl of BASE_URLS) {
      const response = await this.requestJson(iotUrl, 'POST', '/api/v1/getUrlByEmail', {
        params: {email: this.username, needtwostepauth: 'false'},
      }).catch(() => null);
      if (!response) continue;
      if (response.code !== 200) {
        if (response.code === 2003) throw new Error('That email address is not valid.');
        if (response.code === 1001) throw new Error('Missing parameters. Did you enter your email?');
        throw new Error(`getUrlByEmail failed (${response.code}): ${String(response.msg ?? '')}`);
      }
      const data = response.data as {url?: string; country?: string; countrycode?: number};
      if (data?.url) {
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

  async codeLogin(code: string): Promise<UserData> {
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
        throw new Error('The Roborock agreement needs to be accepted again in the Roborock app.');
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
