import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { defineConfig, type Plugin } from 'vite';

interface WsPeer {
  id: string;
  clientId: string;
  socket: Duplex;
  name: string;
  skinId: string;
  arenaId: string;
  roomCode?: string;
}

interface OnlineRoom {
  code: string;
  arenaId: string;
  host: WsPeer;
  guest?: WsPeer;
}

/** Built-in RFC-6455 WebSocket relay for VS Friends (room code) & Online 1v1 matchmaking. */
function ceperOnlineRelayPlugin(): Plugin {
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const rooms = new Map<string, OnlineRoom>();
  const connectedPeers = new Set<WsPeer>();
  let quickQueue: WsPeer[] = [];
  let peerSeq = 0;

  const visitsFile = join(process.cwd(), 'node_modules', '.vite', 'ceper-visits.json');
  const readVisitCount = (): number => {
    try {
      if (existsSync(visitsFile)) {
        const parsed = JSON.parse(readFileSync(visitsFile, 'utf8')) as { count?: number };
        if (typeof parsed.count === 'number' && Number.isFinite(parsed.count) && parsed.count >= 0) {
          return Math.floor(parsed.count);
        }
      }
    } catch {
      // Fallback cleanly if file cannot be read
    }
    return 0;
  };
  let totalVisits = readVisitCount();
  const persistVisitCount = (count: number): void => {
    try {
      mkdirSync(dirname(visitsFile), { recursive: true });
      writeFileSync(visitsFile, JSON.stringify({ count }), 'utf8');
    } catch {
      // Ignore write failures on read-only environments
    }
  };

  const attachVisitMiddleware = (middlewares: { use: Function }): void => {
    middlewares.use('/__ceper_visit', (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      if (req.method === 'POST') {
        totalVisits += 1;
        persistVisitCount(totalVisits);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ count: totalVisits }));
        return;
      }
      if (req.method === 'GET') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ count: totalVisits }));
        return;
      }
      next();
    });
  };

  const getOnlineCount = (): number => {
    const uniqueClients = new Set<string>();
    for (const p of connectedPeers) {
      if (!p.socket.destroyed) {
        uniqueClients.add(p.clientId || p.id);
      }
    }
    return uniqueClients.size;
  };

  const broadcastPresence = (): void => {
    const count = getOnlineCount();
    for (const p of connectedPeers) {
      if (!p.socket.destroyed) {
        sendWsText(p.socket, { type: 'presence', count });
      }
    }
  };

  const sendWsText = (socket: Duplex, payload: unknown): void => {
    if (socket.destroyed) return;
    const data = Buffer.from(JSON.stringify(payload), 'utf8');
    const len = data.length;
    let header: Buffer;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x81;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      socket.write(Buffer.concat([header, data]));
    } catch {
      // Ignore closed socket
    }
  };

  const genRoomCode = (): string => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 25; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return `CP${Math.floor(1000 + Math.random() * 8999)}`;
  };

  const cleanupPeer = (peer: WsPeer, notifyPeer = true): void => {
    quickQueue = quickQueue.filter((p) => p.id !== peer.id);
    if (!peer.roomCode) return;
    const room = rooms.get(peer.roomCode);
    peer.roomCode = undefined;
    if (!room) return;
    const other = room.host.id === peer.id ? room.guest : room.host;
    rooms.delete(room.code);
    if (other) {
      other.roomCode = undefined;
      if (notifyPeer) {
        sendWsText(other.socket, { type: 'peer_left', roomCode: room.code });
      }
    }
  };

  const handleMessage = (peer: WsPeer, raw: string): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type ?? '');
    if (type === 'create_room') {
      cleanupPeer(peer, false);
      peer.name = String(msg.playerName ?? 'Pemain 1').slice(0, 7);
      peer.skinId = String(msg.skinId ?? 'vintage_cola');
      peer.arenaId = String(msg.arenaId ?? 'kampung');
      const requested = String(msg.code ?? '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 8);
      const code = requested.length >= 4 && !rooms.has(requested) ? requested : genRoomCode();
      peer.roomCode = code;
      rooms.set(code, { code, arenaId: peer.arenaId, host: peer });
      sendWsText(peer.socket, { type: 'room_created', roomCode: code });
      return;
    }

    if (type === 'join_room') {
      cleanupPeer(peer, false);
      const code = String(msg.code ?? '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
      const room = rooms.get(code);
      if (!room) {
        sendWsText(peer.socket, {
          type: 'room_error',
          message: `Kod bilik "${code}" tidak dijumpai. Pastikan rakan telah cipta bilik.`,
        });
        return;
      }
      if (room.guest) {
        sendWsText(peer.socket, {
          type: 'room_error',
          message: `Bilik "${code}" sudah penuh (2/2 pemain).`,
        });
        return;
      }
      peer.name = String(msg.playerName ?? 'Pemain 2').slice(0, 7);
      peer.skinId = String(msg.skinId ?? 'classic_wave');
      peer.roomCode = code;
      room.guest = peer;

      sendWsText(room.host.socket, {
        type: 'room_matched',
        role: 'host',
        roomCode: code,
        opponentName: peer.name,
        opponentSkinId: peer.skinId,
        arenaId: room.arenaId,
        subMode: 'vs_friends',
      });
      sendWsText(peer.socket, {
        type: 'room_matched',
        role: 'guest',
        roomCode: code,
        opponentName: room.host.name,
        opponentSkinId: room.host.skinId,
        arenaId: room.arenaId,
        subMode: 'vs_friends',
      });
      return;
    }

    if (type === 'queue_1v1') {
      cleanupPeer(peer, false);
      peer.name = String(msg.playerName ?? 'Pemain').slice(0, 7);
      peer.skinId = String(msg.skinId ?? 'vintage_cola');
      peer.arenaId = String(msg.arenaId ?? 'kampung');

      const partner = quickQueue.find((p) => p.id !== peer.id && !p.socket.destroyed);
      if (partner) {
        quickQueue = quickQueue.filter((p) => p.id !== partner.id);
        const code = genRoomCode();
        partner.roomCode = code;
        peer.roomCode = code;
        rooms.set(code, { code, arenaId: partner.arenaId, host: partner, guest: peer });

        sendWsText(partner.socket, {
          type: 'room_matched',
          role: 'host',
          roomCode: code,
          opponentName: peer.name,
          opponentSkinId: peer.skinId,
          arenaId: partner.arenaId,
          subMode: 'quick_1v1',
        });
        sendWsText(peer.socket, {
          type: 'room_matched',
          role: 'guest',
          roomCode: code,
          opponentName: partner.name,
          opponentSkinId: partner.skinId,
          arenaId: partner.arenaId,
          subMode: 'quick_1v1',
        });
      } else {
        quickQueue.push(peer);
      }
      return;
    }

    if (type === 'leave_queue' || type === 'leave_room') {
      cleanupPeer(peer, true);
      return;
    }

    if (type === 'relay') {
      const code = String(msg.roomCode ?? peer.roomCode ?? '');
      const room = rooms.get(code);
      if (!room) return;
      const target = room.host.id === peer.id ? room.guest : room.host;
      if (target) {
        sendWsText(target.socket, { type: 'relay', payload: msg.payload });
      }
    }
  };

  const attachUpgrade = (httpServer: { on: Function } | null | undefined) => {
    if (!httpServer) return;
    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
      if (!req.url?.startsWith('/__ceper_ws')) return;
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n')
      );

      const parsedUrl = new URL(req.url, 'http://localhost');
      const clientId = (parsedUrl.searchParams.get('cid') ?? '').slice(0, 32);
      const id = `p_${++peerSeq}`;
      const peer: WsPeer = {
        id,
        clientId: clientId || id,
        socket,
        name: 'Pemain',
        skinId: 'vintage_cola',
        arenaId: 'kampung',
      };
      connectedPeers.add(peer);
      broadcastPresence();

      let buf = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const b0 = buf[0];
          const b1 = buf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (buf.length < 4) return;
            payloadLen = buf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (buf.length < 10) return;
            payloadLen = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }

          const maskBytes = masked ? 4 : 0;
          if (buf.length < offset + maskBytes + payloadLen) return;

          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          offset += maskBytes;
          const payload = Buffer.from(buf.subarray(offset, offset + payloadLen));
          if (mask) {
            for (let i = 0; i < payload.length; i++) {
              payload[i] ^= mask[i % 4];
            }
          }
          buf = buf.subarray(offset + payloadLen);

          if (opcode === 0x8) {
            connectedPeers.delete(peer);
            cleanupPeer(peer, true);
            broadcastPresence();
            socket.end();
            return;
          }
          if (opcode === 0x9) {
            const pong = Buffer.alloc(2 + payload.length);
            pong[0] = 0x8a;
            pong[1] = payload.length;
            payload.copy(pong, 2);
            socket.write(pong);
            continue;
          }
          if (opcode === 0x1) {
            handleMessage(peer, payload.toString('utf8'));
          }
        }
      });

      socket.on('close', () => {
        connectedPeers.delete(peer);
        cleanupPeer(peer, true);
        broadcastPresence();
      });
      socket.on('error', () => {
        connectedPeers.delete(peer);
        cleanupPeer(peer, true);
        broadcastPresence();
      });
    });
  };

  return {
    name: 'ceper-online-relay',
    configureServer(server) {
      attachVisitMiddleware(server.middlewares);
      attachUpgrade(server.httpServer);
    },
    configurePreviewServer(server) {
      attachVisitMiddleware(server.middlewares);
      attachUpgrade(server.httpServer);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [ceperOnlineRelayPlugin()],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'vendor-three';
          if (id.includes('node_modules/@dimforge/rapier3d-compat')) return 'vendor-rapier';
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
});
