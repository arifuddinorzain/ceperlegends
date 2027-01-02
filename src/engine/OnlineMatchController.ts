import {
  ArenaId,
  OnlineGamePacket,
  OnlineMatchSession,
  OnlineSubMode,
} from '../types/game';
import { MqttWsClient } from './MqttWsClient';
import { NtfyRelayClient } from './NtfyRelayClient';

const BC_CHANNEL_NAME = 'ceper_online_relay_v1';
const MQTT_PREFIX = 'ceperlegends/v1';
const NTFY_PREFIX = 'ceperlegends_v1';

function isLocalDevHost(): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
  );
}

export const ONLINE_CHALLENGERS = [
  'HafizPro_99',
  'AinaLegend',
  'ZackCeper',
  'FikriFlick',
  'SyazaNova',
  'DanialKampung',
  'AmirulKing',
  'NadiaSniper',
  'FaizChampion',
  'IrfanTokDalang',
  'BalqisPro',
  'RizalHero',
  'SofeaAce',
  'KhairulMaster',
  'FarahKilat',
  'HakimShadow',
] as const;

export const DUMMY_ONLINE_PLAYERS = 10;

export function pickRandomOnlineChallenger(rng: () => number = Math.random): string {
  const idx = Math.min(
    ONLINE_CHALLENGERS.length - 1,
    Math.max(0, Math.floor(rng() * ONLINE_CHALLENGERS.length))
  );
  return ONLINE_CHALLENGERS[idx];
}

const ONLINE_CHALLENGER_SKIN_POOL = [
  'vintage_cola',
  'classic_wave',
  'kampung_sarsi',
  'ais_krim_soda',
  'sirap_ros',
  'retro_oren',
  'pandan_kelapa',
  'brushed_silver',
];

export interface OnlineLobbyCallbacks {
  onRoomCreated?: (roomCode: string, transportMode: 'ws' | 'local') => void;
  onMatched: (session: OnlineMatchSession) => void;
  onError?: (message: string) => void;
}

export function normalizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function generateFriendRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

/**
 * Coordinates Online 1v1 matchmaking and VS Friends room-code lobbies.
 * - Local Vite dev server: uses built-in `/__ceper_ws` WebSocket relay.
 * - Static deployments (Vercel, GitHub Pages, Netlify): automatically uses Cloud WSS relay
 *   (`MqttWsClient`) so cross-device Online 1v1, VS Friends room codes & live presence work worldwide.
 * - Offline same-browser fallback: uses `BroadcastChannel`.
 */
export class OnlineMatchController {
  private ws: WebSocket | null = null;
  private wsReady = false;
  private localRelayAvailable: boolean | null = isLocalDevHost() ? null : false;
  private presenceWs: WebSocket | null = null;
  private presenceWsReady = false;
  private presenceStarted = false;
  private presenceReconnectTimer = 0;
  private presencePingTimer = 0;
  private presencePeers = new Map<string, number>();
  private onlineUserCount = 1 + DUMMY_ONLINE_PLAYERS;
  private presenceListeners = new Set<(count: number) => void>();
  private bc: BroadcastChannel | null = null;
  private cloudClient: MqttWsClient | null = null;
  private ntfyClient: NtfyRelayClient | null = null;
  private cloudRoomCode: string | null = null;
  private cloudRoomRole: 'host' | 'guest' | null = null;
  private cloudRoomTransport: 'mqtt' | 'ntfy' | null = null;
  private cloudSeekTimer = 0;
  private cloudJoinRetryTimer = 0;
  private cloudJoinTimeout = 0;
  private ntfyBackupTimer = 0;
  private cloudJoinPending: {
    code: string;
    playerName: string;
    skinId: string;
    fallbackArenaId: ArenaId;
    callbacks: OnlineLobbyCallbacks;
  } | null = null;
  private clientId = `c_${Math.random().toString(36).slice(2, 10)}`;
  private roomCode: string | null = null;
  private activeSession: OnlineMatchSession | null = null;
  private packetListener: ((pkt: OnlineGamePacket) => void) | null = null;
  private quickFallbackTimer = 0;
  private bcJoinTimeout = 0;
  private hostedRoomInfo: {
    code: string;
    playerName: string;
    arenaId: ArenaId;
    skinId: string;
    callbacks: OnlineLobbyCallbacks;
  } | null = null;
  private queued1v1Info: {
    playerName: string;
    arenaId: ArenaId;
    skinId: string;
    callbacks: OnlineLobbyCallbacks;
  } | null = null;

  public onPacket(listener: ((pkt: OnlineGamePacket) => void) | null): void {
    this.packetListener = listener;
  }

  public getOnlineUserCount(): number {
    return this.onlineUserCount;
  }

  public subscribeOnlineCount(listener: (count: number) => void): () => void {
    this.presenceListeners.add(listener);
    this.startPresenceTracker();
    listener(this.onlineUserCount);
    return () => {
      this.presenceListeners.delete(listener);
    };
  }

  private setOnlineUserCount(realCount: number): void {
    const totalCount = Math.max(1, Math.round(realCount)) + DUMMY_ONLINE_PLAYERS;
    if (totalCount === this.onlineUserCount) return;
    this.onlineUserCount = totalCount;
    this.presenceListeners.forEach((cb) => cb(this.onlineUserCount));
  }

  private refreshBcOnlineCount(): void {
    if (this.presenceWsReady) return;
    const now = Date.now();
    const hasCloud = Boolean(this.cloudClient?.isConnected() || this.ntfyClient?.isConnected());
    const ttl = hasCloud ? 28000 : 9000;
    for (const [peerId, seenAt] of this.presencePeers) {
      if (now - seenAt > ttl) {
        this.presencePeers.delete(peerId);
      }
    }
    this.setOnlineUserCount(1 + this.presencePeers.size);
  }

