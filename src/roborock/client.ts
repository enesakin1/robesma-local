import {md5Digest, randomUint32, utf8Encode, bytesToHex} from './crypto';
import {MqttLiteClient} from './mqtt';
import {
  buildRequestPayload,
  createSecurityData,
  decodeFrames,
  decodeRpcResponse,
  encodeFrame,
  PROTOCOL_RPC_REQUEST,
  PROTOCOL_RPC_RESPONSE,
  type RoborockMessage,
  type SecurityData,
} from './protocol';
import type {UserData, VacuumDevice} from './api';

export interface RobotStatus {
  stateCode: number | null;
  battery: number | null;
  errorCode: number | null;
  mapPresent: boolean;
  inCleaning: number | null;
  currentMap: number | null;
}

export interface Room {
  segmentId: number;
  name: string;
}

export interface MapInfo {
  mapFlag: number;
  name: string | null;
  addTime: number | null;
}

export interface MapDetail {
  mapFlag: number;
  roomCount: number;
  current: boolean;
}

export interface RoomsPage {
  rooms: Room[];
  maps: MapDetail[];
  mapFlag: number | null;
}

const CLEANING_STATES = new Set([1, 5, 11, 17, 18, 6301, 6302, 6303, 6304, 6305, 6306, 6307, 6308, 6309]);
const NO_MAP = 63;
const COMMAND_TIMEOUT_MS = 10_000;

const STATE_TEXTS: Record<number, string> = {
  0: 'Status unknown',
  1: 'Getting ready to clean',
  2: 'Left the charger',
  3: 'Idle',
  5: 'Cleaning',
  6: 'Returning to the dock',
  8: 'Charging',
  10: 'Cleaning paused',
  11: 'Spot cleaning',
  12: 'Error',
  15: 'Docking',
  17: 'Zone cleaning',
  18: 'Room cleaning',
  29: 'Building a map',
  100: 'Charge complete',
  101: 'Offline',
  6301: 'Cleaning',
  6303: 'Mopping',
};

const STATE_TEXTS_TR: Record<number, string> = {
  0: 'Durum bilinmiyor',
  1: 'Temizliğe hazırlanıyor',
  2: 'Şarjdan çıktı',
  3: 'Boşta',
  5: 'Temizlik yapıyor',
  6: 'İstasyona dönüyor',
  8: 'Şarj oluyor',
  10: 'Temizlik duraklatıldı',
  11: 'Nokta temizliği yapıyor',
  12: 'Hata var',
  15: 'İstasyona yerleşiyor',
  17: 'Bölge temizliği yapıyor',
  18: 'Oda temizliği yapıyor',
  29: 'Harita oluşturuyor',
  100: 'Şarj tamamlandı',
  101: 'Çevrimdışı',
  6301: 'Temizlik yapıyor',
  6303: 'Paspaslama yapıyor',
};

export function stateText(code: number | null, language: 'en' | 'tr' = 'en'): string {
  if (code === null) return language === 'tr' ? 'Durum bilinmiyor' : 'Status unknown';
  if (language === 'tr') return STATE_TEXTS_TR[code] ?? 'Bilinmeyen durum';
  return STATE_TEXTS[code] ?? 'Unknown status';
}

/** Mirrors the library's segment-map extraction (flat pair or list of pairs). */
export function extractSegmentMap(input: unknown): Map<number, string> {
  const map = new Map<number, string>();
  let response: unknown = input;
  if (typeof response === 'string') {
    try {
      response = JSON.parse(response);
    } catch {
      return map;
    }
  }
  if (response && !Array.isArray(response) && typeof response === 'object') {
    for (const [key, value] of Object.entries(response as Record<string, unknown>)) {
      const segmentId = Number(key);
      if (Number.isFinite(segmentId) && !Number.isNaN(segmentId)) {
        map.set(segmentId, String(value));
      }
    }
    return map;
  }
  if (!Array.isArray(response)) return map;
  if (response.length === 2 && !Array.isArray(response[0])) {
    map.set(Number(response[0]), String(response[1]));
    return map;
  }
  for (const part of response) {
    if (!Array.isArray(part) || part.length < 2) continue;
    map.set(Number(part[0]), String(part[1]));
  }
  return map;
}

