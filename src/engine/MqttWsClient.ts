/**
 * Lightweight browser-native MQTT v3.1.1 over WebSocket client (zero dependencies).
 * Enables cross-device real-time multiplayer, room codes, matchmaking, and live presence
 * on static hosting (Vercel, GitHub Pages, Netlify) without a custom backend server.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeUtf8String(str: string): Uint8Array<ArrayBuffer> {
  const utf8 = textEncoder.encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function encodeRemainingLength(len: number): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  let x = len;
  do {
    let d = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) d |= 128;
    bytes.push(d);
  } while (x > 0);
  return new Uint8Array(bytes);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildMqttPacket(fixedHeaderByte: number, ...payloadParts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = concatBytes(...payloadParts);
  const remLen = encodeRemainingLength(body.length);
  const header = new Uint8Array(1 + remLen.length);
  header[0] = fixedHeaderByte;
  header.set(remLen, 1);
  return concatBytes(header, body);
}

export interface MqttMessageHandler {
  (topic: string, payload: string): void;
}

export interface MqttWillOptions {
  topic: string;
  message: string;
}

export class MqttWsClient {
  private brokers: string[];
  private clientId: string;
  private will: MqttWillOptions | null;
  private ws: WebSocket | null = null;
  private connected = false;
  private connectingPromise: Promise<boolean> | null = null;
  private disposed = false;
  private packetIdSeq = 1;
  private rxBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private keepAliveTimer = 0;
  private reconnectTimer = 0;
  private pingWatchdogTimer = 0;
  private visibilityCleanup: (() => void) | null = null;
  private subscriptions = new Set<string>();
  private messageHandlers = new Set<MqttMessageHandler>();
  private statusHandlers = new Set<(connected: boolean) => void>();

  constructor(
    clientId: string,
    brokers: string[] = [
      // Single deterministic global broker avoids split-brain across rooms/matchmaking
      'wss://broker.hivemq.com:8884/mqtt',
    ],
    will: MqttWillOptions | null = null
  ) {
    this.clientId = clientId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 23) || 'ceper_client';
    this.brokers = brokers;
    this.will = will;

    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      const onResume = () => {
        if (this.disposed || this.subscriptions.size === 0) return;
        if (document.visibilityState === 'visible') {
          this.verifyOrReconnect();
        }
      };
      document.addEventListener('visibilitychange', onResume);
      window.addEventListener('online', onResume);
      this.visibilityCleanup = () => {
        document.removeEventListener('visibilitychange', onResume);
        window.removeEventListener('online', onResume);
      };
    }
  }

  public verifyOrReconnect(): void {
    if (this.disposed) return;
    if (!this.isConnected()) {
      void this.connect();
      return;
    }
    // Probe half-open mobile sockets left stale after backgrounding (e.g. WhatsApp switch)
    window.clearTimeout(this.pingWatchdogTimer);
    try {
      this.ws?.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
      this.pingWatchdogTimer = window.setTimeout(() => {
        this.pingWatchdogTimer = 0;
        if (!this.disposed) {
          this.closeWsOnly();
          this.emitStatus(false);
          void this.connect();
        }
      }, 1800);
    } catch {
      this.closeWsOnly();
      void this.connect();
    }
  }

  public isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  public onMessage(handler: MqttMessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  public onStatus(handler: (connected: boolean) => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private emitStatus(state: boolean): void {
    this.statusHandlers.forEach((cb) => cb(state));
  }

  public async connect(): Promise<boolean> {
    if (this.disposed || typeof WebSocket === 'undefined') return false;
    if (this.isConnected()) return true;
    if (this.connectingPromise) return this.connectingPromise;

    this.connectingPromise = (async () => {
      for (const url of this.brokers) {
        if (this.disposed) return false;
        const ok = await this.tryConnectSingleBroker(url);
        if (ok) return true;
      }
      return false;
    })();

    try {
      return await this.connectingPromise;
    } finally {
      this.connectingPromise = null;
    }
  }

  private tryConnectSingleBroker(url: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.closeWsOnly();
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        resolve(ok);
      };

      const timeoutId = window.setTimeout(() => {
        this.closeWsOnly();
        finish(false);
      }, 5000);

      let ws: WebSocket;
      try {
        ws = new WebSocket(url, 'mqtt');
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
      } catch {
        finish(false);
        return;
      }

      ws.addEventListener('open', () => {
        const protoName = encodeUtf8String('MQTT');
        const protoLevel = new Uint8Array([4]); // MQTT 3.1.1
        const hasWill = Boolean(this.will?.topic);
        const connectFlags = new Uint8Array([hasWill ? 0x06 : 0x02]); // Clean session (+ Will Flag)
        const keepAlive = new Uint8Array([0, 15]); // 15s keepAlive for faster LWT offline detection
        const cidBytes = encodeUtf8String(`${this.clientId}_${Math.floor(Math.random() * 999)}`);
        const parts: Uint8Array[] = [protoName, protoLevel, connectFlags, keepAlive, cidBytes];
        if (hasWill && this.will) {
          parts.push(encodeUtf8String(this.will.topic), encodeUtf8String(this.will.message));
        }
        const connectPkt = buildMqttPacket(0x10, ...parts);
        try {
          ws.send(connectPkt);
        } catch {
          finish(false);
        }
      });

      ws.addEventListener('message', (ev) => {
        const chunk =
          ev.data instanceof ArrayBuffer
            ? new Uint8Array(ev.data)
            : typeof ev.data === 'string'
              ? textEncoder.encode(ev.data)
              : new Uint8Array(0);
        if (chunk.length === 0) return;

        this.rxBuffer = concatBytes(this.rxBuffer, chunk);
        this.drainRxPackets((returnCode) => {
          if (returnCode === 0) {
            this.connected = true;
            this.startKeepAlive();
            // Re-subscribe any active topics on reconnect
            for (const topic of this.subscriptions) {
              this.sendSubscribe(topic);
            }
            this.emitStatus(true);
            finish(true);
          } else {
            this.closeWsOnly();
            finish(false);
          }
        });
      });

      ws.addEventListener('error', () => {
        if (this.ws !== ws) return;
        if (!settled) {
          this.closeWsOnly();
          finish(false);
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.ws = null;
        window.clearInterval(this.keepAliveTimer);
        window.clearTimeout(this.pingWatchdogTimer);
        this.keepAliveTimer = 0;
        this.pingWatchdogTimer = 0;
        if (wasConnected) this.emitStatus(false);
        if (!settled) {
          finish(false);
        } else if (wasConnected && !this.disposed && this.subscriptions.size > 0) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = window.setTimeout(() => {
            if (!this.disposed && this.subscriptions.size > 0 && !this.isConnected()) {
              void this.connect();
            }
          }, 900);
        }
      });
    });
  }

  private drainRxPackets(onConnAck?: (returnCode: number) => void): void {
    while (this.rxBuffer.length >= 2) {
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let encodedByte = 0;
      let lenComplete = false;

      while (idx < this.rxBuffer.length) {
        encodedByte = this.rxBuffer[idx];
        remLen += (encodedByte & 127) * multiplier;
        idx++;
        if ((encodedByte & 128) === 0) {
          lenComplete = true;
          break;
        }
        multiplier *= 128;
        if (idx > 4) {
          this.rxBuffer = new Uint8Array(0);
          return;
        }
      }

      if (!lenComplete) return;
      const totalLen = idx + remLen;
      if (this.rxBuffer.length < totalLen) return;

      const pktType = (this.rxBuffer[0] >> 4) & 0x0f;
      const flags = this.rxBuffer[0] & 0x0f;
      const body = this.rxBuffer.subarray(idx, totalLen);
      this.rxBuffer = this.rxBuffer.subarray(totalLen);

      if (this.pingWatchdogTimer) {
        // Any inbound control or data packet confirms socket liveness
        window.clearTimeout(this.pingWatchdogTimer);
        this.pingWatchdogTimer = 0;
      }

      if (pktType === 2 && body.length >= 2) {
        // CONNACK
        onConnAck?.(body[1]);
      } else if (pktType === 3 && body.length >= 2) {
        // PUBLISH
        const qos = (flags >> 1) & 0x03;
        const topicLen = (body[0] << 8) | body[1];
        const topicStart = 2;
        const topicEnd = topicStart + topicLen;
        if (topicEnd > body.length) continue;
        const topic = textDecoder.decode(body.subarray(topicStart, topicEnd));
        let payloadStart = topicEnd;
        if (qos > 0) {
          if (topicEnd + 2 > body.length) continue;
          const pidMsb = body[topicEnd];
          const pidLsb = body[topicEnd + 1];
          payloadStart += 2;
          if (qos === 1 && this.isConnected()) {
            this.ws?.send(new Uint8Array([0x40, 2, pidMsb, pidLsb])); // PUBACK
          }
        }
        const payload = textDecoder.decode(body.subarray(payloadStart));
        this.messageHandlers.forEach((h) => h(topic, payload));
      }
      // SUBACK (9), UNSUBACK (11), PINGRESP (13), PUBACK (4) require no response
    }
  }

  private startKeepAlive(): void {
    window.clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = window.setInterval(() => {
      if (this.isConnected()) {
        try {
          this.ws?.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
        } catch {
          // Ignore send errors on closing socket
        }
      }
    }, 8000);
  }

  private nextPacketId(): number {
    this.packetIdSeq = (this.packetIdSeq % 65000) + 1;
    return this.packetIdSeq;
  }

  private sendSubscribe(topic: string): void {
    if (!this.isConnected()) return;
    const pid = this.nextPacketId();
    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeUtf8String(topic);
    const qosByte = new Uint8Array([0x00]); // QoS 0
    const pkt = buildMqttPacket(0x82, pidBytes, topicBytes, qosByte);
    try {
      this.ws?.send(pkt);
    } catch {
      // Ignore send failure
    }
  }

  public subscribe(topic: string): void {
    if (this.subscriptions.has(topic)) return;
    this.subscriptions.add(topic);
    this.sendSubscribe(topic);
  }

  public unsubscribe(topic: string): void {
    if (!this.subscriptions.delete(topic)) return;
    if (!this.isConnected()) return;
    const pid = this.nextPacketId();
    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeUtf8String(topic);
    const pkt = buildMqttPacket(0xa2, pidBytes, topicBytes);
    try {
      this.ws?.send(pkt);
    } catch {
      // Ignore send failure
    }
  }

  public publish(topic: string, payload: string): void {
    if (!this.isConnected()) return;
    const topicBytes = encodeUtf8String(topic);
    const payloadBytes = textEncoder.encode(payload);
    const pkt = buildMqttPacket(0x30, topicBytes, payloadBytes); // PUBLISH QoS 0
    try {
      this.ws?.send(pkt);
    } catch {
      // Ignore send failure
    }
  }

  private closeWsOnly(): void {
    window.clearInterval(this.keepAliveTimer);
    window.clearTimeout(this.reconnectTimer);
    window.clearTimeout(this.pingWatchdogTimer);
    this.keepAliveTimer = 0;
    this.reconnectTimer = 0;
    this.pingWatchdogTimer = 0;
    this.connected = false;
    this.rxBuffer = new Uint8Array(0);
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        if (old.readyState === WebSocket.OPEN) {
          old.send(new Uint8Array([0xe0, 0x00])); // DISCONNECT
        }
        old.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.visibilityCleanup?.();
    this.visibilityCleanup = null;
    this.closeWsOnly();
    this.subscriptions.clear();
  }
}