  private getNtfyTopic(
    channel: 'presence' | 'q1v1' | 'inbox' | 'to_host' | 'to_guest',
    idOrCode = ''
  ): string {
    if (channel === 'presence') return `${NTFY_PREFIX}_presence`;
    if (channel === 'q1v1') return `${NTFY_PREFIX}_q1v1`;
    if (channel === 'inbox') return `${NTFY_PREFIX}_p_${idOrCode}`;
    return `${NTFY_PREFIX}_r_${idOrCode}_${channel === 'to_host' ? 'h' : 'g'}`;
  }

  private getMqttTopic(
    channel: 'presence' | 'q1v1' | 'inbox' | 'to_host' | 'to_guest',
    idOrCode = ''
  ): string {
    if (channel === 'presence') return `${MQTT_PREFIX}/presence`;
    if (channel === 'q1v1') return `${MQTT_PREFIX}/q1v1`;
    if (channel === 'inbox') return `${MQTT_PREFIX}/p/${idOrCode}`;
    return `${MQTT_PREFIX}/r/${idOrCode}/${channel}`;
  }

  private publishCloud(
    transport: 'mqtt' | 'ntfy',
    channel: 'presence' | 'q1v1' | 'inbox' | 'to_host' | 'to_guest',
    idOrCode: string,
    payloadObj: Record<string, unknown>
  ): void {
    const raw = JSON.stringify(payloadObj);
    if (transport === 'mqtt') {
      this.cloudClient?.publish(this.getMqttTopic(channel, idOrCode), raw);
    } else {
      void this.ensureNtfyClient()?.publish(this.getNtfyTopic(channel, idOrCode), raw);
    }
  }

  private ensureNtfyClient(): NtfyRelayClient | null {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
    if (!this.ntfyClient) {
      this.ntfyClient = new NtfyRelayClient();
      this.ntfyClient.onMessage((topic, payload) => this.handleNtfyMessage(topic, payload));
    }
    return this.ntfyClient;
  }

  public warmupCloud(): void {
    if (this.localRelayAvailable === true) return;
    void this.ensureCloudClient();
  }

  private async ensureCloudClient(): Promise<MqttWsClient | null> {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
    if (!this.cloudClient) {
      this.cloudClient = new MqttWsClient(this.clientId, undefined, {
        topic: `${MQTT_PREFIX}/presence`,
        message: JSON.stringify({ cid: this.clientId, t: 'bye' }),
      });
      this.cloudClient.onMessage((topic, payload) => this.handleCloudMessage(topic, payload));
      this.cloudClient.onStatus((ok) => {
        if (ok) {
          this.cloudClient?.subscribe(`${MQTT_PREFIX}/presence`);
          this.cloudClient?.subscribe(this.getMqttTopic('inbox', this.clientId));
          this.cloudClient?.publish(
            `${MQTT_PREFIX}/presence`,
            JSON.stringify({ cid: this.clientId, t: 'hi' })
          );
        }
      });
    }
    const ok = await this.cloudClient.connect();
    if (ok) {
      this.cloudClient.subscribe(`${MQTT_PREFIX}/presence`);
      this.cloudClient.subscribe(this.getMqttTopic('inbox', this.clientId));
    }
    return ok ? this.cloudClient : null;
  }

  private clearCloudRoomSubscriptions(code: string | null): void {
    if (!code) return;
    if (this.cloudClient) {
      this.cloudClient.unsubscribe(`${MQTT_PREFIX}/r/${code}/to_host`);
      this.cloudClient.unsubscribe(`${MQTT_PREFIX}/r/${code}/to_guest`);
    }
    if (this.ntfyClient) {
      this.ntfyClient.unsubscribeTopics([
        this.getNtfyTopic('to_host', code),
        this.getNtfyTopic('to_guest', code),
      ]);
    }
  }

  private handleNtfyMessage(topic: string, payload: string): void {
    if (topic === this.getNtfyTopic('presence')) {
      this.handleCloudPacket('ntfy', 'presence', null, payload);
      return;
    }
    if (topic === this.getNtfyTopic('q1v1')) {
      this.handleCloudPacket('ntfy', 'q1v1', null, payload);
      return;
    }
    if (topic === this.getNtfyTopic('inbox', this.clientId)) {
      this.handleCloudPacket('ntfy', 'inbox', null, payload);
      return;
    }
    const rPrefix = `${NTFY_PREFIX}_r_`;
    if (topic.startsWith(rPrefix)) {
      const rest = topic.slice(rPrefix.length);
      if (rest.endsWith('_h')) {
        this.handleCloudPacket('ntfy', 'to_host', rest.slice(0, -2), payload);
      } else if (rest.endsWith('_g')) {
        this.handleCloudPacket('ntfy', 'to_guest', rest.slice(0, -2), payload);
      }
    }
  }

  private handleCloudMessage(topic: string, payload: string): void {
    if (topic === `${MQTT_PREFIX}/presence`) {
      this.handleCloudPacket('mqtt', 'presence', null, payload);
      return;
    }
    if (topic === `${MQTT_PREFIX}/q1v1`) {
      this.handleCloudPacket('mqtt', 'q1v1', null, payload);
      return;
    }
    if (topic === `${MQTT_PREFIX}/p/${this.clientId}`) {
      this.handleCloudPacket('mqtt', 'inbox', null, payload);
      return;
    }
    const roomPrefix = `${MQTT_PREFIX}/r/`;
    if (topic.startsWith(roomPrefix)) {
      const rest = topic.slice(roomPrefix.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) return;
      const code = rest.slice(0, slash);
      const lane = rest.slice(slash + 1);
      if (lane === 'to_host' || lane === 'to_guest') {
        this.handleCloudPacket('mqtt', lane, code, payload);
      }
    }
  }