function parseMqttUrl(url: string): {host: string; port: number; tls: boolean} {
  const match = /^([a-z]+):\/\/([^:/]+)(?::(\d+))?/.exec(url);
  if (!match) throw new Error(`Cannot parse MQTT URL: ${url}`);
  const scheme = match[1];
  return {
    host: match[2],
    port: match[3] ? Number(match[3]) : scheme.startsWith('ssl') || scheme === 'mqtts' ? 8883 : 1883,
    tls: scheme === 'ssl' || scheme === 'mqtts',
  };
}

interface PendingRequest {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Direct-to-Roborock-cloud client (no backend server): logs in with the
 * emailed code, discovers the V1 vacuum, and talks to it over MQTTS using
 * the same framing/encryption as python-roborock's V1 channel.
 */
export class RoborockClient {
  private mqtt: MqttLiteClient | null = null;
  private security: SecurityData;
  private seq = randomUint32() % 1_000_000;
  private requestSeq = 10_000 + Math.floor(Math.random() * 1000);
  private pending = new Map<number, PendingRequest>();
  private buffer: Uint8Array = new Uint8Array(0);
  private connectPromise: Promise<void> | null = null;

  constructor(
    private readonly userData: UserData,
    private readonly device: VacuumDevice,
    private readonly roomNames: Map<string, string> = new Map(),
  ) {
    this.security = createSecurityData(userData.rriot.k);
  }

  private get publishTopic(): string {
    const {u} = this.userData.rriot;
    return `rr/m/i/${u}/${this.mqttUsername}/${this.device.duid}`;
  }

  private get subscribeTopic(): string {
    const {u} = this.userData.rriot;
    return `rr/m/o/${u}/${this.mqttUsername}/${this.device.duid}`;
  }

  private get mqttUsername(): string {
    const digest = md5Digest(
      utf8Encode(`${this.userData.rriot.u}:${this.userData.rriot.k}`),
    );
    return hexOf(digest).slice(2, 10);
  }

  private get mqttPassword(): string {
    const digest = md5Digest(
      utf8Encode(`${this.userData.rriot.s}:${this.userData.rriot.k}`),
    );
    return hexOf(digest).slice(16);
  }

  private async ensureConnected(): Promise<void> {
    if (this.mqtt && !this.mqtt.isConnected()) {
      try {
        this.mqtt.close();
      } catch {
        // ignore
      }
      this.mqtt = null;
      this.connectPromise = null;
    }
    if (this.mqtt) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = (async () => {
      const url = this.userData.rriot.r.m;
      if (!url) throw new Error('Missing MQTT URL in the login data.');
      const {host, port, tls} = parseMqttUrl(url);
      this.mqtt = new MqttLiteClient({
        host,
        port,
        tls,
        username: this.mqttUsername,
        password: this.mqttPassword,
        onMessage: (_topic, payload) => this.onMqttPayload(payload),
        onClose: () => {
          // Dead socket: forget it so the next command reconnects cleanly
          // instead of failing with "Socket is closed" forever.
          this.mqtt = null;
          this.connectPromise = null;
          for (const pending of this.pending.values()) {
            pending.reject(new Error('Socket is closed'));
          }
          this.pending.clear();
        },
      });
      await this.mqtt.connect();
      await this.mqtt.subscribe(this.subscribeTopic);
    })();
    try {
      await this.connectPromise;
    } catch (error) {
      this.mqtt = null;
      this.connectPromise = null;
      throw error;
    }
  }

  private onMqttPayload(payload: Uint8Array) {
    const combined = new Uint8Array(this.buffer.length + payload.length);
    combined.set(this.buffer);
    combined.set(payload, this.buffer.length);
    const {messages, rest} = decodeFrames(combined, this.device.localKey);
    this.buffer = rest;
    for (const message of messages) this.handleMessage(message);
  }

  private handleMessage(message: RoborockMessage) {
    if (message.protocol !== PROTOCOL_RPC_RESPONSE) return;
    let decoded;
    try {
      decoded = decodeRpcResponse(message.payload);
    } catch {
      return;
    }
    if (decoded.requestId === null) return;
    const pending = this.pending.get(decoded.requestId);
    if (!pending) return;
    this.pending.delete(decoded.requestId);
    if (decoded.error) {
      const error = new Error(decoded.error) as Error & {code?: number};
      error.code = decoded.errorCode;
      pending.reject(error);
    } else {
      pending.resolve(decoded.data);
    }
  }

