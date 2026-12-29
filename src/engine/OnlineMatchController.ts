import {
  ArenaId,
  OnlineGamePacket,
  OnlineMatchSession,
  OnlineSubMode,
} from '../types/game';

const BC_CHANNEL_NAME = 'ceper_online_relay_v1';

const ONLINE_CHALLENGERS = [
  'HafizPro_99',
  'AinaLegend',
  'ZackCeper',
  'FikriFlick',
  'SyazaNova',
  'DanialKampung',
];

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
 * Coordinates Online 1v1 matchmaking and VS Friends room-code lobbies over Vite WebSocket relay
 * with transparent same-browser BroadcastChannel fallback.
 */
export class OnlineMatchController {
  private ws: WebSocket | null = null;
  private wsReady = false;
  private presenceWs: WebSocket | null = null;
  private presenceWsReady = false;
  private presenceStarted = false;
  private presenceReconnectTimer = 0;
  private presencePingTimer = 0;
  private presencePeers = new Map<string, number>();
  private onlineUserCount = 1;
  private presenceListeners = new Set<(count: number) => void>();
  private bc: BroadcastChannel | null = null;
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

  private setOnlineUserCount(count: number): void {
    const clamped = Math.max(1, Math.round(count));
    if (clamped === this.onlineUserCount) return;
    this.onlineUserCount = clamped;
    this.presenceListeners.forEach((cb) => cb(this.onlineUserCount));
  }

  private refreshBcOnlineCount(): void {
    if (this.presenceWsReady) return;
    const now = Date.now();
    for (const [peerId, seenAt] of this.presencePeers) {
      if (now - seenAt > 9000) {
        this.presencePeers.delete(peerId);
      }
    }
    this.setOnlineUserCount(1 + this.presencePeers.size);
  }

  private startPresenceTracker(): void {
    if (this.presenceStarted || typeof window === 'undefined') return;
    this.presenceStarted = true;
    const bc = this.ensureBroadcastChannel();
    bc?.postMessage({ senderId: this.clientId, type: 'bc_presence_ping' });
    this.presencePingTimer = window.setInterval(() => {
      if (!this.presenceWsReady) {
        this.ensureBroadcastChannel()?.postMessage({
          senderId: this.clientId,
          type: 'bc_presence_ping',
        });
        this.refreshBcOnlineCount();
      }
    }, 4000);

    const connectPresence = () => {
      if (typeof WebSocket === 'undefined') return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/__ceper_ws?cid=${encodeURIComponent(this.clientId)}`;
      try {
        const ws = new WebSocket(url);
        this.presenceWs = ws;
        ws.addEventListener('open', () => {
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
          this.presenceWsReady = false;
          this.refreshBcOnlineCount();
          if (this.presenceWs === ws) this.presenceWs = null;
          window.clearTimeout(this.presenceReconnectTimer);
          this.presenceReconnectTimer = window.setTimeout(connectPresence, 4000);
        };
        ws.addEventListener('close', scheduleReconnect);
        ws.addEventListener('error', scheduleReconnect);
      } catch {
        this.presenceWsReady = false;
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
    onFallbackLocal: () => void
  ): void {
    this.closeWsOnly();
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      onFallbackLocal();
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
          onFallbackLocal();
        }
      }, 1400);

      ws.addEventListener('open', () => {
        settled = true;
        window.clearTimeout(failTimer);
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
          callbacks.onError?.(String(msg.message ?? 'Gagal menyertai bilik.'));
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
          onFallbackLocal();
        }
      });

      ws.addEventListener('close', () => {
        this.wsReady = false;
      });
    } catch {
      onFallbackLocal();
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
        callbacks.onRoomCreated?.(code, 'local');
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
      callbacks.onError?.('Sila masukkan kod bilik sekurang-kurangnya 4 aksara.');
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

    const tryBcJoin = () => {
      const bc = this.ensureBroadcastChannel();
      if (!bc) {
        callbacks.onError?.(`Kod bilik "${code}" tidak dijumpai.`);
        return;
      }
      const tempHandler = (ev: MessageEvent) => {
        const m = ev.data as Record<string, unknown>;
        if (m && m.type === 'bc_room_accepted' && m.code === code && m.targetId === this.clientId) {
          bc.removeEventListener('message', tempHandler);
          window.clearTimeout(this.bcJoinTimeout);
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
        callbacks.onError?.(`Kod bilik "${code}" tidak dijumpai atau sudah tamat tempoh.`);
      }, 1500);
    };

    this.connectWs(
      callbacks,
      (ws) => {
        ws.send(JSON.stringify({ type: 'join_room', code, playerName, skinId }));
      },
      tryBcJoin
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

    this.connectWs(
      callbacks,
      (ws) => {
        ws.send(JSON.stringify({ type: 'queue_1v1', playerName, arenaId, skinId }));
      },
      () => {
        // Fallback relies on BroadcastChannel ping or simulated 1v1 challenger below
      }
    );

    // If no live human joins within 3.2s, pair seamlessly with an Online Challenger so 1v1 is always playable
    this.quickFallbackTimer = window.setTimeout(() => {
      if (!this.queued1v1Info) return;
      const info = this.queued1v1Info;
      this.queued1v1Info = null;
      this.closeWsOnly();
      const oppName =
        ONLINE_CHALLENGERS[Math.floor(Math.random() * ONLINE_CHALLENGERS.length)];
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
    }, 3200);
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
    } else if (this.bc) {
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
    this.hostedRoomInfo = null;
    this.queued1v1Info = null;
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
    this.roomCode = null;
    this.activeSession = null;
  }

  public notifyAppClosing(): void {
    this.disconnectSession(true);
    this.bc?.postMessage({ senderId: this.clientId, type: 'bc_presence_bye' });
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

