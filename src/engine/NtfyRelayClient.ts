/**
 * Zero-dependency Port-443 WebSocket + HTTPS pub/sub fallback client using ntfy.sh.
 * Guarantees cross-device multiplayer works on Vercel/static hosting even when
 * mobile carriers or firewalls block non-443 WebSocket ports (8084/8884).
 */

export type NtfyMessageHandler = (topic: string, message: string) => void;

export class NtfyRelayClient {
  private baseUrl: string;
  private wsBaseUrl: string;
  private topics = new Set<string>();
  private ws: WebSocket | null = null;
  private connectingPromise: Promise<boolean> | null = null;
  private connected = false;
  private disposed = false;
  private handlers = new Set<NtfyMessageHandler>();
  private seenIds = new Set<string>();
  private reconnectTimer = 0;
  private rebuildDirty = false;
  private visibilityCleanup: (() => void) | null = null;

  constructor(baseUrl = 'https://ntfy.sh') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.wsBaseUrl = this.baseUrl.replace(/^http/i, 'ws');

    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
      const onWake = () => {
        if (this.disposed || this.topics.size === 0) return;
        if (document.visibilityState === 'visible' && !this.isConnected()) {
          void this.reconnect();
        }
      };
      document.addEventListener('visibilitychange', onWake);
      window.addEventListener('online', onWake);
      this.visibilityCleanup = () => {
        document.removeEventListener('visibilitychange', onWake);
        window.removeEventListener('online', onWake);
      };
    }
  }

  public isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  public onMessage(handler: NtfyMessageHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  public async subscribeTopics(topics: string[]): Promise<boolean> {
    if (this.disposed) return false;
    let changed = false;
    for (const raw of topics) {
      const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (clean && !this.topics.has(clean)) {
        this.topics.add(clean);
        changed = true;
      }
    }
    if (this.topics.size === 0) return false;
    if (changed || !this.isConnected()) {
      return this.reconnect();
    }
    return true;
  }

  public unsubscribeTopics(topics: string[]): void {
    let changed = false;
    for (const raw of topics) {
      const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (clean && this.topics.delete(clean)) {
        changed = true;
      }
    }
    if (this.topics.size === 0) {
      this.closeWsOnly();
      return;
    }
    if (changed) {
      void this.reconnect();
    }
  }

  public clearTopics(): void {
    this.topics.clear();
    this.closeWsOnly();
  }

  public async publish(topic: string, payload: string): Promise<boolean> {
    if (this.disposed || typeof fetch === 'undefined') return false;
    const clean = topic.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    if (!clean) return false;
    try {
      const res = await fetch(`${this.baseUrl}/${encodeURIComponent(clean)}`, {
        method: 'POST',
        body: payload,
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private reconnect(): Promise<boolean> {
    if (this.disposed || this.topics.size === 0 || typeof WebSocket === 'undefined') {
      return Promise.resolve(false);
    }
    if (this.connectingPromise) {
      this.rebuildDirty = true;
      return this.connectingPromise;
    }

    this.connectingPromise = (async () => {
      do {
        this.rebuildDirty = false;
        const ok = await this.openSocket();
        if (!this.rebuildDirty) return ok;
      } while (!this.disposed && this.topics.size > 0);
      return false;
    })();

    return this.connectingPromise.finally(() => {
      this.connectingPromise = null;
    });
  }

  private openSocket(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.closeWsOnly();
      if (this.disposed || this.topics.size === 0) {
        resolve(false);
        return;
      }

      const topicPath = Array.from(this.topics).join(',');
      const url = `${this.wsBaseUrl}/${encodeURIComponent(topicPath).replace(/%2C/g, ',')}/ws?since=5s`;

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
      }, 4500);

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
        this.ws = ws;
      } catch {
        finish(false);
        return;
      }

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        this.connected = true;
        finish(true);
      });

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws) return;
        let data: { id?: string; event?: string; topic?: string; message?: string };
        try {
          data = JSON.parse(String(ev.data)) as {
            id?: string;
            event?: string;
            topic?: string;
            message?: string;
          };
        } catch {
          return;
        }
        if (data.event !== 'message' || !data.topic || typeof data.message !== 'string') return;
        if (data.id) {
          if (this.seenIds.has(data.id)) return;
          this.seenIds.add(data.id);
          if (this.seenIds.size > 400) {
            const oldest = this.seenIds.values().next().value;
            if (oldest) this.seenIds.delete(oldest);
          }
        }
        this.handlers.forEach((h) => h(data.topic!, data.message!));
      });

      ws.addEventListener('error', () => {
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
        if (!settled) {
          finish(false);
        } else if (wasConnected && !this.disposed && this.topics.size > 0 && !this.rebuildDirty) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = window.setTimeout(() => {
            if (!this.disposed && this.topics.size > 0 && !this.isConnected()) {
              void this.reconnect();
            }
          }, 1000);
        }
      });
    });
  }

  private closeWsOnly(): void {
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = 0;
    this.connected = false;
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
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
    this.topics.clear();
    this.closeWsOnly();
  }
}