  async command(method: string, params?: unknown): Promise<unknown> {
    try {
      return await this.sendOnce(method, params);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const looksLikeSocketFailure =
        /socket|closed|timed out|not connected/i.test(message);
      if (!looksLikeSocketFailure) throw error;
      // One fresh-connection retry: a half-dead socket must not poison
      // every subsequent command.
      this.disconnect();
      return this.sendOnce(method, params);
    }
  }

  private async sendOnce(method: string, params?: unknown): Promise<unknown> {
    await this.ensureConnected();
    const requestId = this.nextRequestId();
    const timestamp = Math.floor(Date.now() / 1000);
    const payload = buildRequestPayload(method, params ?? [], requestId, timestamp, this.security);
    const frame = encodeFrame(
      {
        version: '1.0',
        seq: this.nextSeq(),
        random: randomUint32(),
        timestamp,
        protocol: PROTOCOL_RPC_REQUEST,
        payload,
      },
      this.device.localKey,
    );

    const resultPromise = new Promise<unknown>((resolve, reject) => {
      this.pending.set(requestId, {resolve, reject});
      setTimeout(() => {
        if (this.pending.delete(requestId)) {
          reject(new Error(`Command ${method} timed out`));
        }
      }, COMMAND_TIMEOUT_MS);
    });
    this.mqtt?.publish(this.publishTopic, frame);
    return resultPromise;
  }

  private nextRequestId(): number {
    this.requestSeq += 1;
    if (this.requestSeq > 32767) this.requestSeq = 10000;
    return this.requestSeq;
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq >>> 0;
  }

  async getStatus(): Promise<RobotStatus> {
    const raw = await this.command('get_status');
    // The device wraps the status object in a one-element array.
    const result = (
      Array.isArray(raw)
        ? raw.find(v => v !== null && typeof v === 'object') ?? {}
        : raw
    ) as Record<string, unknown>;
    const mapStatus = numOrNull(result.map_status);
    const currentMap =
      mapStatus !== null && (mapStatus >> 2) !== NO_MAP ? mapStatus >> 2 : null;
    return {
      stateCode: numOrNull(result.state),
      battery: numOrNull(result.battery),
      errorCode: numOrNull(result.error_code),
      mapPresent: Boolean(result.map_present),
      inCleaning: numOrNull(result.in_cleaning),
      currentMap,
    };
  }

  private async fetchRoomsRaw(): Promise<Room[]> {
    const result = await this.command('get_room_mapping');
    const segments = extractSegmentMap(result);
    return Array.from(segments.entries())
      .map(([segmentId, iotId]) => ({
        segmentId,
        name: this.roomNames.get(iotId) ?? `Room ${segmentId}`,
      }))
      .sort((a, b) => a.segmentId - b.segmentId);
  }

  async getRooms(): Promise<Room[]> {
    const direct = await this.fetchRoomsRaw();
    if (direct.length > 0) return direct;
    const page = await this.getRoomsPage(null, null).catch(() => null);
    return page?.rooms ?? direct;
  }

  /**
   * Rooms of the requested/active map plus per-map summaries. When the
   * active map has no rooms (e.g. a fresh second map), every map is read
   * (switching the active map and restoring it afterwards) and the richest
   * map wins, mirroring the backend behaviour.
   */
  async getRoomsPage(
    originalFlag: number | null,
    requestedFlag: number | null,
  ): Promise<RoomsPage> {
    const maps = await this.getMaps().catch(() => [] as MapInfo[]);
    const flags = maps.map(m => m.mapFlag);
    const direct = await this.fetchRoomsRaw();

    if (flags.length <= 1 && requestedFlag === null && direct.length > 0) {
      return {
        rooms: direct,
        mapFlag: originalFlag,
        maps: flags.map(flag => ({
          mapFlag: flag,
          roomCount: direct.length,
          current: flag === originalFlag,
        })),
      };
    }

    const byFlag = new Map<number, Room[]>();
    if (originalFlag !== null) byFlag.set(originalFlag, direct);
    const ordered = flags.filter(f => f !== originalFlag);
    if (originalFlag !== null && flags.includes(originalFlag)) ordered.push(originalFlag);
    for (const flag of ordered) {
      if (flag === originalFlag) continue;
      try {
        await this.setCurrentMap(flag);
        byFlag.set(flag, await this.fetchRoomsRaw().catch(() => []));
      } catch {
        byFlag.set(flag, []);
      }
    }
    if (originalFlag !== null && flags.includes(originalFlag)) {
      try {
        await this.setCurrentMap(originalFlag);
      } catch {
        // Best-effort restore; the next refresh reads the real state again.
      }
    }

    const summaries = flags.map(flag => ({
      mapFlag: flag,
      roomCount: byFlag.get(flag)?.length ?? 0,
      current: flag === originalFlag,
    }));

    let chosen: number | null = null;
    if (requestedFlag !== null && byFlag.has(requestedFlag)) {
      chosen = requestedFlag;
    } else if (originalFlag !== null && (byFlag.get(originalFlag)?.length ?? 0) > 0) {
      chosen = originalFlag;
    } else {
      let bestCount = 0;
      for (const summary of summaries) {
        const count = byFlag.get(summary.mapFlag)?.length ?? 0;
        const addTime = maps.find(m => m.mapFlag === summary.mapFlag)?.addTime ?? 0;
        const bestAddTime =
          chosen !== null
            ? (maps.find(m => m.mapFlag === chosen)?.addTime ?? 0)
            : 0;
        if (count > bestCount || (count === bestCount && count > 0 && addTime > bestAddTime)) {
          bestCount = count;
          chosen = summary.mapFlag;
        }
      }
    }

    return {
      rooms: chosen !== null ? (byFlag.get(chosen) ?? []) : direct,
      mapFlag: chosen ?? originalFlag,
      maps: summaries,
    };
  }