  private handleCloudPacket(
    transport: 'mqtt' | 'ntfy',
    channel: 'presence' | 'q1v1' | 'inbox' | 'to_host' | 'to_guest',
    roomCode: string | null,
    payload: string
  ): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }

    if (channel === 'presence') {
      const cid = String(msg.cid ?? '');
      if (!cid || cid === this.clientId) return;
      if (msg.t === 'bye') {
        this.presencePeers.delete(cid);
      } else {
        const prevSeen = this.presencePeers.get(cid) ?? 0;
        this.presencePeers.set(cid, Date.now());
        // Reply immediately with 'pong' so newly opened players see the exact tally right away
        if (msg.t === 'hi' && Date.now() - prevSeen > 3000) {
          this.publishCloud(transport, 'presence', '', {
            cid: this.clientId,
            t: 'pong',
          });
        }
      }
      this.refreshBcOnlineCount();
      return;
    }

    const kind = String(msg.kind ?? '');

    if (channel === 'q1v1' || channel === 'inbox') {
      if (kind === '_q_seek' && this.queued1v1Info) {
        const otherId = String(msg.senderId ?? '');
        if (!otherId || otherId === this.clientId) return;

        if (this.clientId < otherId) {
          // Deterministic Host: lower clientId creates room and invites peer on the same transport
          const info = this.queued1v1Info;
          this.queued1v1Info = null;
          window.clearTimeout(this.quickFallbackTimer);
          window.clearInterval(this.cloudSeekTimer);
          this.cloudSeekTimer = 0;
          this.cloudClient?.unsubscribe(`${MQTT_PREFIX}/q1v1`);
          this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('q1v1')]);

          const code = generateFriendRoomCode();
          this.roomCode = code;
          this.cloudRoomCode = code;
          this.cloudRoomRole = 'host';
          this.cloudRoomTransport = transport;
          if (transport === 'mqtt') {
            this.cloudClient?.subscribe(this.getMqttTopic('to_host', code));
          } else {
            void this.ensureNtfyClient()?.subscribeTopics([this.getNtfyTopic('to_host', code)]);
          }
          this.publishCloud(transport, 'inbox', otherId, {
            kind: '_1v1_offer',
            roomCode: code,
            targetId: otherId,
            hostName: info.playerName,
            hostSkinId: info.skinId,
            arenaId: info.arenaId,
          });

          const session: OnlineMatchSession = {
            subMode: 'quick_1v1',
            isLiveRemote: true,
            role: 'host',
            roomCode: code,
            playerName: info.playerName,
            playerSkinId: info.skinId,
            opponentName: String(msg.playerName ?? 'Pencabar 1v1'),
            opponentSkinId: String(msg.skinId ?? 'classic_wave'),
            arenaId: info.arenaId,
            rounds: 3,
          };
          this.activeSession = session;
          info.callbacks.onMatched(session);
        } else {
          // Peer is deterministic Host: send our seek directly to peer inbox so pairing is instant
          this.publishCloud(transport, 'inbox', otherId, {
            kind: '_q_seek',
            senderId: this.clientId,
            playerName: this.queued1v1Info.playerName,
            skinId: this.queued1v1Info.skinId,
            arenaId: this.queued1v1Info.arenaId,
          });
        }
        return;
      }

      if (kind === '_1v1_offer' && this.queued1v1Info && msg.targetId === this.clientId) {
        const info = this.queued1v1Info;
        this.queued1v1Info = null;
        window.clearTimeout(this.quickFallbackTimer);
        window.clearInterval(this.cloudSeekTimer);
        this.cloudSeekTimer = 0;
        this.cloudClient?.unsubscribe(`${MQTT_PREFIX}/q1v1`);
        this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('q1v1')]);

        const code = String(msg.roomCode ?? '');
        this.roomCode = code;
        this.cloudRoomCode = code;
        this.cloudRoomRole = 'guest';
        this.cloudRoomTransport = transport;
        if (transport === 'mqtt') {
          this.cloudClient?.subscribe(this.getMqttTopic('to_guest', code));
        } else {
          void this.ensureNtfyClient()?.subscribeTopics([this.getNtfyTopic('to_guest', code)]);
        }

        const session: OnlineMatchSession = {
          subMode: 'quick_1v1',
          isLiveRemote: true,
          role: 'guest',
          roomCode: code,
          playerName: info.playerName,
          playerSkinId: info.skinId,
          opponentName: String(msg.hostName ?? 'Pencabar 1v1'),
          opponentSkinId: String(msg.hostSkinId ?? 'vintage_cola'),
          arenaId: (msg.arenaId as ArenaId) ?? info.arenaId,
          rounds: 3,
        };
        this.activeSession = session;
        info.callbacks.onMatched(session);
        return;
      }
      return;
    }

    // Room-scoped host/guest control & relay packets
    if (!roomCode) return;

    if (channel === 'to_host') {
      if (kind === '_join_req') {
        const senderId = String(msg.senderId ?? '');
        if (!senderId || senderId === this.clientId) return;
        if (this.hostedRoomInfo && this.hostedRoomInfo.code === roomCode) {
          const info = this.hostedRoomInfo;
          this.hostedRoomInfo = null;
          this.roomCode = roomCode;
          this.cloudRoomCode = roomCode;
          this.cloudRoomRole = 'host';
          this.cloudRoomTransport = transport;
          // Drop unused secondary host listener once room transport is locked in
          if (transport === 'mqtt') {
            this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('to_host', roomCode)]);
          } else {
            this.cloudClient?.unsubscribe(this.getMqttTopic('to_host', roomCode));
          }
          this.publishCloud(transport, 'to_guest', roomCode, {
            kind: '_join_ack',
            targetId: senderId,
            roomCode,
            hostName: info.playerName,
            hostSkinId: info.skinId,
            arenaId: info.arenaId,
          });
          const session: OnlineMatchSession = {
            subMode: 'vs_friends',
            isLiveRemote: true,
            role: 'host',
            roomCode,
            playerName: info.playerName,
            playerSkinId: info.skinId,
            opponentName: String(msg.playerName ?? 'Kawan'),
            opponentSkinId: String(msg.skinId ?? 'classic_wave'),
            arenaId: info.arenaId,
            rounds: 3,
          };
          this.activeSession = session;
          info.callbacks.onMatched(session);
        } else if (this.cloudRoomCode === roomCode && this.cloudRoomRole === 'host') {
          this.publishCloud(transport, 'to_guest', roomCode, {
            kind: '_join_err',
            targetId: senderId,
            message: `Party "${roomCode}" sudah penuh (2/2 pemain).`,
          });
        }
        return;
      }
      if (
        kind === '_pkt' &&
        this.cloudRoomCode === roomCode &&
        this.cloudRoomRole === 'host' &&
        msg.senderId !== this.clientId &&
        msg.pkt
      ) {
        this.packetListener?.(msg.pkt as OnlineGamePacket);
      }
      return;
    }

    if (channel === 'to_guest') {
      if (kind === '_join_ack' && this.cloudJoinPending?.code === roomCode && msg.targetId === this.clientId) {
        const pending = this.cloudJoinPending;
        this.cloudJoinPending = null;
        window.clearInterval(this.cloudJoinRetryTimer);
        window.clearTimeout(this.cloudJoinTimeout);
        window.clearTimeout(this.ntfyBackupTimer);
        window.clearTimeout(this.bcJoinTimeout);
        this.cloudJoinRetryTimer = 0;

        this.roomCode = roomCode;
        this.cloudRoomCode = roomCode;
        this.cloudRoomRole = 'guest';
        this.cloudRoomTransport = transport;
        if (transport === 'mqtt') {
          this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('to_guest', roomCode)]);
        } else {
          this.cloudClient?.unsubscribe(this.getMqttTopic('to_guest', roomCode));
        }

        const session: OnlineMatchSession = {
          subMode: 'vs_friends',
          isLiveRemote: true,
          role: 'guest',
          roomCode,
          playerName: pending.playerName,
          playerSkinId: pending.skinId,
          opponentName: String(msg.hostName ?? 'Kawan'),
          opponentSkinId: String(msg.hostSkinId ?? 'vintage_cola'),
          arenaId: (msg.arenaId as ArenaId) ?? pending.fallbackArenaId,
          rounds: 3,
        };
        this.activeSession = session;
        pending.callbacks.onMatched(session);
        return;
      }
      if (kind === '_join_err' && this.cloudJoinPending?.code === roomCode && msg.targetId === this.clientId) {
        const pending = this.cloudJoinPending;
        this.cloudJoinPending = null;
        window.clearInterval(this.cloudJoinRetryTimer);
        window.clearTimeout(this.cloudJoinTimeout);
        window.clearTimeout(this.ntfyBackupTimer);
        window.clearTimeout(this.bcJoinTimeout);
        this.cloudJoinRetryTimer = 0;
        this.clearCloudRoomSubscriptions(roomCode);
        pending.callbacks.onError?.(String(msg.message ?? 'Gagal menyertai party.'));
        return;
      }
      if (
        kind === '_pkt' &&
        this.cloudRoomCode === roomCode &&
        this.cloudRoomRole === 'guest' &&
        msg.senderId !== this.clientId &&
        msg.pkt
      ) {
        this.packetListener?.(msg.pkt as OnlineGamePacket);
      }
    }
  }

  private startCloudPresence(): void {
    void (async () => {
      const mqtt = await this.ensureCloudClient();
      const ntfy = this.ensureNtfyClient();
      // Keep Port-443 presence listener active so MQTT & mobile-firewall users tally together
      if (ntfy) {
        const ok = await ntfy.subscribeTopics([this.getNtfyTopic('presence')]);
        if (ok && !mqtt) {
          this.publishCloud('ntfy', 'presence', '', { cid: this.clientId, t: 'hi' });
        }
      }
    })();
  }

  private startPresenceTracker(): void {
    if (this.presenceStarted || typeof window === 'undefined') return;
    this.presenceStarted = true;
    const bc = this.ensureBroadcastChannel();
    bc?.postMessage({ senderId: this.clientId, type: 'bc_presence_ping' });
    let tick = 0;
    this.presencePingTimer = window.setInterval(() => {
      if (!this.presenceWsReady) {
        tick++;
        this.ensureBroadcastChannel()?.postMessage({
          senderId: this.clientId,
          type: 'bc_presence_ping',
        });
        if (this.cloudClient?.isConnected()) {
          this.cloudClient.publish(
            `${MQTT_PREFIX}/presence`,
            JSON.stringify({ cid: this.clientId, t: 'hi' })
          );
        } else if (this.ntfyClient?.isConnected() && tick % 2 === 0) {
          // Port-443 heartbeat every ~14s when :8884 MQTT is blocked
          this.publishCloud('ntfy', 'presence', '', { cid: this.clientId, t: 'hi' });
        }
        this.refreshBcOnlineCount();
      }
    }, 7000);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!this.presenceWsReady && document.visibilityState === 'visible') {
          if (this.cloudClient?.isConnected()) {
            this.cloudClient.publish(
              `${MQTT_PREFIX}/presence`,
              JSON.stringify({ cid: this.clientId, t: 'hi' })
            );
          } else if (this.ntfyClient?.isConnected()) {
            this.publishCloud('ntfy', 'presence', '', { cid: this.clientId, t: 'hi' });
          }
        }
      });
    }

    if (this.localRelayAvailable === false) {
      this.startCloudPresence();
      return;
    }

    const connectPresence = () => {
      if (typeof WebSocket === 'undefined') return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/__ceper_ws?cid=${encodeURIComponent(this.clientId)}`;
      try {
        const ws = new WebSocket(url);
        this.presenceWs = ws;
        ws.addEventListener('open', () => {
          this.localRelayAvailable = true;
          this.presenceWsReady = true;
        });
        ws.addEventListener('message', (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
            if (msg.type === 'presence' && typeof msg.count === 'number') {
              this.setOnlineUserCount(msg.count);
            }
          } catch {
            // Ignore malformed JSON
          }
        });
        const scheduleReconnect = () => {
          const everConnected = this.presenceWsReady;
          this.presenceWsReady = false;
          if (this.presenceWs === ws) this.presenceWs = null;
          if (!everConnected) {
            // Hosted statically (e.g. Vercel / preview) -> switch permanently to Cloud WSS relay
            this.localRelayAvailable = false;
            this.startCloudPresence();
            this.refreshBcOnlineCount();
            return;
          }
          this.refreshBcOnlineCount();
          window.clearTimeout(this.presenceReconnectTimer);
          this.presenceReconnectTimer = window.setTimeout(connectPresence, 4000);
        };
        ws.addEventListener('close', scheduleReconnect);
        ws.addEventListener('error', scheduleReconnect);
      } catch {
        this.presenceWsReady = false;
        this.localRelayAvailable = false;
        this.startCloudPresence();
      }
    };
    connectPresence();
  }

  public getSession(): OnlineMatchSession | null {
    return this.activeSession;
  }

  private ensureBroadcastChannel(): BroadcastChannel | null {
    if (this.bc) return this.bc;
    if (typeof BroadcastChannel === 'undefined') return null;
    this.bc = new BroadcastChannel(BC_CHANNEL_NAME);
    this.bc.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as Record<string, unknown>;
      if (!msg || msg.senderId === this.clientId) return;
      this.handleBcMessage(msg);
    };
    return this.bc;
  }

  private handleBcMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type ?? '');
    if (type === 'bc_presence_ping') {
      const senderId = String(msg.senderId ?? '');
      if (senderId) {
        this.presencePeers.set(senderId, Date.now());
        this.refreshBcOnlineCount();
        this.ensureBroadcastChannel()?.postMessage({
          senderId: this.clientId,
          type: 'bc_presence_pong',
        });
      }
      return;
    }
    if (type === 'bc_presence_pong') {
      const senderId = String(msg.senderId ?? '');
      if (senderId) {
        this.presencePeers.set(senderId, Date.now());
        this.refreshBcOnlineCount();
      }
      return;
    }
    if (type === 'bc_presence_bye') {
      const senderId = String(msg.senderId ?? '');
      if (senderId) {
        this.presencePeers.delete(senderId);
        this.refreshBcOnlineCount();
      }
      return;
    }
    if (type === 'bc_join_room' && this.hostedRoomInfo) {
      const code = normalizeRoomCode(String(msg.code ?? ''));
      if (code === this.hostedRoomInfo.code) {
        const info = this.hostedRoomInfo;
        this.hostedRoomInfo = null;
        const guestName = String(msg.playerName ?? 'Kawan');
        this.roomCode = code;
        this.ensureBroadcastChannel()?.postMessage({
          senderId: this.clientId,
          type: 'bc_room_accepted',
          code,
          targetId: msg.senderId,
          hostName: info.playerName,
          hostSkinId: info.skinId,
          arenaId: info.arenaId,
        });
        const session: OnlineMatchSession = {
          subMode: 'vs_friends',
          isLiveRemote: true,
          role: 'host',
          roomCode: code,
          playerName: info.playerName,
          playerSkinId: info.skinId,
          opponentName: guestName,
          opponentSkinId: String(msg.skinId ?? 'classic_wave'),
          arenaId: info.arenaId,
          rounds: 3,
        };
        this.activeSession = session;
        info.callbacks.onMatched(session);
      }
      return;
    }

    if (type === 'bc_queue_ping' && this.queued1v1Info && !this.wsReady) {
      // Another local tab is also queuing for 1v1
      const info = this.queued1v1Info;
      this.queued1v1Info = null;
      window.clearTimeout(this.quickFallbackTimer);
      const code = generateFriendRoomCode();
      this.roomCode = code;
      this.ensureBroadcastChannel()?.postMessage({
        senderId: this.clientId,
        type: 'bc_1v1_pair',
        code,
        targetId: msg.senderId,
        hostName: info.playerName,
        hostSkinId: info.skinId,
        arenaId: info.arenaId,
      });
      const session: OnlineMatchSession = {
        subMode: 'quick_1v1',
        isLiveRemote: true,
        role: 'host',
        roomCode: code,
        playerName: info.playerName,
        playerSkinId: info.skinId,
        opponentName: String(msg.playerName ?? 'Pencabar 1v1'),
        opponentSkinId: String(msg.skinId ?? 'classic_wave'),
        arenaId: info.arenaId,
        rounds: 3,
      };
      this.activeSession = session;
      info.callbacks.onMatched(session);
      return;
    }

    if (type === 'bc_1v1_pair' && this.queued1v1Info && msg.targetId === this.clientId) {
      const info = this.queued1v1Info;
      this.queued1v1Info = null;
      window.clearTimeout(this.quickFallbackTimer);
      const code = String(msg.code ?? '');
      this.roomCode = code;
      const session: OnlineMatchSession = {
        subMode: 'quick_1v1',
        isLiveRemote: true,
        role: 'guest',
        roomCode: code,
        playerName: info.playerName,
        playerSkinId: info.skinId,
        opponentName: String(msg.hostName ?? 'Pencabar 1v1'),
        opponentSkinId: String(msg.hostSkinId ?? 'vintage_cola'),
        arenaId: (msg.arenaId as ArenaId) ?? info.arenaId,
        rounds: 3,
      };
      this.activeSession = session;
      info.callbacks.onMatched(session);
      return;
    }

    if (type === 'bc_relay' && this.roomCode && msg.roomCode === this.roomCode) {
      const pkt = msg.payload as OnlineGamePacket | undefined;
      if (pkt) this.packetListener?.(pkt);
    }
  }

  private connectWs(
    callbacks: OnlineLobbyCallbacks,
    onOpenSend: (ws: WebSocket) => void,
    onFallbackCloudOrLocal: () => void
  ): void {
    this.closeWsOnly();
    if (
      this.localRelayAvailable === false ||
      typeof window === 'undefined' ||
      typeof WebSocket === 'undefined'
    ) {
      onFallbackCloudOrLocal();
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/__ceper_ws?cid=${encodeURIComponent(this.clientId)}`;
    let settled = false;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      const failTimer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          this.wsReady = false;
          this.localRelayAvailable = false;
          onFallbackCloudOrLocal();
        }
      }, 1100);

      ws.addEventListener('open', () => {
        settled = true;
        window.clearTimeout(failTimer);
        this.localRelayAvailable = true;
        this.wsReady = true;
        onOpenSend(ws);
      });

      ws.addEventListener('message', (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(msg.type ?? '');
        if (type === 'room_created') {
          const code = String(msg.roomCode ?? '');
          this.roomCode = code;
          if (this.hostedRoomInfo) this.hostedRoomInfo.code = code;
          callbacks.onRoomCreated?.(code, 'ws');
        } else if (type === 'room_error') {
          callbacks.onError?.(String(msg.message ?? 'Gagal menyertai party.'));
        } else if (type === 'room_matched') {
          window.clearTimeout(this.quickFallbackTimer);
          window.clearTimeout(this.bcJoinTimeout);
          this.hostedRoomInfo = null;
          this.queued1v1Info = null;
          const code = String(msg.roomCode ?? '');
          this.roomCode = code;
          const session: OnlineMatchSession = {
            subMode: (msg.subMode as OnlineSubMode) ?? 'vs_friends',
            isLiveRemote: true,
            role: msg.role === 'guest' ? 'guest' : 'host',
            roomCode: code,
            playerName:
              this.activeSession?.playerName ??
              String(msg.yourName ?? 'YOU'),
            playerSkinId: this.activeSession?.playerSkinId,
            opponentName: String(msg.opponentName ?? 'Lawan Dalam Talian'),
            opponentSkinId: String(msg.opponentSkinId ?? 'classic_wave'),
            arenaId: (msg.arenaId as ArenaId) ?? 'kelas',
            rounds: 3,
          };
          this.activeSession = session;
          callbacks.onMatched(session);
        } else if (type === 'relay') {
          const pkt = msg.payload as OnlineGamePacket | undefined;
          if (pkt) this.packetListener?.(pkt);
        } else if (type === 'peer_left') {
          this.packetListener?.({ kind: 'opponent_left' });
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(failTimer);
          this.wsReady = false;
          this.localRelayAvailable = false;
          onFallbackCloudOrLocal();
        }
      });

      ws.addEventListener('close', () => {
        this.wsReady = false;
      });
    } catch {
      onFallbackCloudOrLocal();
    }
  }

  public createFriendRoom(
    playerName: string,
    arenaId: ArenaId,
    skinId: string,
    callbacks: OnlineLobbyCallbacks
  ): void {
    this.cancelSearch();
    const code = generateFriendRoomCode();
    this.roomCode = code;
    this.activeSession = {
      subMode: 'vs_friends',
      isLiveRemote: true,
      role: 'host',
      roomCode: code,
      playerName,
      playerSkinId: skinId,
      opponentName: 'Rakan',
      arenaId,
      rounds: 3,
    };
    this.hostedRoomInfo = { code, playerName, arenaId, skinId, callbacks };
    this.ensureBroadcastChannel();

    this.connectWs(
      callbacks,
      (ws) => {
        ws.send(JSON.stringify({ type: 'create_room', code, playerName, arenaId, skinId }));
      },
      () => {
        void (async () => {
          const ntfy = this.ensureNtfyClient();
          const mqttPromise = this.ensureCloudClient();
          const ntfyPromise = ntfy
            ? ntfy.subscribeTopics([this.getNtfyTopic('to_host', code)])
            : Promise.resolve(false);

          let createdEmitted = false;
          const tryEmitCreated = () => {
            if (createdEmitted || this.hostedRoomInfo?.code !== code) return;
            createdEmitted = true;
            this.cloudRoomCode = code;
            this.cloudRoomRole = 'host';
            callbacks.onRoomCreated?.(code, 'ws');
          };

          void mqttPromise.then((client) => {
            if (client && this.hostedRoomInfo?.code === code) {
              client.subscribe(this.getMqttTopic('to_host', code));
              tryEmitCreated();
            }
          });

          void ntfyPromise.then((ok) => {
            if (ok && this.hostedRoomInfo?.code === code) {
              tryEmitCreated();
            }
          });

          const [mqttRes, ntfyRes] = await Promise.all([mqttPromise, ntfyPromise]);
          if (this.hostedRoomInfo?.code !== code) return;
          if (!mqttRes && !ntfyRes) {
            this.hostedRoomInfo = null;
            this.roomCode = null;
            callbacks.onError?.(
              'Gagal menyambung ke pelayan dalam talian. Sila semak sambungan internet anda.'
            );
          }
        })();
      }
    );
  }

  public joinFriendRoom(
    rawCode: string,
    playerName: string,
    skinId: string,
    fallbackArenaId: ArenaId,
    callbacks: OnlineLobbyCallbacks
  ): void {
    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) {
      callbacks.onError?.('Sila masukkan kod party sekurang-kurangnya 4 aksara.');
      return;
    }
    this.cancelSearch();
    this.activeSession = {
      subMode: 'vs_friends',
      isLiveRemote: true,
      role: 'guest',
      roomCode: code,
      playerName,
      playerSkinId: skinId,
      opponentName: 'Rakan',
      arenaId: fallbackArenaId,
      rounds: 3,
    };

    const tryCloudAndBcJoin = () => {
      // 1. Try same-browser BroadcastChannel immediately
      const bc = this.ensureBroadcastChannel();
      if (bc) {
        const tempHandler = (ev: MessageEvent) => {
          const m = ev.data as Record<string, unknown>;
          if (m && m.type === 'bc_room_accepted' && m.code === code && m.targetId === this.clientId) {
            bc.removeEventListener('message', tempHandler);
            window.clearTimeout(this.bcJoinTimeout);
            window.clearTimeout(this.cloudJoinTimeout);
            window.clearTimeout(this.ntfyBackupTimer);
            window.clearInterval(this.cloudJoinRetryTimer);
            this.cloudJoinRetryTimer = 0;
            this.cloudJoinPending = null;
            this.clearCloudRoomSubscriptions(code);
            this.roomCode = code;
            const session: OnlineMatchSession = {
              subMode: 'vs_friends',
              isLiveRemote: true,
              role: 'guest',
              roomCode: code,
              playerName,
              playerSkinId: skinId,
              opponentName: String(m.hostName ?? 'Kawan'),
              opponentSkinId: String(m.hostSkinId ?? 'vintage_cola'),
              arenaId: (m.arenaId as ArenaId) ?? fallbackArenaId,
              rounds: 3,
            };
            this.activeSession = session;
            callbacks.onMatched(session);
          }
        };
        bc.addEventListener('message', tempHandler);
        bc.postMessage({
          senderId: this.clientId,
          type: 'bc_join_room',
          code,
          playerName,
          skinId,
        });
        this.bcJoinTimeout = window.setTimeout(() => {
          bc.removeEventListener('message', tempHandler);
        }, 4500);
      }

      // 2. Join via Cloud MQTT + automatic Port-443 Ntfy fallback/bridge (Vercel cross-device)
      this.cloudJoinPending = { code, playerName, skinId, fallbackArenaId, callbacks };
      void (async () => {
        let ntfyActive = false;
        let mqttActive = false;

        const activateNtfyJoin = async () => {
          if (ntfyActive || !this.cloudJoinPending || this.cloudJoinPending.code !== code) return false;
          const ntfy = this.ensureNtfyClient();
          if (!ntfy) return false;
          const ok = await ntfy.subscribeTopics([this.getNtfyTopic('to_guest', code)]);
          if (!ok || !this.cloudJoinPending || this.cloudJoinPending.code !== code) return false;
          ntfyActive = true;
          this.publishCloud('ntfy', 'to_host', code, {
            kind: '_join_req',
            senderId: this.clientId,
            playerName,
            skinId,
          });
          return true;
        };

        const sendActiveJoinReq = () => {
          if (!this.cloudJoinPending || this.cloudJoinPending.code !== code) return;
          if (mqttActive && this.cloudClient?.isConnected()) {
            this.publishCloud('mqtt', 'to_host', code, {
              kind: '_join_req',
              senderId: this.clientId,
              playerName,
              skinId,
            });
          }
          if (ntfyActive) {
            this.publishCloud('ntfy', 'to_host', code, {
              kind: '_join_req',
              senderId: this.clientId,
              playerName,
              skinId,
            });
          }
        };

        const client = await this.ensureCloudClient();
        if (!this.cloudJoinPending || this.cloudJoinPending.code !== code) return;

        if (client) {
          mqttActive = true;
          client.subscribe(this.getMqttTopic('to_guest', code));
          window.setTimeout(sendActiveJoinReq, 60);
          // If Host is behind a :8884 firewall using Port-443 Ntfy, bridge automatically after 1.3s
          this.ntfyBackupTimer = window.setTimeout(() => {
            void activateNtfyJoin();
          }, 1300);
        } else {
          // Port 8884 blocked or HiveMQ unreachable -> immediately use Port-443 Ntfy
          const ok = await activateNtfyJoin();
          if (!this.cloudJoinPending || this.cloudJoinPending.code !== code) return;
          if (!ok) {
            this.cloudJoinPending = null;
            if (!bc) {
              callbacks.onError?.('Gagal menyambung ke pelayan dalam talian.');
            } else {
              this.cloudJoinTimeout = window.setTimeout(() => {
                callbacks.onError?.(`Kod party "${code}" tidak dijumpai atau sudah tamat tempoh.`);
              }, 1600);
            }
            return;
          }
        }

        this.cloudJoinRetryTimer = window.setInterval(() => {
          if (this.cloudJoinPending?.code === code) sendActiveJoinReq();
        }, 1200);

        this.cloudJoinTimeout = window.setTimeout(() => {
          if (this.cloudJoinPending?.code !== code) return;
          this.cloudJoinPending = null;
          window.clearInterval(this.cloudJoinRetryTimer);
          window.clearTimeout(this.ntfyBackupTimer);
          this.cloudJoinRetryTimer = 0;
          this.clearCloudRoomSubscriptions(code);
          callbacks.onError?.(`Kod party "${code}" tidak dijumpai atau sudah tamat tempoh.`);
        }, 8000);
      })();
    };

    this.connectWs(
      callbacks,
      (ws) => {
        ws.send(JSON.stringify({ type: 'join_room', code, playerName, skinId }));
      },
      tryCloudAndBcJoin
    );
  }

  public startQuickMatch1v1(
    playerName: string,
    arenaId: ArenaId,
    skinId: string,
    callbacks: OnlineLobbyCallbacks
  ): void {
    this.cancelSearch();
    this.activeSession = {
      subMode: 'quick_1v1',
      isLiveRemote: false,
      role: 'host',
      playerName,
      playerSkinId: skinId,
      opponentName: 'Pencabar 1v1',
      arenaId,
      rounds: 3,
    };
    this.queued1v1Info = { playerName, arenaId, skinId, callbacks };

    const bc = this.ensureBroadcastChannel();
    bc?.postMessage({
      senderId: this.clientId,
      type: 'bc_queue_ping',
      playerName,
      arenaId,
      skinId,
    });

    const startCloudQueue = () => {
      void (async () => {
        const client = await this.ensureCloudClient();
        if (!this.queued1v1Info) return;

        if (client) {
          client.subscribe(this.getMqttTopic('inbox', this.clientId));
          client.subscribe(this.getMqttTopic('q1v1'));
          const sendSeekMqtt = () => {
            if (!this.queued1v1Info) return;
            this.publishCloud('mqtt', 'q1v1', '', {
              kind: '_q_seek',
              senderId: this.clientId,
              playerName: this.queued1v1Info.playerName,
              skinId: this.queued1v1Info.skinId,
              arenaId: this.queued1v1Info.arenaId,
            });
          };
          window.setTimeout(sendSeekMqtt, 50);
          this.cloudSeekTimer = window.setInterval(sendSeekMqtt, 950);
          return;
        }

        // Port-443 Ntfy fallback when :8884 is blocked
        const ntfy = this.ensureNtfyClient();
        if (!ntfy || !this.queued1v1Info) return;
        const ok = await ntfy.subscribeTopics([
          this.getNtfyTopic('inbox', this.clientId),
          this.getNtfyTopic('q1v1'),
        ]);
        if (!ok || !this.queued1v1Info) return;
        const sendSeekNtfy = () => {
          if (!this.queued1v1Info) return;
          this.publishCloud('ntfy', 'q1v1', '', {
            kind: '_q_seek',
            senderId: this.clientId,
            playerName: this.queued1v1Info.playerName,
            skinId: this.queued1v1Info.skinId,
            arenaId: this.queued1v1Info.arenaId,
          });
        };
        sendSeekNtfy();
        this.cloudSeekTimer = window.setInterval(sendSeekNtfy, 1200);
      })();
    };

    this.connectWs(
      callbacks,
      (ws) => {
        ws.send(JSON.stringify({ type: 'queue_1v1', playerName, arenaId, skinId }));
      },
      startCloudQueue
    );

    // Pair with a live human if found within 5s, otherwise pair seamlessly with an Online Challenger
    this.quickFallbackTimer = window.setTimeout(() => {
      if (!this.queued1v1Info) return;
      const info = this.queued1v1Info;
      this.queued1v1Info = null;
      window.clearInterval(this.cloudSeekTimer);
      this.cloudSeekTimer = 0;
      this.cloudClient?.unsubscribe(this.getMqttTopic('q1v1'));
      this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('q1v1')]);
      this.closeWsOnly();
      const oppName = pickRandomOnlineChallenger();
      const oppSkinId =
        ONLINE_CHALLENGER_SKIN_POOL[
          Math.floor(Math.random() * ONLINE_CHALLENGER_SKIN_POOL.length)
        ];
      const session: OnlineMatchSession = {
        subMode: 'quick_1v1',
        isLiveRemote: false,
        role: 'host',
        playerName: info.playerName,
        playerSkinId: info.skinId,
        opponentName: oppName,
        opponentSkinId: oppSkinId,
        arenaId: info.arenaId,
        rounds: 3,
      };
      this.activeSession = session;
      info.callbacks.onMatched(session);
    }, 5000);
  }

  public sendPacket(packet: OnlineGamePacket): void {
    if (!this.activeSession?.isLiveRemote || !this.roomCode) return;
    if (this.ws && this.wsReady && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'relay',
          roomCode: this.roomCode,
          payload: packet,
        })
      );
      return;
    }
    if (this.cloudRoomCode && this.cloudRoomRole && this.cloudRoomTransport) {
      const lane = this.cloudRoomRole === 'host' ? 'to_guest' : 'to_host';
      if (this.cloudRoomTransport === 'ntfy') {
        this.publishCloud('ntfy', lane, this.cloudRoomCode, {
          kind: '_pkt',
          senderId: this.clientId,
          pkt: packet,
        });
        return;
      }
      if (this.cloudClient?.isConnected()) {
        this.publishCloud('mqtt', lane, this.cloudRoomCode, {
          kind: '_pkt',
          senderId: this.clientId,
          pkt: packet,
        });
        return;
      }
    }
    if (this.bc) {
      this.bc.postMessage({
        senderId: this.clientId,
        type: 'bc_relay',
        roomCode: this.roomCode,
        payload: packet,
      });
    }
  }

  public cancelSearch(): void {
    window.clearTimeout(this.quickFallbackTimer);
    window.clearTimeout(this.bcJoinTimeout);
    window.clearTimeout(this.cloudJoinTimeout);
    window.clearTimeout(this.ntfyBackupTimer);
    window.clearInterval(this.cloudSeekTimer);
    window.clearInterval(this.cloudJoinRetryTimer);
    this.cloudSeekTimer = 0;
    this.cloudJoinRetryTimer = 0;
    if (this.hostedRoomInfo) {
      this.clearCloudRoomSubscriptions(this.hostedRoomInfo.code);
    }
    if (this.cloudJoinPending) {
      this.clearCloudRoomSubscriptions(this.cloudJoinPending.code);
    }
    this.cloudClient?.unsubscribe(this.getMqttTopic('q1v1'));
    this.ntfyClient?.unsubscribeTopics([this.getNtfyTopic('q1v1')]);
    this.hostedRoomInfo = null;
    this.queued1v1Info = null;
    this.cloudJoinPending = null;
    if (this.ws && this.wsReady && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'leave_queue' }));
    }
    this.closeWsOnly();
  }

  public disconnectSession(notifyPeer = true): void {
    if (notifyPeer && this.activeSession?.isLiveRemote && this.roomCode) {
      this.sendPacket({ kind: 'opponent_left' });
    }
    this.cancelSearch();
    this.clearCloudRoomSubscriptions(this.cloudRoomCode);
    this.cloudRoomCode = null;
    this.cloudRoomRole = null;
    this.cloudRoomTransport = null;
    this.roomCode = null;
    this.activeSession = null;
  }

  public notifyAppClosing(): void {
    this.disconnectSession(true);
    this.bc?.postMessage({ senderId: this.clientId, type: 'bc_presence_bye' });
    if (this.cloudClient?.isConnected()) {
      this.cloudClient.publish(
        `${MQTT_PREFIX}/presence`,
        JSON.stringify({ cid: this.clientId, t: 'bye' })
      );
      this.cloudClient.dispose();
    } else if (this.ntfyClient?.isConnected() && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(
        `https://ntfy.sh/${this.getNtfyTopic('presence')}`,
        JSON.stringify({ cid: this.clientId, t: 'bye' })
      );
    }
    this.cloudClient?.dispose();
    this.cloudClient = null;
    this.ntfyClient?.dispose();
    this.ntfyClient = null;
    this.presenceStarted = false;
    window.clearTimeout(this.presenceReconnectTimer);
    window.clearInterval(this.presencePingTimer);
    if (this.presenceWs) {
      try {
        this.presenceWs.close();
      } catch {
        // Ignore
      }
      this.presenceWs = null;
    }
  }

  public resumePresenceAfterRestore(): void {
    if (!this.presenceStarted && this.presenceListeners.size > 0) {
      this.startPresenceTracker();
    }
  }

  private closeWsOnly(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.wsReady = false;
  }
}

