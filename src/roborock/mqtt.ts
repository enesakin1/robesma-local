import {utf8Encode, utf8Decode, randomBytes, bytesToHex} from './crypto';

type SocketLike = {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  off?: (event: string, listener: (...args: unknown[]) => void) => void;
  write: (data: Uint8Array) => void;
  destroy: () => void;
};

export interface MqttOptions {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  clientId?: string;
  keepAliveSeconds?: number;
  onMessage: (topic: string, payload: Uint8Array) => void;
  onClose?: (error?: Error) => void;
}

function encodeRemainingLength(value: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let digit = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) digit |= 0x80;
    bytes.push(digit);
  } while (remaining > 0);
  return new Uint8Array(bytes);
}

function encodeString(text: string): Uint8Array {
  const encoded = utf8Encode(text);
  const out = new Uint8Array(2 + encoded.length);
  out[0] = (encoded.length >> 8) & 0xff;
  out[1] = encoded.length & 0xff;
  out.set(encoded, 2);
  return out;
}

function packet(type: number, body: Uint8Array): Uint8Array {
  const header = new Uint8Array([type, ...encodeRemainingLength(body.length)]);
  const out = new Uint8Array(header.length + body.length);
  out.set(header);
  out.set(body, header.length);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Minimal MQTT 3.1.1 client (CONNECT/SUBSCRIBE/PUBLISH QoS 0/PING) over TLS TCP. */
export class MqttLiteClient {
  private socket: SocketLike | null = null;
  private buffer: Uint8Array = new Uint8Array(0);
  private packetId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectResolvers: {resolve: () => void; reject: (e: Error) => void}[] = [];
  private subResolvers = new Map<number, () => void>();
  private closed = false;

  constructor(private readonly options: MqttOptions) {}

  isConnected(): boolean {
    return this.socket !== null && !this.closed;
  }

  async connect(): Promise<void> {
    if (this.isConnected()) return;
    this.closed = false;
    this.socket = null;
    // Required lazily: the native module is unavailable under Jest/node.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const TcpSockets = require('react-native-tcp-socket');
    const {host, port} = this.options;
    const socket = (
      this.options.tls
        ? TcpSockets.connectTLS({host, port, rejectUnauthorized: true})
        : TcpSockets.createConnection({host, port})
    ) as SocketLike;
    this.socket = socket;

    socket.on('data', (chunk: unknown) => {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer);
      this.onBytes(bytes);
    });
    socket.on('error', (err: unknown) => {
      this.fail(err instanceof Error ? err : new Error(String(err)));
    });
    socket.on('close', () => {
      this.socket = null;
      if (!this.closed) this.fail(new Error('MQTT connection closed'));
    });

    const keepAlive = this.options.keepAliveSeconds ?? 60;
    const clientId =
      this.options.clientId ?? `robesma-${bytesToHex(randomBytes(8))}`;
    const variableHeader = concat([
      encodeString('MQTT'),
      new Uint8Array([4, 0xc2, (keepAlive >> 8) & 0xff, keepAlive & 0xff]),
    ]);
    const payload = concat([
      encodeString(clientId),
      encodeString(this.options.username),
      encodeString(this.options.password),
    ]);
    // Writing before the TCP/TLS handshake completes throws "Socket is
    // closed" in react-native-tcp-socket — wait for readiness first.
    await this.waitForSocketReady(socket);
    socket.write(packet(0x10, concat([variableHeader, payload])));

    await new Promise<void>((resolve, reject) => {
      this.connectResolvers.push({resolve, reject});
      setTimeout(() => reject(new Error('MQTT connect timed out')), 15_000);
    });

    this.pingTimer = setInterval(() => {
      try {
        this.socket?.write(new Uint8Array([0xc0, 0]));
      } catch {
        this.fail(new Error('MQTT ping failed'));
      }
    }, Math.floor(keepAlive * 1000 * 0.8));
  }

  private waitForSocketReady(socket: SocketLike): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Socket connect timed out'));
      }, 15_000);
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onError = (err: unknown) => {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const cleanup = () => {
        clearTimeout(timer);
        socket.off?.('connect', onReady);
        socket.off?.('secureConnect', onReady);
        socket.off?.('error', onError);
      };
      socket.on('connect', onReady);
      socket.on('secureConnect', onReady);
      socket.on('error', onError);
    });
  }

  async subscribe(topic: string): Promise<void> {
    if (!this.isConnected() || !this.socket) throw new Error('Socket is closed');
    const id = this.nextPacketId();
    const body = concat([
      new Uint8Array([(id >> 8) & 0xff, id & 0xff]),
      encodeString(topic),
      new Uint8Array([0]), // QoS 0
    ]);
    this.socket.write(packet(0x82, body));
    await new Promise<void>(resolve => {
      this.subResolvers.set(id, resolve);
      setTimeout(() => {
        this.subResolvers.delete(id);
        resolve();
      }, 10_000);
    });
  }

  publish(topic: string, payload: Uint8Array): void {
    if (!this.isConnected() || !this.socket) throw new Error('Socket is closed');
    const body = concat([encodeString(topic), payload]);
    try {
      this.socket.write(packet(0x30, body));
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error('Socket is closed'));
      throw error instanceof Error ? error : new Error('Socket is closed');
    }
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    try {
      this.socket?.write(new Uint8Array([0xe0, 0]));
    } catch {
      // ignore
    }
    try {
      this.socket?.destroy();
    } catch {
      // ignore
    }
    this.socket = null;
  }

  private nextPacketId(): number {
    const id = this.packetId;
    this.packetId = this.packetId >= 0xffff ? 1 : this.packetId + 1;
    return id;
  }

  private fail(error: Error) {
    this.socket = null;
    const resolvers = this.connectResolvers;
    this.connectResolvers = [];
    resolvers.forEach(r => r.reject(error));
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.options.onClose?.(error);
  }

  private onBytes(chunk: Uint8Array) {
    this.buffer = concat([this.buffer, chunk]);
    for (;;) {
      const parsed = this.tryParsePacket(this.buffer);
      if (!parsed) return;
      this.buffer = this.buffer.slice(parsed.consumed);
      this.handlePacket(parsed.type, parsed.body);
    }
  }

  private tryParsePacket(
    data: Uint8Array,
  ): {type: number; body: Uint8Array; consumed: number} | null {
    if (data.length < 2) return null;
    let multiplier = 1;
    let remaining = 0;
    let pos = 1;
    for (;;) {
      if (pos >= data.length) return null;
      const digit = data[pos++];
      remaining += (digit & 0x7f) * multiplier;
      multiplier *= 128;
      if ((digit & 0x80) === 0) break;
      if (multiplier > 128 * 128 * 128) return null;
    }
    if (data.length < pos + remaining) return null;
    return {
      type: data[0] >> 4,
      body: data.slice(pos, pos + remaining),
      consumed: pos + remaining,
    };
  }

  private handlePacket(type: number, body: Uint8Array) {
    if (type === 2) {
      // CONNACK
      const returnCode = body.length >= 2 ? body[1] : 0;
      const resolvers = this.connectResolvers;
      this.connectResolvers = [];
      if (returnCode === 0) {
        resolvers.forEach(r => r.resolve());
      } else {
        resolvers.forEach(r => r.reject(new Error(`MQTT connect refused (code ${returnCode})`)));
      }
      return;
    }
    if (type === 9) {
      // SUBACK: packet id is the first two bytes
      if (body.length >= 2) {
        const id = (body[0] << 8) | body[1];
        const resolve = this.subResolvers.get(id);
        if (resolve) {
          this.subResolvers.delete(id);
          resolve();
        }
      }
      return;
    }
    if (type === 3) {
      // PUBLISH
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      if (body.length < 2 + topicLen) return;
      const topic = utf8Decode(body.slice(2, 2 + topicLen));
      let offset = 2 + topicLen;
      const flags = 0; // QoS is encoded in the packet header; we only subscribe QoS 0
      void flags;
      const payload = body.slice(offset);
      this.options.onMessage(topic, payload);
    }
  }
}