  async getMaps(): Promise<MapInfo[]> {
    const result = await this.command('get_multi_maps_list');
    const list = Array.isArray(result)
      ? result
      : ((result as {maps?: unknown[]})?.maps ?? []);
    if (!Array.isArray(list)) return [];
    return list
      .map(item => {
        const record = item as Record<string, unknown>;
        return {
          mapFlag: Number(record.map_flag ?? record.mapFlag ?? 0),
          name: (record.name as string | null) ?? null,
          addTime: numOrNull(record.add_time ?? record.addTime),
        };
      })
      .sort((a, b) => a.mapFlag - b.mapFlag);
  }

  async setCurrentMap(mapFlag: number): Promise<void> {
    await this.command('load_multi_map', [mapFlag]);
  }

  /** Deletes a stored map by flag (destructive; the UI confirms twice). */
  async deleteMap(mapFlag: number): Promise<void> {
    await this.command('del_map', [mapFlag]);
  }

  async cleanRooms(segmentIds: number[]): Promise<void> {
    await this.command('app_segment_clean', [{segments: segmentIds, repeat: 1}]);
  }

  async cleanAll(): Promise<void> {
    await this.command('app_start');
  }

  async dock(): Promise<void> {
    await this.command('app_charge');
  }

  async pause(): Promise<void> {
    await this.command('app_pause');
  }

  async stop(): Promise<void> {
    await this.command('app_stop');
  }

  async resume(): Promise<void> {
    const status = await this.getStatus();
    if (status.stateCode !== null && CLEANING_STATES.has(status.stateCode)) {
      throw new Error('Cleaning is already running.');
    }
    const interrupted = status.inCleaning !== null && [1, 2, 3].includes(status.inCleaning);
    const chargingWithJob =
      (status.stateCode === 8 || status.stateCode === 100) && interrupted;
    if (status.stateCode !== 10 && !chargingWithJob) {
      throw new Error('Nothing to resume: the robot is not paused and has no unfinished clean.');
    }
    if (!interrupted) {
      throw new Error('There is no unfinished clean to resume.');
    }
    const method =
      status.inCleaning === 3
        ? 'resume_segment_clean'
        : status.inCleaning === 2
          ? 'resume_zoned_clean'
          : 'app_start';
    await this.command(method);
  }

  async remap(): Promise<void> {
    const status = await this.getStatus();
    if (status.currentMap !== null) {
      try {
        await this.command('del_map', [status.currentMap]);
      } catch {
        // Deletion is best-effort; quick mapping still works without it.
      }
    }
    await this.command('app_start_build_map');
  }

  disconnect(): void {
    this.mqtt?.close();
    this.mqtt = null;
    this.connectPromise = null;
    this.buffer = new Uint8Array(0);
    for (const pending of this.pending.values()) {
      pending.reject(new Error('Disconnected'));
    }
    this.pending.clear();
  }
}

function hexOf(bytes: Uint8Array): string {
  return bytesToHex(bytes);
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}
