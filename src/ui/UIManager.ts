import {
  CAP_SKINS,
  getCapSkin,
  getCollectionSetSkins,
  getHighestValueOwnedSkinId,
  pickMostExpensiveOnlineSkinId,
} from '../data/caps';
import { ARENAS, getArena, pickRandomOnlineArenaId } from '../data/environments';
import {
  getEffectiveTournamentRewardType,
  getTournamentStage,
  TOURNAMENT_STAGES,
} from '../data/tournament';
import { DailyRewardConfig } from '../data/dailyReward';
import {
  getCapTextures,
  getCapThumbnailUrl,
  getGroundTextures,
  hasCapThumbnail,
  preloadCapThumbnails,
  preloadOnlineGraffitiArtwork,
} from '../engine/ProceduralTextures';
import { GameStateManager } from '../engine/GameStateManager';
import { CameraController } from '../engine/CameraController';
import { AudioManager } from '../engine/AudioManager';
import { OnlineMatchController } from '../engine/OnlineMatchController';
import { isMobileDevice, mapClientPointToHost } from '../utils/device';
import { trackGameEvent } from '../utils/analytics';
import { showNewCap3dShowcase } from './CapInspectShowcase';
import {
  ArenaId,
  CapSkinDefinition,
  CeperHUDState,
  MatchEndSummary,
  OnlineGamePacket,
  OnlineMatchSession,
  OnlineStickerId,
  PlayMode,
  PracticeVariant,
  RewardType,
} from '../types/game';

export class UIManager {
  private root: HTMLElement;
  private game: GameStateManager;
  private camera: CameraController;
  private audio: AudioManager;

  private selectedMode: PlayMode = 'vs_komputer';
  private selectedPractice: PracticeVariant = 'biasa';
  private selectedTournamentStage = 1;
  private lastBannerRendered: string | null = null;
  private selectedArena: ArenaId = 'kampung';
  private activeMenuBtnId = 'menu-play';
  private arenaThumbCache = new Map<ArenaId, string>();
  private practicePosterCache = new Map<PracticeVariant, string>();
  private playPosterCache = new Map<'vs_komputer' | 'vs_tournament' | 'vs_online', string>();
  private opponentPortraitCache = new Map<number, string>();
  private preloadedImages = new Map<string, HTMLImageElement>();
  private tournamentMapBgUrl: string | null = null;
  private collectionOpenToken = 0;
  private dailyModalShownOnBoot = false;
  private onlineCtrl = new OnlineMatchController();
  private onlineMatchSummary: MatchEndSummary | null = null;
  private localRematchRequested = false;
  private remoteRematchRequested = false;
  private rematchSecondsLeft = 0;
  private pendingRematchArenaId: ArenaId | null = null;
  private rematchIntervalId: number | null = null;
  private menuNoticeTimerId: number | null = null;
  private sceneSnapshotCapture: (() => HTMLCanvasElement | null) | null = null;
  private onlineUserCount = 1;
  private siteVisitCount = 1;

  private menuEl!: HTMLElement;
  private hudEl!: HTMLElement;
  private modalEl!: HTMLElement;

  private turnCardEl!: HTMLElement;
  private phaseBadgeEl!: HTMLElement;
  private scoreboardEl!: HTMLElement;
  private bannerEl!: HTMLElement;
  private powerTrackEl!: HTMLElement;
  private powerFillEl!: HTMLElement;
  private powerTextEl!: HTMLElement;
  private oppTurnPillEl!: HTMLElement;
  private toxicPillEl!: HTMLElement;
  private controlsHintEl!: HTMLElement;
  private ctrlPadEl!: HTMLElement;
  private shotLowBtnEl!: HTMLButtonElement;
  private shotLobBtnEl!: HTMLButtonElement;
  private aimCancelBtnEl!: HTMLButtonElement;
  private handBtnEl!: HTMLButtonElement;
  private handBtnIconEl!: HTMLElement;
  private handBtnLabelEl!: HTMLElement;
  private handEditBtnEl!: HTMLButtonElement;
  private handBarEl!: HTMLElement;
  private jambanBtnEl!: HTMLButtonElement;
  private jumpOverlapBtnEl!: HTMLButtonElement;
  private handSaveBtnEl!: HTMLButtonElement;
  private handRemoveBarBtnEl!: HTMLButtonElement;
  private menimbangLambungBtnEl!: HTMLButtonElement;
  private menimbangLambungTextEl!: HTMLElement;
  private menimbangMeterWrapEl!: HTMLElement;
  private menimbangMeterNeedleEl!: HTMLElement;
  private onlineChatDockEl!: HTMLElement;
  private onlineChatPickerEl!: HTMLElement;
  private onlineChatBtnEl!: HTMLButtonElement;
  private onlineStickerStageEl!: HTMLElement;
  private lastStickerSentAt = 0;
  private lastScoreHtml = '';

  constructor(
    root: HTMLElement,
    game: GameStateManager,
    camera: CameraController,
    audio: AudioManager
  ) {
    this.root = root;
    this.game = game;
    this.camera = camera;
    this.audio = audio;

    this.buildShell();
    this.onlineCtrl.subscribeOnlineCount((count) => {
      this.onlineUserCount = count;
      this.updateOnlineUserCountUI();
    });
    this.registerWebsiteVisit();
    this.renderMainMenu();
    if (typeof window !== 'undefined') {
      const handleLeave = () => this.onlineCtrl.notifyAppClosing();
      window.addEventListener('pagehide', handleLeave);
      window.addEventListener('beforeunload', handleLeave);
      window.addEventListener('pageshow', (ev) => {
        if (ev.persisted) {
          this.onlineCtrl.resumePresenceAfterRestore();
        }
      });
    }
  }

  public isFullscreenModalOpen(): boolean {
    return (
      !this.modalEl.classList.contains('hidden') &&
      Boolean(this.modalEl.querySelector('.modal-card'))
    );
  }

  private registerWebsiteVisit(): void {
    const STORAGE_KEY = 'ceper_global_visits_cache_v1';
    try {
      const cached = Number(window.localStorage?.getItem(STORAGE_KEY) ?? '0');
      this.siteVisitCount =
        Number.isFinite(cached) && cached > 0 ? Math.floor(cached) : 1;
    } catch {
      this.siteVisitCount = 1;
    }

    if (typeof fetch !== 'function' || typeof window === 'undefined') return;

    const host = window.location.hostname;
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);

    const applyGlobalCount = (rawCount: number) => {
      if (!Number.isFinite(rawCount) || rawCount <= 0) return;
      this.siteVisitCount = Math.floor(rawCount);
      try {
        window.localStorage?.setItem(STORAGE_KEY, String(this.siteVisitCount));
      } catch {
        // Ignore storage restrictions
      }
      this.updateSiteVisitCountUI();
    };

    if (isLocalHost) {
      void fetch('/__ceper_visit', { method: 'POST' })
        .then((res) =>
          res.ok && res.headers.get('content-type')?.includes('application/json')
            ? res.json()
            : null
        )
        .then((data: { count?: number } | null) => {
          if (data && typeof data.count === 'number') {
            applyGlobalCount(data.count);
          }
        })
        .catch(() => {
          // Keep cached count offline
        });
      return;
    }

    // Shared global atomic visit counter across all visitors (Vercel / static hosting)
    void fetch('https://abacus.jasoncameron.dev/hit/ceperlegends-my/players')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { value?: number } | null) => {
        if (data && typeof data.value === 'number') {
          applyGlobalCount(data.value);
        }
      })
      .catch(() => {
        // Keep last known cached global count if offline
      });
  }

  private renderGoldCoinSvg(sizePx = 20): string {
    return `<svg class="gold-coin-svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="16" cy="16" r="14.5" fill="#f59e0b" stroke="#78350f" stroke-width="1.8"/>
      <circle cx="16" cy="15.4" r="12.5" fill="#facc15"/>
      <circle cx="16" cy="15.6" r="9.6" fill="#eab308" stroke="#92400e" stroke-width="1.4"/>
      <path d="M8.5 9.2C11.2 6.5 15.8 5.8 19.6 7" stroke="#fef9c3" stroke-width="1.8" stroke-linecap="round"/>
      <polygon points="16,9.4 18,13.4 22.4,14 19.2,17.1 20,21.5 16,19.4 12,21.5 12.8,17.1 9.6,14 14,13.4" fill="#fef08a" stroke="#92400e" stroke-width="1" stroke-linejoin="round"/>
    </svg>`;
  }

  private updateSiteVisitCountUI(): void {
    const visitEl = this.menuEl?.querySelector('#menu-visit-num');
    if (visitEl) visitEl.textContent = String(this.siteVisitCount);
  }

  private updateOnlineUserCountUI(): void {
    const menuNum = this.menuEl?.querySelector('#menu-online-num');
    if (menuNum) menuNum.textContent = String(this.onlineUserCount);
    const playNum = this.modalEl?.querySelector('#play-online-num');
    if (playNum) playNum.textContent = String(this.onlineUserCount);
  }

  public setPlayModePosters(
    posters: Partial<Record<'vs_komputer' | 'vs_tournament' | 'vs_online', string>>
  ): void {
    (Object.keys(posters) as Array<'vs_komputer' | 'vs_tournament' | 'vs_online'>).forEach((k) => {
      const url = posters[k];
      if (url) {
        this.playPosterCache.set(k, url);
      }
    });
  }

  public setPracticePosters(
    posters: Partial<Record<PracticeVariant, string>>
  ): void {
    (Object.keys(posters) as PracticeVariant[]).forEach((k) => {
      const url = posters[k];
      if (url) {
        this.practicePosterCache.set(k, url);
      }
    });
  }

  public setSceneSnapshotCapture(fn: () => HTMLCanvasElement | null): void {
    this.sceneSnapshotCapture = fn;
  }

  public setArenaPosters(
    posters: Partial<Record<ArenaId, string>>
  ): void {
    (Object.keys(posters) as ArenaId[]).forEach((k) => {
      const url = posters[k];
      if (url) {
        this.arenaThumbCache.set(k, url);
      }
    });
  }

  private preloadImageAsset(url: string): Promise<void> {
    if (typeof Image === 'undefined') return Promise.resolve();
    const existing = this.preloadedImages.get(url);
    if (existing?.complete && existing.naturalWidth > 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      this.preloadedImages.set(url, img);
      const finish = () => {
        if (typeof img.decode === 'function') {
          void img.decode().catch(() => { }).finally(resolve);
        } else {
          resolve();
        }
      };
      img.addEventListener('load', finish, { once: true });
      img.addEventListener('error', () => resolve(), { once: true });
      img.src = url;
    });
  }

  /**
   * Fast startup warm-up for mobile: warms equipped skin and fires non-blocking preloads
   * for core character/matchmaking artwork so Play Mode, Online & VS screens open smoothly.
   */
  public preloadEssentialAssets(): void {
    getCapTextures(getCapSkin(this.game.progress.selectedSkinId));
    void this.preloadImageAsset('/assets/player-avatar.png?v=5');
    void this.preloadImageAsset('/assets/modes/bot-character.png');
    void this.preloadImageAsset('/assets/modes/online-character.png');
  }

  /**
   * Gradually preloads and decodes all UI images, collection thumbnails, arena previews,
   * and practice posters during idle menu frames without stalling boot or active gameplay.
   */
  public async preloadAssetsInBackground(canProceed: () => boolean): Promise<void> {
    const waitIdleTurn = (delayMs = 55) =>
      new Promise<void>((resolve) => {
        window.setTimeout(() => resolve(), delayMs);
      });

    const waitWhileBusy = async () => {
      while (!canProceed()) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
      }
    };

    // 1. Prioritize lightweight UI artwork first, deferring the 1.1 MB tournament map last
    const priorityImages = [
      '/assets/player-avatar.png?v=5',
      '/assets/modes/online-character.png',
      '/assets/modes/bot-character.png',
      '/assets/parchment-note.png',
      ...TOURNAMENT_STAGES.map((st) => this.renderOpponentPortrait(st.stage)),
      this.renderTournamentMapArtwork(),
    ];
    for (const url of priorityImages) {
      await waitWhileBusy();
      await this.preloadImageAsset(url);
      await waitIdleTurn(80);
    }

    // 2. Warm play-mode, arena, and practice posters
    for (const playId of ['vs_komputer', 'vs_tournament', 'vs_online'] as const) {
      await waitWhileBusy();
      this.renderPlayModePoster(playId);
      await waitIdleTurn();
    }

    for (const arena of ARENAS) {
      await waitWhileBusy();
      await this.preloadImageAsset(this.renderArenaThumbnail(arena.id));
      await waitIdleTurn(50);
    }

    for (const variant of ['biasa', 'jamban', 'dekat', 'jauh', 'menimbang'] as PracticeVariant[]) {
      await waitWhileBusy();
      this.renderPracticePoster(variant);
      await waitIdleTurn();
    }

    // 3. Warm remaining collection 5-cap thumbnails
    const allCapSkins = Array.from(
      new Map(
        CAP_SKINS.flatMap((skin) => getCollectionSetSkins(skin.id)).map((s) => [s.id, s])
      ).values()
    );
    for (let i = 0; i < allCapSkins.length; i += 2) {
      await waitWhileBusy();
      getCapThumbnailUrl(allCapSkins[i]);
      if (i + 1 < allCapSkins.length) {
        getCapThumbnailUrl(allCapSkins[i + 1]);
      }
      await waitIdleTurn(65);
    }
  }

  /**
   * Progressively preloads all collection 5-cap thumbnails, arena previews, and practice posters
   * in lightweight animation-frame chunks so opening menus causes zero frame drops.
   */
  public async preloadAssets(
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    const allCapSkins = Array.from(
      new Map(
        CAP_SKINS.flatMap((skin) => getCollectionSetSkins(skin.id)).map((s) => [s.id, s])
      ).values()
    );
    const playIds: Array<'vs_komputer' | 'vs_tournament' | 'vs_online'> = [
      'vs_komputer',
      'vs_tournament',
      'vs_online',
    ];
    const practiceIds: PracticeVariant[] = ['biasa', 'jamban', 'dekat', 'jauh', 'menimbang'];
    const total =
      allCapSkins.length + ARENAS.length + practiceIds.length + playIds.length + TOURNAMENT_STAGES.length + 1;
    let completed = 0;

    await preloadCapThumbnails(
      allCapSkins,
      (done) => {
        completed = done;
        onProgress?.(completed, total);
      },
      6
    );

    const yieldFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    for (const arena of ARENAS) {
      await this.preloadImageAsset(this.renderArenaThumbnail(arena.id));
      completed++;
      onProgress?.(completed, total);
    }

    for (const variant of practiceIds) {
      this.renderPracticePoster(variant);
      completed++;
      onProgress?.(completed, total);
      await yieldFrame();
    }

    for (const playId of playIds) {
      this.renderPlayModePoster(playId);
      completed++;
      onProgress?.(completed, total);
      await yieldFrame();
    }

    await Promise.all([
      this.preloadImageAsset('/assets/modes/bot-character.png'),
      this.preloadImageAsset('/assets/modes/online-character.png'),
      this.preloadImageAsset('/assets/player-avatar.png?v=5'),
      this.preloadImageAsset('/assets/parchment-note.png'),
    ]);

    await preloadOnlineGraffitiArtwork();

    const mapUrl = this.renderTournamentMapArtwork();
    await this.preloadImageAsset(mapUrl);
    completed++;
    onProgress?.(completed, total);
    await yieldFrame();

    for (const st of TOURNAMENT_STAGES) {
      const url = this.renderOpponentPortrait(st.stage);
      await this.preloadImageAsset(url);
      completed++;
      onProgress?.(completed, total);
      await yieldFrame();
    }
  }

  private buildShell(): void {
    this.root.innerHTML = `
      <div id="menu-layer" class="menu-screen interactive"></div>
      <div id="hud-layer" class="hud hidden">
        <div class="hud-top">
          <div id="hud-turn-card" class="hud-turn-trad interactive">
            <div id="hud-phase-badge" class="trad-phase-title">MENEMBAK</div>
            <div class="trad-ornament-line"><span>◆</span></div>
          </div>

          <div id="hud-scoreboard" class="hud-score-trad scoreboard"></div>

          <div class="hud-actions interactive">
            <button id="btn-hud-music" class="btn-hud btn-hud-icon ${this.audio.musicEnabled ? '' : 'muted'}" title="${this.audio.musicEnabled ? 'Tutup Muzik Latar' : 'Buka Muzik Latar'}" aria-label="Muzik Latar">
              ${this.getHudMusicIconSvg(this.audio.musicEnabled)}
            </button>
            <button id="btn-reset-cam" class="btn-hud btn-hud-icon" title="Kamera Asal (R)" aria-label="Kamera Asal">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 4.5h6l1.5 2H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h3.5L9 4.5z" fill="currentColor" fill-opacity="0.16"/>
                <circle cx="12" cy="13" r="3.2"/>
              </svg>
            </button>
            <button id="btn-pause" class="btn-hud btn-hud-icon" title="Jeda (Esc)" aria-label="Jeda">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/>
                <rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/>
              </svg>
            </button>
          </div>
        </div>

        <div id="hud-banner" class="hud-banner hidden"></div>

        <div id="online-chat-dock" class="online-chat-dock interactive hidden">
          <div id="online-chat-picker" class="online-chat-picker hidden" role="menu" aria-label="Pilih Pelekat Sembang">
            <button type="button" class="online-sticker-opt is-rose" data-sticker="noob" title="Noob">
              <span class="sticker-opt-emoji">😜</span>
              <span class="sticker-opt-text">NOOB</span>
            </button>
            <button type="button" class="online-sticker-opt is-emerald" data-sticker="good_job" title="Good Job!">
              <span class="sticker-opt-emoji">👍</span>
              <span class="sticker-opt-text">GOOD JOB!</span>
            </button>
            <button type="button" class="online-sticker-opt is-amber" data-sticker="power" title="Power!">
              <span class="sticker-opt-emoji">⚡</span>
              <span class="sticker-opt-text">POWER!</span>
            </button>
            <button type="button" class="online-sticker-opt is-sky" data-sticker="nice_try" title="Nice Try">
              <span class="sticker-opt-emoji">👏</span>
              <span class="sticker-opt-text">NICE TRY</span>
            </button>
            <button type="button" class="online-sticker-opt is-blue is-emoji-only" data-sticker="cry" title="Nangis">
              <span class="sticker-opt-emoji">😭</span>
            </button>
            <button type="button" class="online-sticker-opt is-pink is-emoji-only" data-sticker="love" title="Suka">
              <span class="sticker-opt-emoji">😍</span>
            </button>
          </div>
          <button id="btn-online-chat" class="btn-hud btn-hud-icon online-chat-btn" type="button" title="Sembang Pelekat" aria-label="Sembang Pelekat">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M4 6.5C4 5.1 5.1 4 6.5 4H17.5C18.9 4 20 5.1 20 6.5V14.2C20 15.6 18.9 16.7 17.5 16.7H9.6L5.2 20.4C4.7 20.8 4 20.4 4 19.8V6.5Z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"/>
              <circle cx="9" cy="10.4" r="1.25" fill="currentColor"/>
              <circle cx="12" cy="10.4" r="1.25" fill="currentColor"/>
              <circle cx="15" cy="10.4" r="1.25" fill="currentColor"/>
            </svg>
          </button>
        </div>
        <div id="online-sticker-stage" class="online-sticker-stage" aria-live="polite"></div>

        <button id="btn-lompat-tindih" class="btn-lompat-float interactive hidden" title="Tekan untuk lompat ceper yang bertindih" aria-label="Lompat Ceper">
          <span class="lompat-finger">👆</span>
        </button>

        <button id="btn-susun-jamban" class="btn-jamban-float interactive hidden" title="Tekan untuk susun Jamban" aria-label="Susun Jamban">
          <span class="jamban-icon">🪵</span>
          <span class="jamban-text">Susun Jamban</span>
          <span class="lompat-finger" style="font-size:1.25rem;">👆</span>
        </button>

        <div id="menimbang-meter-wrap" class="menimbang-meter-wrap hidden">
          <div class="menimbang-meter-labels">
            <span>TINGGI</span>
            <span class="meter-green-lbl">ZON HIJAU • RENDAH</span>
            <span>TINGGI</span>
          </div>
          <div class="menimbang-meter-track">
            <div class="menimbang-meter-green"></div>
            <div id="menimbang-meter-needle" class="menimbang-meter-needle"></div>
          </div>
        </div>

        <button id="btn-menimbang-lambung" class="btn-lambung-float interactive hidden" title="Tekan untuk mula/henti meter lambungan" aria-label="Lambung Ceper">
          <span class="lambung-icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 19V5"/>
              <path d="M6.5 10.5L12 5l5.5 5.5"/>
            </svg>
          </span>
          <span id="btn-menimbang-lambung-text" class="lambung-text">LAMBUNG</span>
        </button>

        <div id="hand-placement-bar" class="hand-bar-trad interactive hidden">
          <div class="hand-bar-btns">
            <button id="btn-hand-rot-l" class="btn-hud" title="Pusing Kiri (Q)">⟲ Q</button>
            <button id="btn-hand-rot-r" class="btn-hud" title="Pusing Kanan (E)">⟳ E</button>
            <button id="btn-hand-save" class="btn-hud btn-hud-cyan hidden">✓ Simpan</button>
            <button id="btn-hand-remove-bar" class="btn-hud btn-hud-rose hidden">🗑 Angkat</button>
            <button id="btn-hand-cancel" class="btn-hud">✕ Batal</button>
          </div>
        </div>

        <div class="hud-bottom">
          <div id="hud-ctrl-pad" class="ctrl-pad interactive hud-ctrl-hidden">
            <button id="btn-shot-lambung" class="ctrl-btn ctrl-btn-lob" title="Tembak Songket">
              <span class="ctrl-icon">
                <svg width="24" height="22" viewBox="0 0 26 22" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <ellipse cx="6.2" cy="17.2" rx="4.2" ry="1.8" fill="currentColor" fill-opacity="0.35"/>
                  <path d="M5.5 13.8 C7.5 3.5, 16.5 2.5, 20.5 9.8"/>
                  <path d="M16.5 9.2 L20.8 10.6 L21.8 6.2"/>
                  <ellipse cx="14.5" cy="17.4" rx="3.2" ry="1.4" stroke-dasharray="1.8 1.5" stroke-width="1.6"/>
                </svg>
              </span>
              <span class="ctrl-label">Songket</span>
            </button>
            <button id="btn-hand-guide" class="ctrl-btn ctrl-btn-hand" title="Letak Tangan Penghadang">
              <span id="hand-btn-icon" class="ctrl-icon">🖐</span>
              <span id="hand-btn-label" class="ctrl-label">Tangan</span>
            </button>
            <button id="btn-hand-edit" class="ctrl-btn ctrl-btn-hand-edit hidden" title="Edit Kedudukan & Sudut Tangan">
              <span class="ctrl-icon">✏️</span>
              <span class="ctrl-label">Edit</span>
            </button>
            <button id="btn-shot-bawah" class="ctrl-btn ctrl-btn-low active-low" title="Tembak Rata Bawah">
              <span class="ctrl-icon">➔</span>
              <span class="ctrl-label">Bawah</span>
            </button>
          </div>

          <div class="power-hud" style="margin:0 auto;">
            <div id="hud-opp-turn-pill" class="hud-opp-turn-pill hidden">⏳ GILIRAN LAWAN</div>
            <div id="hud-toxic-pill" class="hud-toxic-pill hidden">☣ CEPER TOKSIK AKTIF • ELAK LENDIR HIJAU!</div>
            <div id="hud-power-track" class="power-bar-track hidden">
              <div id="hud-power-fill" class="power-bar-fill"></div>
            </div>
            <div id="hud-power-text" style="font-size:0.84rem;font-weight:700;">Tarik ke belakang untuk jentik</div>
            <div id="hud-controls-hint" class="controls-hint hidden">Seret Kiri/Kanan/Atas: Pusing Kamera • Tarik ke Belakang: Kawal &amp; Jentik Ceper • R: Kamera Asal</div>
          </div>

          <div class="aim-cancel-slot">
            <button id="btn-aim-cancel" type="button" class="ctrl-btn ctrl-btn-cancel interactive hidden" title="Bawa kursor ke sini dan lepas untuk batal tembak">
              <span class="ctrl-icon">✕</span>
              <span class="ctrl-label">Batal</span>
            </button>
          </div>
        </div>
      </div>
      <div id="modal-layer" class="modal-backdrop interactive hidden"></div>
    `;

    this.menuEl = this.root.querySelector('#menu-layer')!;
    this.hudEl = this.root.querySelector('#hud-layer')!;
    this.modalEl = this.root.querySelector('#modal-layer')!;

    this.turnCardEl = this.root.querySelector('#hud-turn-card')!;
    this.phaseBadgeEl = this.root.querySelector('#hud-phase-badge')!;
    this.scoreboardEl = this.root.querySelector('#hud-scoreboard')!;
    this.bannerEl = this.root.querySelector('#hud-banner')!;
    this.powerTrackEl = this.root.querySelector('#hud-power-track')!;
    this.powerFillEl = this.root.querySelector('#hud-power-fill')!;
    this.powerTextEl = this.root.querySelector('#hud-power-text')!;
    this.oppTurnPillEl = this.root.querySelector('#hud-opp-turn-pill')!;
    this.toxicPillEl = this.root.querySelector('#hud-toxic-pill')!;
    this.controlsHintEl = this.root.querySelector('#hud-controls-hint')!;
    this.ctrlPadEl = this.root.querySelector('#hud-ctrl-pad')!;
    this.shotLowBtnEl = this.root.querySelector('#btn-shot-bawah')!;
    this.shotLobBtnEl = this.root.querySelector('#btn-shot-lambung')!;
    this.aimCancelBtnEl = this.root.querySelector('#btn-aim-cancel')!;
    this.game.setAimCancelZoneElement(this.aimCancelBtnEl);
    this.handBtnEl = this.root.querySelector('#btn-hand-guide')!;
    this.handBtnIconEl = this.root.querySelector('#hand-btn-icon')!;
    this.handBtnLabelEl = this.root.querySelector('#hand-btn-label')!;
    this.handEditBtnEl = this.root.querySelector('#btn-hand-edit')!;
    this.handBarEl = this.root.querySelector('#hand-placement-bar')!;
    this.jambanBtnEl = this.root.querySelector('#btn-susun-jamban')!;
    this.jumpOverlapBtnEl = this.root.querySelector('#btn-lompat-tindih')!;
    this.handSaveBtnEl = this.root.querySelector('#btn-hand-save')!;
    this.handRemoveBarBtnEl = this.root.querySelector('#btn-hand-remove-bar')!;
    this.menimbangLambungBtnEl = this.root.querySelector('#btn-menimbang-lambung')!;
    this.menimbangLambungTextEl = this.root.querySelector('#btn-menimbang-lambung-text')!;
    this.menimbangMeterWrapEl = this.root.querySelector('#menimbang-meter-wrap')!;
    this.menimbangMeterNeedleEl = this.root.querySelector('#menimbang-meter-needle')!;
    this.onlineChatDockEl = this.root.querySelector('#online-chat-dock')!;
    this.onlineChatPickerEl = this.root.querySelector('#online-chat-picker')!;
    this.onlineChatBtnEl = this.root.querySelector('#btn-online-chat')!;
    this.onlineStickerStageEl = this.root.querySelector('#online-sticker-stage')!;

    this.bindHudEvents();
  }

  private bindHudEvents(): void {
    this.shotLowBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.setElevation(0.04); // Tembak rata bawah (~2 deg)
    });
    this.shotLobBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.setElevation(0.4); // Tembak lambung (~23 deg)
    });

    this.root.querySelector('#btn-hud-music')!.addEventListener('click', () => {
      this.audio.toggleMusic();
      this.audio.playUiClick();
      this.syncMusicToggleButtons();
    });
    this.root.querySelector('#btn-pause')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.togglePause();
    });
    this.root.querySelector('#btn-reset-cam')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.camera.resetView();
    });

    this.onlineChatBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.playUiClick();
      this.onlineChatPickerEl.classList.toggle('hidden');
    });

    this.onlineChatPickerEl.querySelectorAll<HTMLButtonElement>('[data-sticker]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const stickerId = btn.getAttribute('data-sticker') as OnlineStickerId | null;
        if (!stickerId) return;
        this.sendOnlineSticker(stickerId);
      });
    });

    document.addEventListener('pointerdown', (e) => {
      if (
        !this.onlineChatPickerEl.classList.contains('hidden') &&
        !this.onlineChatDockEl.contains(e.target as Node)
      ) {
        this.onlineChatPickerEl.classList.add('hidden');
      }
    });

    this.jumpOverlapBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.jumpTwoOverlapNow();
    });
    this.jambanBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.arrangeJambanNow();
    });
    this.menimbangLambungBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.triggerMenimbangToss();
    });
    this.handBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.toggleHandPlacementMode();
    });
    this.handEditBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.editPlacedHand();
    });
    this.root.querySelector('#btn-hand-rot-l')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.rotateHand(-0.22);
    });
    this.root.querySelector('#btn-hand-rot-r')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.rotateHand(0.22);
    });
    this.handSaveBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.confirmHandEdit();
    });
    this.handRemoveBarBtnEl.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.removeHandBarrier();
    });
    this.root.querySelector('#btn-hand-cancel')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.game.cancelHandPlacement();
    });
  }

  private getHudMusicIconSvg(enabled: boolean, size = 18): string {
    if (enabled) {
      return `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11 5L6.5 9H3.5C2.9 9 2.5 9.4 2.5 10V14C2.5 14.6 2.9 15 3.5 15H6.5L11 19V5Z" fill="currentColor" fill-opacity="0.18"/>
          <path d="M15.4 8.6A5 5 0 0 1 15.4 15.4"/>
          <path d="M18.6 5.8A9 9 0 0 1 18.6 18.2"/>
        </svg>
      `;
    }
    return `
      <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M11 5L6.5 9H3.5C2.9 9 2.5 9.4 2.5 10V14C2.5 14.6 2.9 15 3.5 15H6.5L11 19V5Z" fill="currentColor" fill-opacity="0.12"/>
        <path d="M16 9.5L21 14.5" stroke="#fda4af"/>
        <path d="M21 9.5L16 14.5" stroke="#fda4af"/>
      </svg>
    `;
  }

  private syncMusicToggleButtons(): void {
    const enabled = this.audio.musicEnabled;
    const hudBtn = this.root.querySelector('#btn-hud-music') as HTMLButtonElement | null;
    if (hudBtn) {
      hudBtn.innerHTML = this.getHudMusicIconSvg(enabled);
      hudBtn.classList.toggle('muted', !enabled);
      hudBtn.title = enabled ? 'Tutup Muzik Latar' : 'Buka Muzik Latar';
    }
    const menuBtn = this.menuEl?.querySelector('#menu-music-toggle') as HTMLButtonElement | null;
    if (menuBtn) {
      menuBtn.innerHTML = this.getHudMusicIconSvg(enabled, 21);
      menuBtn.classList.toggle('muted', !enabled);
      menuBtn.title = enabled ? 'Tutup Muzik Latar' : 'Buka Muzik Latar';
    }
  }

  public renderMainMenu(): void {
    this.menuEl.classList.remove('hidden');
    this.hudEl.classList.add('hidden');
    this.modalEl.classList.add('hidden');

    const skin = getCapSkin(this.game.progress.selectedSkinId);
    const dailyState = this.game.getDailyRewardStatus();

    this.menuEl.innerHTML = `
      <div class="menu-topbar">
        <div class="menu-topbar-left">
          <button id="menu-music-toggle" class="btn-music-icon ${this.audio.musicEnabled ? '' : 'muted'}" title="${this.audio.musicEnabled ? 'Tutup Muzik Latar' : 'Buka Muzik Latar'}" aria-label="Muzik Latar">${this.getHudMusicIconSvg(this.audio.musicEnabled, 21)}</button>
          <button id="menu-daily-reward" class="btn-daily-topbar ${dailyState.canClaimToday ? 'has-claimable' : ''}" title="Ganjaran Harian" aria-label="Ganjaran Harian">
            <span class="daily-topbar-icon" aria-hidden="true">
              <svg width="36" height="36" viewBox="0 0 28 28" fill="none">
                <path d="M14 9.5C11.2 4.5 6.8 4.4 7 7.2C7.1 9.2 10.8 9.6 14 9.5Z" fill="#ef4444" stroke="#fde047" stroke-width="1.5" stroke-linejoin="round"/>
                <path d="M14 9.5C16.8 4.5 21.2 4.4 21 7.2C20.9 9.2 17.2 9.6 14 9.5Z" fill="#b91c1c" stroke="#fde047" stroke-width="1.5" stroke-linejoin="round"/>
                <rect x="4" y="10" width="20" height="5" rx="2" fill="#facc15" stroke="#451a03" stroke-width="1.6"/>
                <rect x="5.5" y="15" width="17" height="9.5" rx="2.2" fill="#dc2626" stroke="#451a03" stroke-width="1.6"/>
                <rect x="12" y="10" width="4" height="14.5" fill="#fde047" stroke="#78350f" stroke-width="1"/>
                <circle cx="14" cy="9.5" r="2" fill="#fde047" stroke="#78350f" stroke-width="1.2"/>
              </svg>
            </span>
            ${dailyState.canClaimToday ? '<span class="daily-alert-dot" aria-label="Boleh dituntut"></span>' : ''}
          </button>
          <button id="menu-redeem-code" class="btn-daily-topbar btn-redeem-topbar" title="Tebus Kod" aria-label="Tebus Kod">
            <span class="daily-topbar-icon" aria-hidden="true">
              <svg width="36" height="36" viewBox="0 0 32 32" fill="none">
                <path d="M5 9.5C5 8.1 6.1 7 7.5 7H24.5C25.9 7 27 8.1 27 9.5V12.7C25.4 13.1 24.4 14.4 24.4 16C24.4 17.6 25.4 18.9 27 19.3V22.5C27 23.9 25.9 25 24.5 25H7.5C6.1 25 5 23.9 5 22.5V19.3C6.6 18.9 7.6 17.6 7.6 16C7.6 14.4 6.6 13.1 5 12.7V9.5Z" fill="#8b5cf6" stroke="#451a03" stroke-width="1.9" stroke-linejoin="round"/>
                <path d="M7.5 9H24.5V11.8C22.8 12.6 22 14.2 22 16C22 17.8 22.8 19.4 24.5 20.2V23H7.5V20.2C9.2 19.4 10 17.8 10 16C10 14.2 9.2 12.6 7.5 11.8V9Z" fill="#facc15" stroke="#78350f" stroke-width="1.2"/>
                <path d="M16 11.8L17.2 14.3L20 14.7L18 16.6L18.5 19.4L16 18.1L13.5 19.4L14 16.6L12 14.7L14.8 14.3L16 11.8Z" fill="#fef08a" stroke="#92400e" stroke-width="1.1" stroke-linejoin="round"/>
              </svg>
            </span>
          </button>
        </div>
        <div class="stats-row">
          <div class="stat-item">
            <span class="stat-num gold" id="menu-coin-val">${this.renderGoldCoinSvg(20)} ${this.game.progress.coins}</span>
            <span class="stat-lbl">Syiling</span>
          </div>
          <div class="stat-item">
            <span class="stat-num">🏆 ${this.game.progress.wins}</span>
            <span class="stat-lbl">Menang</span>
          </div>
          <div class="stat-item">
            <span class="stat-num">🎯 ${this.game.progress.menimpangCount}</span>
            <span class="stat-lbl">Menimpang</span>
          </div>
        </div>
      </div>

      <div class="menu-hero">
        <h1 class="menu-title">CEPER<br/>LEGENDS</h1>
        <div class="menu-ornament">❖</div>
        <p class="menu-subtitle">
          Permainan tradisional tudung botol Malaysia. Jentik tepat ke sasaran dan menimbang untuk menang!
        </p>
        <div class="menu-nav">
          <div class="menu-play-row">
            <button id="menu-play" class="btn-trad btn-trad-primary ${this.activeMenuBtnId === 'menu-play' ? 'selected' : ''}">
              <span>▶ MULA BERMAIN</span>
            </button>
            <span class="menu-online-count" id="menu-online-count" title="Bilangan pemain sedang dalam talian">
              <span class="online-count-dot" aria-hidden="true"></span>
              <span id="menu-online-num">${this.onlineUserCount}</span> online
            </span>
          </div>
          <button id="menu-practice" class="btn-trad ${this.activeMenuBtnId === 'menu-practice' ? 'selected' : ''}">
            <span>🎯 LATIHAN</span>
          </button>
          <button id="menu-arena" class="btn-trad ${this.activeMenuBtnId === 'menu-arena' ? 'selected' : ''}">
            <span>🏞 PILIH ARENA</span>
          </button>
          <button id="menu-collection" class="btn-trad ${this.activeMenuBtnId === 'menu-collection' ? 'selected' : ''}">
            <span>🧢 KOLEKSI CEPER</span>
          </button>
          <div class="menu-settings-row">
            <button id="menu-settings" class="btn-trad ${this.activeMenuBtnId === 'menu-settings' ? 'selected' : ''}">
              <span>⚙ TETAPAN</span>
            </button>
            <button id="menu-share" class="btn-trad btn-trad-share" title="Kongsi Permainan" aria-label="Kongsi Permainan">
              <span class="share-icon-wrap" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M15 5l5 5-5 5"/>
                  <path d="M20 10H10.5A6.5 6.5 0 0 0 4 16.5V19"/>
                </svg>
              </span>
            </button>
          </div>
          <span class="menu-visit-count" id="menu-visit-count">
            <span id="menu-visit-num">${this.siteVisitCount}</span> players play
          </span>
        </div>
      </div>

      <div class="menu-footer">
        <span class="menu-credit">Design by <a href="https://arifuddinorzain.github.io" target="_blank" rel="noopener noreferrer" class="menu-credit-link">arif</a></span>
        <span>Ceper Pilihan: <strong style="color:#facc15;">${skin.name}</strong></span>
      </div>
    `;

    this.menuEl.querySelector('#menu-music-toggle')!.addEventListener('click', () => {
      this.audio.toggleMusic();
      this.audio.playUiClick();
      this.syncMusicToggleButtons();
    });
    this.menuEl.querySelector('#menu-daily-reward')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.openDailyRewardModal();
    });
    this.menuEl.querySelector('#menu-redeem-code')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.openRedeemCodeModal();
    });
    const setActiveMenu = (id: string) => {
      this.activeMenuBtnId = id;
      this.menuEl.querySelectorAll('.menu-nav .btn-trad').forEach((b) => {
        b.classList.toggle('selected', b.id === id);
      });
    };

    this.menuEl.querySelector('#menu-play')!.addEventListener('click', () => {
      this.audio.playUiClick();
      setActiveMenu('menu-play');
      this.openPlayModeDialog();
    });
    this.menuEl.querySelector('#menu-practice')!.addEventListener('click', () => {
      this.audio.playUiClick();
      setActiveMenu('menu-practice');
      this.openPracticeModeDialog();
    });
    this.menuEl.querySelector('#menu-arena')!.addEventListener('click', () => {
      this.audio.playUiClick();
      setActiveMenu('menu-arena');
      this.openArenaModal();
    });
    this.menuEl.querySelector('#menu-collection')!.addEventListener('click', () => {
      this.audio.playUiClick();
      setActiveMenu('menu-collection');
      this.openCollectionModal();
    });
    this.menuEl.querySelector('#menu-settings')!.addEventListener('click', () => {
      this.audio.playUiClick();
      setActiveMenu('menu-settings');
      this.openSettingsModal();
    });
    this.menuEl.querySelector('#menu-share')!.addEventListener('click', () => {
      this.audio.playUiClick();
      void this.shareGameLink();
    });
  }

  private async captureFrontMenuScreenshot(): Promise<{ blob: Blob; dataUrl: string } | null> {
    if (typeof document === 'undefined') return null;

    const w = 1280;
    const h = 720;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // 1. Capture live 3D Kampung scene from WebGL canvas
    const srcCanvas = this.sceneSnapshotCapture?.() ?? null;
    if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
      const scale = Math.max(w / srcCanvas.width, h / srcCanvas.height);
      const dw = srcCanvas.width * scale;
      const dh = srcCanvas.height * scale;
      const dx = (w - dw) * 0.5;
      const dy = (h - dh) * 0.5;
      ctx.drawImage(srcCanvas, dx, dy, dw, dh);
    } else {
      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, '#1e1018');
      bgGrad.addColorStop(0.5, '#7c341a');
      bgGrad.addColorStop(1, '#261108');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);
    }

    // 2. Match `.menu-screen` radial & left dark legibility overlay
    const vignette = ctx.createRadialGradient(w * 0.7, h * 0.45, 40, w * 0.55, h * 0.5, w * 0.78);
    vignette.addColorStop(0, 'rgba(15, 23, 42, 0.12)');
    vignette.addColorStop(0.65, 'rgba(9, 13, 22, 0.72)');
    vignette.addColorStop(1, 'rgba(9, 13, 22, 0.88)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);

    // Helper for rounded slanted menu buttons
    const drawMenuBtn = (
      x: number,
      y: number,
      bw: number,
      bh: number,
      label: string,
      primary = false
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.transform(1, 0, -0.18, 1, 0, 0);
      ctx.beginPath();
      ctx.roundRect(0, 0, bw, bh, 8);
      const grad = ctx.createLinearGradient(0, 0, bw, bh);
      if (primary) {
        grad.addColorStop(0, '#e11d48');
        grad.addColorStop(1, '#9f1239');
      } else {
        grad.addColorStop(0, 'rgba(54, 30, 12, 0.94)');
        grad.addColorStop(1, 'rgba(26, 14, 7, 0.96)');
      }
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = primary ? '#fde047' : 'rgba(217, 119, 6, 0.55)';
      ctx.lineWidth = primary ? 2 : 1.4;
      ctx.stroke();

      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 18px "Outfit", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText('◆', 16, bh * 0.5 + 1);

      ctx.fillStyle = primary ? '#ffffff' : '#fef3c7';
      ctx.font = '800 20px "Outfit", sans-serif';
      ctx.fillText(label, 42, bh * 0.5 + 1);
      ctx.restore();
    };

    // 3. Top-right stats bar
    ctx.save();
    ctx.textAlign = 'right';
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 8;
    const stats = [
      { val: `${this.game.progress.menimpangCount}`, lbl: 'MENIMPANG', x: w - 42, col: '#fef3c7', icon: '🎯' },
      { val: `${this.game.progress.wins}`, lbl: 'MENANG', x: w - 185, col: '#fef3c7', icon: '🏆' },
      { val: `${this.game.progress.coins}`, lbl: 'SYILING', x: w - 315, col: '#fde047', icon: '🪙' },
    ];
    for (const s of stats) {
      ctx.fillStyle = s.col;
      ctx.font = '800 24px "Outfit", sans-serif';
      ctx.fillText(`${s.icon} ${s.val}`, s.x, 50);
      ctx.fillStyle = 'rgba(254, 243, 199, 0.78)';
      ctx.font = '700 12px "Outfit", sans-serif';
      ctx.fillText(s.lbl, s.x, 70);
    }
    ctx.restore();

    // 4. Hero Title + Ornament + Subtitle
    ctx.save();
    const titleGrad = ctx.createLinearGradient(50, 95, 50, 225);
    titleGrad.addColorStop(0, '#fef9c3');
    titleGrad.addColorStop(0.5, '#fbbf24');
    titleGrad.addColorStop(1, '#d97706');
    ctx.fillStyle = titleGrad;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.font = '900 58px "Cinzel Decorative", Georgia, serif';
    ctx.fillText('CEPER', 48, 152);
    ctx.fillText('LEGENDS', 48, 214);
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(48, 238);
    ctx.lineTo(280, 238);
    ctx.stroke();
    ctx.fillStyle = '#fde047';
    ctx.font = '700 14px Georgia, serif';
    ctx.fillText('❖', 156, 242);

    ctx.fillStyle = 'rgba(254, 243, 199, 0.92)';
    ctx.font = '500 16px "Outfit", sans-serif';
    ctx.fillText('Permainan tradisional tudung botol Malaysia.', 48, 270);
    ctx.fillText('Jentik tepat ke sasaran dan menimpang untuk menang!', 48, 293);
    ctx.restore();

    // 5. Left navigation buttons preview
    drawMenuBtn(56, 326, 286, 48, '▶ MULA BERMAIN', true);
    drawMenuBtn(52, 388, 286, 46, '🎯 LATIHAN', false);
    drawMenuBtn(48, 448, 286, 46, '🏞 PILIH ARENA', false);
    drawMenuBtn(44, 508, 286, 46, '🧢 KOLEKSI CEPER', false);
    drawMenuBtn(40, 568, 230, 46, '⚙ TETAPAN', false);
    drawMenuBtn(278, 568, 54, 46, '↪', false);

    // 6. Footer credit + selected cap skin
    const skin = getCapSkin(this.game.progress.selectedSkinId);
    ctx.save();
    ctx.font = '600 15px "Outfit", sans-serif';
    ctx.fillStyle = 'rgba(254, 243, 199, 0.72)';
    ctx.fillText('Design by arif', 48, h - 28);
    ctx.textAlign = 'right';
    ctx.fillText(`Ceper Pilihan: ${skin.name}`, w - 42, h - 28);
    ctx.restore();

    const dataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/png');
    });
    if (!blob) return null;
    return { blob, dataUrl };
  }

  private async shareGameLink(): Promise<void> {
    const shareUrl = window.location.href;
    const shareTitle = 'Ceper Legends — Permainan Tradisional Malaysia 3D';
    const shareText = 'Jom main Ceper Legends 3D bersama kawan!';
    const shot = await this.captureFrontMenuScreenshot();
    const shareFile =
      shot && typeof File !== 'undefined'
        ? new File([shot.blob], 'ceper-legends-menu.png', { type: 'image/png' })
        : null;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      if (
        shareFile &&
        (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [shareFile] }))
      ) {
        try {
          await navigator.share({
            title: shareTitle,
            text: shareText,
            url: shareUrl,
            files: [shareFile],
          });
          trackGameEvent('share_game', { method: 'web_share_file' });
          return;
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') return;
          try {
            await navigator.share({
              title: shareTitle,
              text: `${shareText} ${shareUrl}`,
              files: [shareFile],
            });
            trackGameEvent('share_game', { method: 'web_share_file_text' });
            return;
          } catch (err2) {
            if ((err2 as { name?: string })?.name === 'AbortError') return;
          }
        }
      }
    }

    // Fallback (Desktop or browser without Web Share file attachment):
    // Copy URL cleanly and show the Share Modal with the captured screenshot + social media buttons
    try {
      await navigator.clipboard?.writeText(shareUrl);
    } catch {
      // Ignore clipboard permission denials
    }
    trackGameEvent('share_game', { method: 'share_modal' });
    this.openShareModal(shot, shareUrl, shareTitle, shareText);
  }

  private openShareModal(
    shot: { blob: Blob; dataUrl: string } | null,
    shareUrl: string,
    shareTitle: string,
    shareText: string
  ): void {
    const previewSrc = shot?.dataUrl ?? '/assets/share-menu.png';
    const encodedUrl = encodeURIComponent(shareUrl);
    const encodedMsg = encodeURIComponent(`${shareText} ${shareUrl}`);
    const encodedTextOnly = encodeURIComponent(shareText);
    const canNativeTextShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-narrow share-modal-card">
        <div class="modal-header practice-modal-header">
          <div style="width:42px;"></div>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">KONGSI PERMAINAN</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>
        <div class="modal-body share-modal-body">
          <div class="share-preview-frame">
            <img id="share-preview-img" class="share-preview-img" src="${previewSrc}" alt="Pratonton Menu Depan Ceper Legends" />
          </div>
          <p class="share-preview-note" id="share-status-text">Tangkapan skrin menu depan siap dikongsi bersama pautan permainan!</p>

          <div class="share-social-grid">
            ${
              canNativeTextShare
                ? `<button id="share-btn-native" class="share-social-btn is-native" type="button">Kongsi Terus</button>`
                : ''
            }
            <a class="share-social-btn is-wa" href="https://wa.me/?text=${encodedMsg}" target="_blank" rel="noopener noreferrer" data-social="whatsapp">WhatsApp</a>
            <a class="share-social-btn is-tg" href="https://t.me/share/url?url=${encodedUrl}&text=${encodedTextOnly}" target="_blank" rel="noopener noreferrer" data-social="telegram">Telegram</a>
            <a class="share-social-btn is-fb" href="https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}" target="_blank" rel="noopener noreferrer" data-social="facebook">Facebook</a>
            <a class="share-social-btn is-x" href="https://twitter.com/intent/tweet?text=${encodedTextOnly}&url=${encodedUrl}" target="_blank" rel="noopener noreferrer" data-social="x">X / Twitter</a>
          </div>

          <div class="share-utility-row">
            <button id="share-copy-img" class="btn-trad" type="button">🖼 Salin Gambar</button>
            <button id="share-download-img" class="btn-trad" type="button">⬇ Muat Turun</button>
            <button id="share-copy-link" class="btn-trad btn-trad-primary" type="button">🔗 Salin Pautan</button>
          </div>
        </div>
      </div>
    `;

    const statusEl = this.modalEl.querySelector('#share-status-text') as HTMLElement;
    const copyScreenshotToClipboard = async (): Promise<boolean> => {
      if (
        !shot?.blob ||
        typeof ClipboardItem === 'undefined' ||
        typeof navigator === 'undefined' ||
        !navigator.clipboard?.write
      ) {
        return false;
      }
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': shot.blob })]);
        return true;
      } catch {
        return false;
      }
    };

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
    });

    this.modalEl.querySelector('#share-btn-native')?.addEventListener('click', async () => {
      this.audio.playUiClick();
      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
      } catch {
        // Ignore user abort
      }
    });

    this.modalEl.querySelectorAll('[data-social]').forEach((el) => {
      el.addEventListener('click', async () => {
        this.audio.playUiClick();
        const copiedImg = await copyScreenshotToClipboard();
        if (copiedImg && statusEl.isConnected) {
          statusEl.textContent =
            'Gambar menu depan juga disalin ke papan keratan — tampal (Ctrl+V / Paste) terus dalam mesej!';
        }
      });
    });

    this.modalEl.querySelector('#share-copy-img')!.addEventListener('click', async () => {
      this.audio.playUiClick();
      const ok = await copyScreenshotToClipboard();
      statusEl.textContent = ok
        ? '✓ Gambar screenshot menu depan berjaya disalin!'
        : 'Pelayar tidak menyokong salinan gambar terus. Sila guna butang Muat Turun.';
    });

    this.modalEl.querySelector('#share-download-img')!.addEventListener('click', () => {
      this.audio.playUiClick();
      const a = document.createElement('a');
      a.href = previewSrc;
      a.download = 'ceper-legends-menu.png';
      a.click();
      statusEl.textContent = '✓ Gambar screenshot menu depan dimuat turun!';
    });

    this.modalEl.querySelector('#share-copy-link')!.addEventListener('click', async () => {
      this.audio.playUiClick();
      try {
        await navigator.clipboard?.writeText(shareUrl);
        statusEl.textContent = '✓ Pautan permainan disalin ke papan keratan!';
      } catch {
        statusEl.textContent = 'Sila salin pautan dari bar alamat pelayar anda.';
      }
    });
  }

  private renderPlayModePoster(kind: 'vs_komputer' | 'vs_tournament' | 'vs_online'): string {
    const cached = this.playPosterCache.get(kind);
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 330;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;

    if (kind === 'vs_tournament') {
      // Stage Road backdrop wrapping Tournament card ("macam stage road")
      const meadow = ctx.createLinearGradient(0, 0, 0, h);
      meadow.addColorStop(0, '#3e9222');
      meadow.addColorStop(0.5, '#64b535');
      meadow.addColorStop(1, '#43841f');
      ctx.fillStyle = meadow;
      ctx.fillRect(0, 0, w, h);

      // Sunlit rolling terraced hills
      for (const [hx, hy, rx, ry, col] of [
        [26, h * 0.84, 74, 96, '#36751a'],
        [w - 20, h * 0.66, 72, 92, '#347119'],
        [22, h * 0.36, 74, 86, '#397b1c'],
        [w - 18, h * 0.16, 70, 82, '#316a18'],
      ] as Array<[number, number, number, number, string]>) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.ellipse(hx, hy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(217, 249, 157, 0.32)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // Sparkling blue river across upper ridge
      const drawStream = (lw: number, stroke: string) => {
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.strokeStyle = stroke;
        ctx.beginPath();
        ctx.moveTo(-16, h * 0.25);
        ctx.bezierCurveTo(w * 0.32, h * 0.28, w * 0.68, h * 0.36, w + 16, h * 0.33);
        ctx.stroke();
      };
      drawStream(32, '#0284c7');
      drawStream(20, '#38bdf8');
      drawStream(7, 'rgba(224, 242, 254, 0.68)');

      // Winding S-curve stage road bottom -> top
      const roadPts = [
        { x: w * 0.68, y: h * 0.89 },
        { x: w * 0.34, y: h * 0.68 },
        { x: w * 0.66, y: h * 0.47 },
        { x: w * 0.4, y: h * 0.26 },
        { x: w * 0.56, y: h * 0.11 },
      ];
      const traceStageRoad = () => {
        ctx.beginPath();
        ctx.moveTo(roadPts[0].x, h + 16);
        ctx.lineTo(roadPts[0].x, roadPts[0].y);
        for (let i = 0; i < roadPts.length - 1; i++) {
          const a = roadPts[i];
          const b = roadPts[i + 1];
          const midY = (a.y + b.y) * 0.5;
          ctx.bezierCurveTo(a.x, midY, b.x, midY, b.x, b.y);
        }
        ctx.lineTo(roadPts[roadPts.length - 1].x, -16);
      };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      traceStageRoad();
      ctx.lineWidth = 34;
      ctx.strokeStyle = '#7c4a1e';
      ctx.stroke();
      traceStageRoad();
      ctx.lineWidth = 26;
      ctx.strokeStyle = '#d99e58';
      ctx.stroke();
      traceStageRoad();
      ctx.lineWidth = 12;
      ctx.strokeStyle = '#f1c788';
      ctx.stroke();

      // River stepping stones
      for (const [ox, oy] of [
        [w * 0.47, h * 0.33],
        [w * 0.51, h * 0.31],
      ]) {
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath();
        ctx.ellipse(ox, oy, 7, 4.5, -0.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Lush rounded kampung trees
      for (const [tx, ty, tr] of [
        [w * 0.16, h * 0.53, 18],
        [w * 0.85, h * 0.65, 20],
        [w * 0.84, h * 0.23, 17],
        [w * 0.16, h * 0.13, 19],
      ]) {
        ctx.fillStyle = '#1b5e20';
        ctx.beginPath();
        ctx.arc(tx, ty, tr, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#4caf50';
        ctx.beginPath();
        ctx.arc(tx - 2, ty - 3, tr * 0.66, 0, Math.PI * 2);
        ctx.fill();
      }

      // Stage node pins & mini ceper along the road
      const labels = ['1', '2', '3', '4', '👑'];
      roadPts.forEach((pt, idx) => {
        ctx.fillStyle = 'rgba(0,0,0,0.34)';
        ctx.beginPath();
        ctx.ellipse(pt.x + 2, pt.y + 4, 15, 9, 0, 0, Math.PI * 2);
        ctx.fill();

        const isActive = idx === 1;
        const isFinal = idx === roadPts.length - 1;
        ctx.fillStyle = isActive ? '#f97316' : isFinal ? '#eab308' : '#16a34a';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isFinal ? 16 : 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = isActive || isFinal ? '#fef08a' : '#451a03';
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 12px Space Grotesk, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labels[idx], pt.x, pt.y + 0.5);
      });

      // Mini bottle caps flanking bottom road start
      this.drawPosterCap(ctx, w * 0.25, h * 0.87, 15, 8, '#2563eb', '#1e3a8a', true);
      this.drawPosterCap(ctx, w * 0.42, h * 0.91, 14, 7.5, '#dc2626', '#7f1d1d');

      const url = canvas.toDataURL('image/webp', 0.88);
      this.playPosterCache.set(kind, url);
      return url;
    }

    const horizonY = 122;

    // 1. Atmospheric sky & horizon backdrop
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 10);
    if (kind === 'vs_komputer') {
      sky.addColorStop(0, '#09192e');
      sky.addColorStop(0.55, '#0e7490');
      sky.addColorStop(1, '#bae6fd');
    } else {
      sky.addColorStop(0, '#1e1b4b');
      sky.addColorStop(0.6, '#4338ca');
      sky.addColorStop(1, '#a5b4fc');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, horizonY + 10);

    // Subtle glowing tech/circuit grid lines for VS BOT
    if (kind === 'vs_komputer') {
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.16)';
      ctx.lineWidth = 1;
      for (let gx = 20; gx < w; gx += 28) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, horizonY);
        ctx.stroke();
      }
      for (let gy = 18; gy < horizonY; gy += 24) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }
      // Cyan halo glow behind robot
      const halo = ctx.createRadialGradient(w * 0.5, 68, 8, w * 0.5, 68, 82);
      halo.addColorStop(0, 'rgba(34, 211, 238, 0.45)');
      halo.addColorStop(1, 'rgba(34, 211, 238, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, horizonY + 8);
    } else {
      ctx.fillStyle = 'rgba(199, 210, 254, 0.72)';
      ctx.beginPath();
      ctx.arc(w * 0.72, 52, 19, 0, Math.PI * 2);
      ctx.fill();
    }

    // Kampung silhouettes & wooden fence
    ctx.fillStyle = 'rgba(20, 32, 48, 0.45)';
    ctx.beginPath();
    ctx.moveTo(0, horizonY + 2);
    ctx.lineTo(0, horizonY - 14);
    ctx.quadraticCurveTo(38, horizonY - 30, 72, horizonY - 10);
    ctx.quadraticCurveTo(130, horizonY - 22, 178, horizonY - 10);
    ctx.quadraticCurveTo(228, horizonY - 28, w, horizonY - 14);
    ctx.lineTo(w, horizonY + 2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = kind === 'vs_online' ? '#312e81' : '#334155';
    ctx.fillRect(8, horizonY - 10, w - 16, 3);
    for (let x = 24; x < w; x += 48) {
      ctx.fillRect(x, horizonY - 20, 6, 22);
    }

    // 2. Real procedural arena surface in perspective
    const arenaId: ArenaId = kind === 'vs_komputer' ? 'kampung' : 'simen';
    const groundTex = getGroundTextures(arenaId);
    const groundImg = groundTex.map.image as HTMLCanvasElement;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, w, h - horizonY);
    ctx.clip();
    const pat = ctx.createPattern(groundImg, 'repeat');
    if (pat) {
      ctx.save();
      ctx.translate(w * 0.5, horizonY);
      ctx.scale(0.38, 0.25);
      ctx.fillStyle = pat;
      ctx.fillRect(-w * 2, 0, w * 4, (h - horizonY) * 5);
      ctx.restore();
    }
    ctx.restore();

    // Arena boundary chalk circle with caps inside
    ctx.strokeStyle = kind === 'vs_online' ? '#93c5fd' : '#fef3c7';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.69, 114, 68, 0, 0, Math.PI * 2);
    ctx.stroke();

    if (kind === 'vs_komputer') {
      this.drawPosterCap(ctx, 96, 198, 18, 9.5, '#dc2626', '#7f1d1d');
      this.drawPosterCap(ctx, 186, 194, 19, 10, '#eab308', '#854d0e', true);
      this.drawPosterCap(ctx, 194, 246, 18, 9.5, '#0f766e', '#115e59');
      this.drawPosterCap(ctx, 84, 256, 21, 11, '#2563eb', '#1e3a8a', true);
      this.drawPosterCap(ctx, 138, 230, 18, 9.5, '#78350f', '#451a03');

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(96, 248);
      ctx.quadraticCurveTo(136, 212, 178, 200);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      // VS Online arena duel preview
      this.drawPosterCap(ctx, 88, 198, 18, 9.5, '#6d28d9', '#4c1d95', true);
      this.drawPosterCap(ctx, 192, 198, 18, 9.5, '#dc2626', '#7f1d1d', true);
      this.drawPosterCap(ctx, 140, 224, 19, 10, '#eab308', '#854d0e');
      this.drawPosterCap(ctx, 98, 260, 20, 10.5, '#0284c7', '#1e3a8a', true);
      this.drawPosterCap(ctx, 184, 260, 20, 10.5, '#059669', '#065f46');

      ctx.strokeStyle = '#818cf8';
      ctx.lineWidth = 2.8;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(106, 252);
      ctx.lineTo(184, 204);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const url = canvas.toDataURL('image/webp', 0.88);
    this.playPosterCache.set(kind, url);
    return url;
  }

  private openPlayModeDialog(): void {
    const cards: Array<{
      id: 'vs_komputer' | 'vs_tournament' | 'vs_online';
      icon: string;
      title: string;
      modeWord: string;
      themeClass: string;
      charImg: string;
      charAlt: string;
      comingSoon?: boolean;
    }> = [
        {
          id: 'vs_komputer',
          icon: '🤖',
          title: 'VS BOT',
          modeWord: 'BOT',
          themeClass: 'theme-dekat',
          charImg: '/assets/modes/bot-character.png',
          charAlt: 'Robot Bot',
        },
        {
          id: 'vs_tournament',
          icon: '🏆',
          title: 'VS TOURNAMENT',
          modeWord: 'TOURNAMENT',
          themeClass: 'theme-jamban',
          charImg: this.renderOpponentPortrait(2),
          charAlt: 'Along Dani',
        },
        {
          id: 'vs_online',
          icon: '🌐',
          title: 'VS ONLINE',
          modeWord: 'ONLINE',
          themeClass: 'theme-online',
          charImg: '/assets/modes/online-character.png',
          charAlt: 'Pencabar Online',
        },
      ];

    if (this.selectedMode === 'latihan') {
      this.selectedMode = 'vs_komputer';
    }

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-play">
        <div class="modal-header practice-modal-header">
          <div style="width:42px;"></div>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">MULA BERMAIN</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>

        <div class="modal-body">
          <div class="play-poster-grid">
            ${cards
        .map(
          (c) => `
              <button class="practice-poster-card ${c.themeClass} ${c.comingSoon ? 'is-coming-soon' : ''} ${this.selectedMode === c.id ? 'selected' : ''}" data-mode="${c.id}">
                <div class="practice-poster-banner play-modern-banner">
                  <div class="play-title-wrap">
                    <div class="play-title-row">
                      <span class="play-vs-chip">VS</span>
                      <span class="play-mode-word">${c.modeWord}</span>
                    </div>
                    <span class="play-title-fade-bar"></span>
                    ${c.id === 'vs_online'
              ? `<span class="play-online-count" id="play-online-count"><span class="online-count-dot" aria-hidden="true"></span><span id="play-online-num">${this.onlineUserCount}</span> online</span>`
              : ''
            }
                  </div>
                </div>
                <div class="practice-poster-art">
                  <img class="practice-poster-bg" src="${this.renderPlayModePoster(c.id)}" alt="${c.title}" />
                  <img class="play-card-character" src="${c.charImg}" alt="${c.charAlt}" />
                  ${c.comingSoon
              ? '<span class="coming-soon-pill">⏳ AKAN DATANG</span>'
              : ''
            }
                </div>
              </button>`
        )
        .join('')}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:18px;gap:12px;flex-wrap:wrap;">
            <span style="font-size:0.86rem;color:#e7d7b8;">Arena: <strong style="color:#facc15;">${getArena(this.selectedArena).name}</strong></span>
            <button id="modal-start" class="btn-trad btn-trad-primary" style="padding:11px 24px;">▶ Mulakan</button>
          </div>
        </div>
      </div>
    `;

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
    });
    const modeCards = Array.from(this.modalEl.querySelectorAll('[data-mode]'));
    modeCards.forEach((el) => {
      el.addEventListener('click', () => {
        const mode = el.getAttribute('data-mode')!;
        this.audio.playUiClick();
        this.selectedMode = mode as PlayMode;
        modeCards.forEach((cardEl) => {
          cardEl.classList.toggle('selected', cardEl.getAttribute('data-mode') === this.selectedMode);
        });
      });
    });
    this.modalEl.querySelector('#modal-start')!.addEventListener('click', () => {
      this.audio.playUiClick();
      if (this.selectedMode === 'latihan') this.selectedMode = 'vs_komputer';
      if (this.selectedMode === 'vs_tournament') {
        this.openTournamentMapModal();
        return;
      }
      if (this.selectedMode === 'vs_online') {
        this.openOnlineLobbyModal();
        return;
      }
      this.launchGame();
    });
  }

  private isDefaultOnlineName(raw: string): boolean {
    const clean = raw.trim().toLowerCase();
    return (
      clean.length === 0 ||
      clean === 'pemain' ||
      clean === 'juara ceper' ||
      clean === 'juara c' ||
      clean === 'juara' ||
      clean === 'player' ||
      clean === 'you'
    );
  }

  private getSavedPlayerName(): string {
    try {
      const n = localStorage.getItem('ceper_player_name');
      if (n && n.trim().length > 0) return n.trim().slice(0, 7);
    } catch {
      // Ignore
    }
    return 'Pemain';
  }

  private savePlayerName(name: string): string {
    const clean = name.trim().slice(0, 7) || 'Pemain';
    try {
      localStorage.setItem('ceper_player_name', clean);
    } catch {
      // Ignore
    }
    return clean;
  }

  private openOnlineLobbyModal(): void {
    this.onlineCtrl.cancelSearch();
    this.onlineCtrl.warmupCloud();
    const savedName = this.getSavedPlayerName();

    const leafClusterSvg = `
      <svg viewBox="0 0 64 56" width="54" height="48" fill="none" aria-hidden="true">
        <path d="M8 46 C14 26, 30 14, 54 10 C48 28, 34 42, 8 46 Z" fill="#4d7c0f" stroke="#1e2d06" stroke-width="2.2" stroke-linejoin="round"/>
        <path d="M12 43 C24 31, 38 20, 50 13" stroke="#a3e635" stroke-opacity="0.7" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M16 48 C28 34, 46 32, 60 36 C48 48, 32 52, 16 48 Z" fill="#65a30d" stroke="#1e2d06" stroke-width="2.2" stroke-linejoin="round"/>
        <path d="M19 46 C32 42, 46 39, 57 37" stroke="#bef264" stroke-opacity="0.75" stroke-width="1.3" stroke-linecap="round"/>
        <path d="M4 34 C4 18, 14 8, 28 4 C28 18, 20 30, 4 34 Z" fill="#3f6212" stroke="#1e2d06" stroke-width="2" stroke-linejoin="round"/>
      </svg>`;

    const agedWoodWearSvg = `
      <svg class="online-wood-wear" viewBox="0 0 360 400" preserveAspectRatio="none" aria-hidden="true">
        <!-- Hairline splits & notches on outer aged timber frame -->
        <path d="M18 0 L22 11 L16 14" stroke="#231005" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M312 400 L306 388 L314 385" stroke="#231005" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M0 142 L10 146 L5 151" stroke="#231005" stroke-width="2" fill="none" stroke-linecap="round"/>
        <path d="M360 256 L349 261 L355 266" stroke="#231005" stroke-width="2" fill="none" stroke-linecap="round"/>
        <!-- Rusty corner nails -->
        <circle cx="15" cy="16" r="4" fill="#3a2010" stroke="#180b03" stroke-width="1.2"/>
        <circle cx="345" cy="16" r="4" fill="#3a2010" stroke="#180b03" stroke-width="1.2"/>
        <circle cx="15" cy="384" r="4" fill="#3a2010" stroke="#180b03" stroke-width="1.2"/>
        <circle cx="345" cy="384" r="4" fill="#3a2010" stroke="#180b03" stroke-width="1.2"/>
      </svg>`;

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-play online-lobby-card">
        <div class="modal-header practice-modal-header">
          <button id="online-back" class="btn-hud btn-hud-icon" title="Kembali" aria-label="Kembali">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M15 19L8 12L15 5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">ONLINE</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>

        <div class="modal-body online-lobby-body">
          <div class="online-profile-bar">
            <div class="online-name-wrap">
              <label id="online-player-tag" class="online-player-tag is-wood-chip" for="online-name-input" title="Tukar nama pemain (maks 7 huruf)">
                <span class="online-tag-icon" aria-hidden="true">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <circle cx="12" cy="8" r="4.2" fill="#fde047" stroke="#261206" stroke-width="1.4"/>
                    <path d="M4.5 20C4.5 16.2 7.9 13.8 12 13.8C16.1 13.8 19.5 16.2 19.5 20" fill="#fde047" stroke="#261206" stroke-width="1.4" stroke-linecap="round"/>
                  </svg>
                </span>
                <input id="online-name-input" class="online-name-inline" type="text" maxlength="7" value="${savedName}" placeholder="Nama" />
                <span class="online-edit-pen" aria-hidden="true">✎</span>
              </label>
              <span id="online-name-warn" class="online-name-warn hidden">⚠ Sila tukar nama dahulu</span>
            </div>
            <div class="online-arena-chip is-wood-chip" title="Peta dipilih secara rawak dan disegerakkan untuk kedua-dua pemain">
              <span class="online-arena-icon" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M3 19L9.5 7.5L14.5 14.5L17.5 10.5L21 19H3Z" fill="#fde047" stroke="#261206" stroke-width="1.4" stroke-linejoin="round"/>
                </svg>
              </span>
              <strong>Arena Rawak</strong>
            </div>
          </div>

          <div class="online-lobby-grid">
            <!-- Card 1: Quick Online 1v1 (Aged Carved Wood Board) -->
            <div class="online-mode-panel is-1v1 is-wood-board">
              <div class="online-wood-plank">
                <h3 class="online-card-title is-cyan">ONLINE 1v1</h3>
              </div>
              ${agedWoodWearSvg}
              <span class="online-wood-leaf is-tr">${leafClusterSvg}</span>
              <span class="online-wood-leaf is-bl">${leafClusterSvg}</span>

              <div class="online-wood-inner">
                <div class="online-card-glow is-cyan" aria-hidden="true"></div>
                <img class="online-card-hero-img" src="/assets/modes/online-character.png" alt="Pencabar 1v1" />
                <div class="online-card-heading">
                  <span id="online-1v1-sub" class="online-card-sub">3 Pusingan • Padanan Pantas</span>
                </div>
                <div class="online-panel-actions">
                  <button id="btn-online-1v1" class="btn-trad btn-trad-primary online-clean-btn">▶ Cari Lawan</button>
                  <button id="btn-online-cancel-1v1" class="btn-trad online-clean-btn hidden">✕ Batal</button>
                </div>
              </div>
            </div>

            <!-- Card 2: VS Friends (Aged Carved Wood Board) -->
            <div class="online-mode-panel is-friends is-wood-board">
              <div class="online-wood-plank">
                <h3 class="online-card-title is-gold">VS FRIENDS</h3>
              </div>
              ${agedWoodWearSvg}
              <span class="online-wood-leaf is-tr">${leafClusterSvg}</span>
              <span class="online-wood-leaf is-bl">${leafClusterSvg}</span>

              <div class="online-wood-inner">
                <div class="online-card-glow is-gold" aria-hidden="true"></div>
                <div class="online-friends-duel" aria-hidden="true">
                  <img class="online-duel-mini is-left" src="/assets/player-avatar.png?v=4" alt="" />
                  <span class="online-duel-vs">VS</span>
                  <img class="online-duel-mini is-right" src="/assets/modes/online-character.png" alt="" />
                </div>
                <div class="online-card-heading">
                  <span class="online-card-sub">Main Dengan Kod Party</span>
                </div>

                <div class="online-friends-block">
                  <button id="btn-online-create" class="btn-trad online-clean-btn">🏠 Cipta Kod Party</button>
                  <div id="online-created-bar" class="online-created-bar hidden">
                    <div class="online-created-left">
                      <span class="online-pulse-dot" aria-hidden="true"></span>
                      <strong id="online-created-code" class="online-code-inline-val">------</strong>
                    </div>
                    <button id="btn-online-copy" class="online-copy-icon-btn" type="button" title="Salin Kod" aria-label="Salin Kod">
                      <svg class="copy-ico-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <rect x="9" y="9" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="2.2"/>
                        <path d="M6 15H5.2C4.0 15 3 14.0 3 12.8V5.2C3 4.0 4.0 3 5.2 3H12.8C14.0 3 15 4.0 15 5.2V6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
                      </svg>
                    </button>
                  </div>
                  <div id="online-wait-line" class="online-wait-line hidden">
                    <span id="online-host-status">Menunggu kawan...</span>
                  </div>
                </div>

                <div class="online-join-row">
                  <input
                    id="online-code-input"
                    class="online-input online-code-input"
                    type="text"
                    maxlength="8"
                    placeholder="MASUK KOD"
                    autocomplete="off"
                  />
                  <button id="btn-online-join" class="btn-trad btn-trad-primary online-clean-btn online-join-btn" type="button">Masuk</button>
                </div>
                <div id="online-friends-msg" class="online-msg hidden"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const playerTagEl = this.modalEl.querySelector('#online-player-tag') as HTMLElement;
    const nameWarnEl = this.modalEl.querySelector('#online-name-warn') as HTMLElement;
    const nameInput = this.modalEl.querySelector('#online-name-input') as HTMLInputElement;

    const refreshNameValidation = () => {
      const invalid = this.isDefaultOnlineName(nameInput.value);
      playerTagEl.classList.toggle('is-name-invalid', invalid);
      nameWarnEl.classList.toggle('hidden', !invalid);
      return !invalid;
    };

    const requireCustomName = (): boolean => {
      if (refreshNameValidation()) return true;
      this.audio.playKnockout(false);
      playerTagEl.classList.remove('is-shake');
      void playerTagEl.offsetWidth;
      playerTagEl.classList.add('is-shake');
      nameInput.focus();
      nameInput.select();
      return false;
    };

    refreshNameValidation();
    nameInput.addEventListener('input', () => {
      if (nameInput.value.length > 7) {
        nameInput.value = nameInput.value.slice(0, 7);
      }
      if (refreshNameValidation()) {
        this.savePlayerName(nameInput.value);
      }
    });
    const btn1v1 = this.modalEl.querySelector('#btn-online-1v1') as HTMLButtonElement;
    const btnCancel1v1 = this.modalEl.querySelector('#btn-online-cancel-1v1') as HTMLButtonElement;
    const sub1v1El = this.modalEl.querySelector('#online-1v1-sub') as HTMLElement;
    let searchTimerId: number | null = null;
    let searchRemainingSec = 5;

    const clearSearchTimer = () => {
      if (searchTimerId !== null) {
        window.clearInterval(searchTimerId);
        searchTimerId = null;
      }
      searchRemainingSec = 5;
    };

    const setSearching1v1 = (searching: boolean) => {
      clearSearchTimer();
      btn1v1.classList.toggle('hidden', searching);
      btnCancel1v1.classList.toggle('hidden', !searching);
      sub1v1El.classList.toggle('is-searching', searching);
      if (searching) {
        searchRemainingSec = 5;
        sub1v1El.innerHTML = `<span class="online-pulse-dot" aria-hidden="true"></span> Mencari lawan.. <span id="online-1v1-secs">${searchRemainingSec}s</span>`;
        searchTimerId = window.setInterval(() => {
          if (!sub1v1El.isConnected) {
            clearSearchTimer();
            return;
          }
          searchRemainingSec = Math.max(0, searchRemainingSec - 1);
          const secEl = sub1v1El.querySelector('#online-1v1-secs');
          if (secEl) secEl.textContent = `${searchRemainingSec}s`;
          if (searchRemainingSec <= 0 && searchTimerId !== null) {
            window.clearInterval(searchTimerId);
            searchTimerId = null;
          }
        }, 1000);
      } else {
        sub1v1El.textContent = '3 Pusingan • Padanan Pantas';
      }
    };
    const btnCreate = this.modalEl.querySelector('#btn-online-create') as HTMLButtonElement;
    const createdBar = this.modalEl.querySelector('#online-created-bar') as HTMLElement;
    const createdCodeEl = this.modalEl.querySelector('#online-created-code') as HTMLElement;
    const waitLineEl = this.modalEl.querySelector('#online-wait-line') as HTMLElement;
    const hostStatusEl = this.modalEl.querySelector('#online-host-status') as HTMLElement;
    const btnCopy = this.modalEl.querySelector('#btn-online-copy') as HTMLButtonElement;
    const codeInput = this.modalEl.querySelector('#online-code-input') as HTMLInputElement;
    const btnJoin = this.modalEl.querySelector('#btn-online-join') as HTMLButtonElement;
    const friendsMsgEl = this.modalEl.querySelector('#online-friends-msg') as HTMLElement;

    const showFriendsMsg = (text: string, isErr = false) => {
      friendsMsgEl.textContent = text;
      friendsMsgEl.classList.remove('hidden', 'is-err', 'is-ok');
      friendsMsgEl.classList.add(isErr ? 'is-err' : 'is-ok');
    };

    const onMatchedSession = (session: OnlineMatchSession) => {
      clearSearchTimer();
      this.audio.playMenimpangSuccess();
      this.selectedMode = 'vs_online';
      this.game.setOnlineSession(session, (pkt) => this.onlineCtrl.sendPacket(pkt));
      this.onlineCtrl.onPacket((pkt) => {
        this.handleOnlineControlPacket(pkt);
        this.game.handleOnlinePacket(pkt);
      });
      this.showOnlineVsIntro(session);
    };

    this.modalEl.querySelector('#online-back')!.addEventListener('click', () => {
      clearSearchTimer();
      this.audio.playUiClick();
      this.onlineCtrl.cancelSearch();
      this.openPlayModeDialog();
    });

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      clearSearchTimer();
      this.audio.playUiClick();
      this.onlineCtrl.cancelSearch();
      this.modalEl.classList.add('hidden');
    });

    btn1v1.addEventListener('click', () => {
      if (!requireCustomName()) return;
      this.audio.playUiClick();
      const playerName = this.savePlayerName(nameInput.value);
      const bestOnlineSkinId = getHighestValueOwnedSkinId(
        this.game.progress.unlockedSkins,
        this.game.progress.selectedSkinId
      );
      setSearching1v1(true);
      this.onlineCtrl.startQuickMatch1v1(
        playerName,
        pickRandomOnlineArenaId(),
        bestOnlineSkinId,
        {
          onMatched: onMatchedSession,
          onError: (msg) => {
            setSearching1v1(false);
            showFriendsMsg(msg, true);
          },
        }
      );
    });

    btnCancel1v1.addEventListener('click', () => {
      this.audio.playUiClick();
      this.onlineCtrl.cancelSearch();
      setSearching1v1(false);
    });

    btnCreate.addEventListener('click', () => {
      if (!requireCustomName()) return;
      this.audio.playUiClick();
      const playerName = this.savePlayerName(nameInput.value);
      const bestOnlineSkinId = getHighestValueOwnedSkinId(
        this.game.progress.unlockedSkins,
        this.game.progress.selectedSkinId
      );
      setSearching1v1(false);
      friendsMsgEl.classList.add('hidden');
      btnCreate.disabled = true;
      btnCreate.textContent = '⏳ Membuka party...';

      this.onlineCtrl.createFriendRoom(
        playerName,
        pickRandomOnlineArenaId(),
        bestOnlineSkinId,
        {
          onRoomCreated: (code) => {
            btnCreate.disabled = false;
            btnCreate.textContent = '🏠 Cipta Kod Party';
            createdCodeEl.textContent = code;
            btnCreate.classList.add('hidden');
            createdBar.classList.remove('hidden');
            waitLineEl.classList.remove('hidden');
          },
          onMatched: onMatchedSession,
          onError: (msg) => {
            btnCreate.disabled = false;
            btnCreate.textContent = '🏠 Cipta Kod Party';
            showFriendsMsg(msg, true);
          },
        }
      );
    });

    const copyIconSvg = `
      <svg class="copy-ico-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="9" y="9" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="2.2"/>
        <path d="M6 15H5.2C4.0 15 3 14.0 3 12.8V5.2C3 4.0 4.0 3 5.2 3H12.8C14.0 3 15 4.0 15 5.2V6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    const checkIconSvg = `
      <svg class="copy-ico-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M5 13L9.5 17.5L19 7" stroke="#4ade80" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;

    const triggerCopyCode = () => {
      this.audio.playUiClick();
      const code = createdCodeEl.textContent?.trim() ?? '';
      if (!code || code === '------') return;
      navigator.clipboard?.writeText(code).catch(() => { });
      btnCopy.innerHTML = checkIconSvg;
      btnCopy.classList.add('is-copied');
      hostStatusEl.textContent = 'Kod disalin! Menunggu kawan...';
      window.setTimeout(() => {
        if (btnCopy.isConnected) {
          btnCopy.innerHTML = copyIconSvg;
          btnCopy.classList.remove('is-copied');
        }
        if (hostStatusEl.isConnected) {
          hostStatusEl.textContent = 'Menunggu kawan...';
        }
      }, 1500);
    };

    createdBar.addEventListener('click', triggerCopyCode);
    btnCopy.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerCopyCode();
    });

    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    });

    const triggerJoin = () => {
      if (!requireCustomName()) return;
      this.audio.playUiClick();
      const playerName = this.savePlayerName(nameInput.value);
      const bestOnlineSkinId = getHighestValueOwnedSkinId(
        this.game.progress.unlockedSkins,
        this.game.progress.selectedSkinId
      );
      friendsMsgEl.classList.add('hidden');
      showFriendsMsg('Menyambung ke party rakan...');
      this.onlineCtrl.joinFriendRoom(
        codeInput.value,
        playerName,
        bestOnlineSkinId,
        pickRandomOnlineArenaId(),
        {
          onMatched: onMatchedSession,
          onError: (msg) => showFriendsMsg(msg, true),
        }
      );
    };

    btnJoin.addEventListener('click', triggerJoin);
    codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') triggerJoin();
    });
  }

  private showOnlineVsIntro(session: OnlineMatchSession): void {
    const arena = getArena(session.arenaId);
    const localBestSkinId = getHighestValueOwnedSkinId(
      this.game.progress.unlockedSkins,
      this.game.progress.selectedSkinId
    );
    const preloadSkinId = pickMostExpensiveOnlineSkinId({
      role: session.role,
      localSkinId: session.playerSkinId ?? localBestSkinId,
      opponentSkinId: session.opponentSkinId,
    });
    this.showVsClashScreen({
      mode: 'vs_online',
      arenaId: session.arenaId,
      arenaName: arena.name,
      rounds: session.rounds,
      playerName: session.playerName,
      playerTag: '',
      oppTag: '',
      oppName: session.opponentName,
      oppImgUrl: '/assets/modes/online-character.png',
      preloadSkinId,
      onStartMatch: () => this.launchGame(),
    });
  }

  private renderTournamentMapArtwork(): string {
    if (this.tournamentMapBgUrl) return this.tournamentMapBgUrl;
    this.tournamentMapBgUrl = '/assets/tournament-map.png';
    return this.tournamentMapBgUrl;
  }

  /**
   * Returns the 3D Pixar-style waist-to-head portrait ("dari perut hingga ke kepala")
   * for each Tournament opponent.
   */
  private renderOpponentPortrait(stageNum: number): string {
    const clamped = Math.max(1, Math.min(TOURNAMENT_STAGES.length, Math.round(stageNum)));
    const cached = this.opponentPortraitCache.get(clamped);
    if (cached) return cached;

    const url = `/assets/opponents/stage-${clamped}.png`;
    this.opponentPortraitCache.set(clamped, url);
    return url;
  }

  private openTournamentMapModal(): void {
    const unlockedMax = Math.min(
      TOURNAMENT_STAGES.length,
      Math.max(1, this.game.progress.tournamentUnlockedStage || 1)
    );
    if (this.selectedTournamentStage > unlockedMax || this.selectedTournamentStage < 1) {
      this.selectedTournamentStage = unlockedMax;
    }

    const playerCapThumb = getCapThumbnailUrl(getCapSkin(this.game.progress.selectedSkinId));
    const bgUrl = this.renderTournamentMapArtwork();

    // Ensure parchment, arena thumbs, and opponent portraits are warm & decoded without blocking open
    void this.preloadImageAsset('/assets/parchment-note.png');
    for (const st of TOURNAMENT_STAGES) {
      void this.preloadImageAsset(this.renderOpponentPortrait(st.stage));
      void this.preloadImageAsset(this.renderArenaThumbnail(st.arenaId));
    }

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-tournament">
        <div class="modal-header practice-modal-header">
          <button id="tourn-back" class="btn-hud btn-hud-icon" title="Kembali" aria-label="Kembali">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M15 19L8 12L15 5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">PETA KEJOHANAN</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>

        <div class="modal-body tournament-layout">
          <div class="tournament-map-wrap">
            <div class="tournament-map-sheet">
              <img class="tournament-map-bg" src="${bgUrl}" alt="Peta Perjalanan Kejohanan Ceper" />
              <div class="tournament-map-patina" aria-hidden="true"></div>
              <div class="tourn-frontier-zone" aria-hidden="true">
                <div class="tourn-frontier-mist"></div>
                <svg class="tourn-frontier-barrier-svg" viewBox="0 0 600 54" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="wardGlow" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stop-color="#f97316" stop-opacity="0.15" />
                      <stop offset="30%" stop-color="#fde047" stop-opacity="0.92" />
                      <stop offset="50%" stop-color="#ffffff" stop-opacity="1" />
                      <stop offset="70%" stop-color="#fde047" stop-opacity="0.92" />
                      <stop offset="100%" stop-color="#f97316" stop-opacity="0.15" />
                    </linearGradient>
                    <linearGradient id="timberPost" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stop-color="#92400e" />
                      <stop offset="55%" stop-color="#451a03" />
                      <stop offset="100%" stop-color="#230c02" />
                    </linearGradient>
                  </defs>
                  <!-- Glowing magical barrier cord across top frontier -->
                  <path d="M 18 35 Q 300 47 582 35" fill="none" stroke="#f59e0b" stroke-width="5.5" stroke-opacity="0.32" />
                  <path d="M 18 35 Q 300 47 582 35" fill="none" stroke="url(#wardGlow)" stroke-width="2" />
                  <!-- Heavy dark-iron & bronze forged chain links -->
                  <path d="M 20 26 Q 160 44 300 40 Q 440 44 580 26" fill="none" stroke="#230e04" stroke-width="6.5" stroke-linecap="round" stroke-dasharray="10 5" />
                  <path d="M 20 26 Q 160 44 300 40 Q 440 44 580 26" fill="none" stroke="#d97706" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="7 8" />
                  <path d="M 20 39 Q 160 49 300 45 Q 440 49 580 39" fill="none" stroke="#1c0a02" stroke-width="5" stroke-linecap="round" stroke-dasharray="9 6" />
                  <path d="M 20 39 Q 160 49 300 45 Q 440 49 580 39" fill="none" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="5 10" />
                  <!-- Left carved wooden barrier post + lantern cap -->
                  <rect x="8" y="14" width="16" height="36" rx="4" fill="url(#timberPost)" stroke="#b45309" stroke-width="1.5" />
                  <circle cx="16" cy="12" r="6" fill="#fde047" stroke="#78350f" stroke-width="2" />
                  <circle cx="16" cy="12" r="10" fill="#fbbf24" fill-opacity="0.28" />
                  <!-- Right carved wooden barrier post + lantern cap -->
                  <rect x="576" y="14" width="16" height="36" rx="4" fill="url(#timberPost)" stroke="#b45309" stroke-width="1.5" />
                  <circle cx="584" cy="12" r="6" fill="#fde047" stroke="#78350f" stroke-width="2" />
                  <circle cx="584" cy="12" r="10" fill="#fbbf24" fill-opacity="0.28" />
                </svg>
              </div>
            </div>
            <button
              type="button"
              class="tourn-frontier-gate"
              id="tourn-frontier-gate"
              title="Wilayah Peta Baharu • Kemas Kini Akan Datang"
            >
              <span class="tourn-frontier-medallion" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                  <path d="M7 10V7.5a5 5 0 0 1 10 0V10" stroke="#fef08a" stroke-width="2.6" stroke-linecap="round" />
                  <rect x="4" y="10" width="16" height="11" rx="3" fill="#f59e0b" stroke="#451a03" stroke-width="1.8" />
                  <circle cx="12" cy="15" r="2" fill="#451a03" />
                  <path d="M12 16v2.5" stroke="#451a03" stroke-width="1.8" stroke-linecap="round" />
                </svg>
              </span>
              <span class="tourn-frontier-copy">
                <span class="tourn-frontier-title" id="tourn-frontier-text">◆ WILAYAH BAHARU ◆</span>
                <span class="tourn-frontier-sub" id="tourn-frontier-sub">AKAN DATANG</span>
              </span>
            </button>
            ${TOURNAMENT_STAGES.map((st) => {
      const stars = this.game.progress.tournamentStars[st.stage] ?? 0;
      const isUnlocked = st.stage <= unlockedMax;
      const isFrontier = st.stage === unlockedMax && stars === 0;
      const isSelected = st.stage === this.selectedTournamentStage;
      const isBoss = st.stage === TOURNAMENT_STAGES.length;
      const rewardIconHtml =
        stars === 0
          ? `<span class="story-reward-badge reward-${st.rewardType}" title="${this.getRewardTitle(st.rewardType, st.rewardCoins)}">${this.renderRewardBadgeSvg(st.rewardType)}</span>`
          : '';
      const starsHtml =
        stars > 0
          ? `<div class="story-stars">${[1, 2, 3]
            .map((n) => `<span class="${n <= stars ? 'lit' : ''}">★</span>`)
            .join('')}</div>`
          : '';
      const avatarHtml = isFrontier
        ? `<div class="story-player-badge" title="Kedudukan Semasa Anda">
                     <img src="${playerCapThumb}" alt="Anda" />
                   </div>`
        : '';

      return `
                <button
                  class="story-node ${isUnlocked ? 'unlocked' : 'locked'} ${stars > 0 ? 'cleared' : ''} ${isFrontier ? 'frontier' : ''} ${isBoss ? 'boss' : ''} ${isSelected ? 'selected' : ''}"
                  style="left:${st.xPct}%;top:${st.yPct}%;"
                  data-stage="${st.stage}"
                  title="Tahap ${st.stage}: ${st.name}"
                >
                  ${starsHtml}
                  ${rewardIconHtml}
                  ${avatarHtml}
                  <div class="story-hut">
                    <span class="story-roof">${isBoss ? '👑' : !isUnlocked ? '🔒' : ''}</span>
                    <span class="story-num">${isUnlocked ? st.stage : '🔒'}</span>
                  </div>
                </button>`;
    }).join('')}
          </div>

          <div class="tournament-detail-panel" id="tourn-detail-panel"></div>
        </div>
      </div>
    `;

    const panel = this.modalEl.querySelector('#tourn-detail-panel')!;
    panel.innerHTML = `
      <div class="tourn-badge-row">
        <span id="tourn-stage-pill" class="tourn-stage-pill"></span>
        <span id="tourn-stars-summary" class="tourn-stars-summary"></span>
      </div>
      <h3 id="tourn-stage-name" class="tourn-stage-name"></h3>

      <div class="tourn-arena-preview">
        <img id="tourn-arena-bg" class="tourn-arena-bg" src="" alt="" decoding="async" />
        <div class="tourn-arena-overlay"></div>
        <img id="tourn-opponent-portrait" class="tourn-opponent-portrait" src="" alt="" decoding="async" />
        <span id="tourn-arena-label" class="tourn-arena-label"></span>
      </div>

      <div class="tourn-paper-note">
        <img class="tourn-paper-bg" src="/assets/parchment-note.png" alt="" aria-hidden="true" decoding="async" />
        <div class="tourn-paper-pin" aria-hidden="true"></div>
        <div class="tourn-paper-rows">
          <div class="tourn-paper-row">
            <span class="tourn-paper-key">Lawan</span>
            <strong id="tourn-val-opponent" class="tourn-paper-val"></strong>
          </div>
          <div class="tourn-paper-row">
            <span class="tourn-paper-key">Pusingan</span>
            <strong id="tourn-val-rounds" class="tourn-paper-val"></strong>
          </div>
          <div class="tourn-paper-row">
            <span class="tourn-paper-key">Ganjaran</span>
            <strong id="tourn-val-reward" class="tourn-paper-val tourn-reward-label"></strong>
          </div>
          <div class="tourn-paper-row">
            <span class="tourn-paper-key">Kelebihan</span>
            <strong id="tourn-val-perk" class="tourn-paper-val"></strong>
          </div>
        </div>
      </div>

      <button id="tourn-start" class="btn-trad btn-trad-primary" style="width:100%;justify-content:center;margin-top:auto;">
        <span id="tourn-start-label"></span>
      </button>
    `;

    const stagePillEl = panel.querySelector('#tourn-stage-pill') as HTMLElement;
    const starsSummaryEl = panel.querySelector('#tourn-stars-summary') as HTMLElement;
    const stageNameEl = panel.querySelector('#tourn-stage-name') as HTMLElement;
    const arenaBgEl = panel.querySelector('#tourn-arena-bg') as HTMLImageElement;
    const oppPortraitEl = panel.querySelector('#tourn-opponent-portrait') as HTMLImageElement;
    const arenaLabelEl = panel.querySelector('#tourn-arena-label') as HTMLElement;
    const valOpponentEl = panel.querySelector('#tourn-val-opponent') as HTMLElement;
    const valRoundsEl = panel.querySelector('#tourn-val-rounds') as HTMLElement;
    const valRewardEl = panel.querySelector('#tourn-val-reward') as HTMLElement;
    const valPerkEl = panel.querySelector('#tourn-val-perk') as HTMLElement;
    const startBtnEl = panel.querySelector('#tourn-start') as HTMLButtonElement;
    const startLabelEl = panel.querySelector('#tourn-start-label') as HTMLElement;

    const updateStageDetail = () => {
      const stageCfg = getTournamentStage(this.selectedTournamentStage);
      const isStageUnlocked = stageCfg.stage <= unlockedMax;
      const stars = this.game.progress.tournamentStars[stageCfg.stage] ?? 0;
      const effectiveReward = getEffectiveTournamentRewardType(stageCfg, this.game.progress);
      const arena = getArena(stageCfg.arenaId);
      const arenaThumbUrl = this.renderArenaThumbnail(stageCfg.arenaId);
      const oppPortraitUrl = this.renderOpponentPortrait(stageCfg.stage);

      stagePillEl.textContent = `TAHAP ${stageCfg.stage} / ${TOURNAMENT_STAGES.length}`;
      starsSummaryEl.innerHTML = [1, 2, 3]
        .map((n) => `<span class="${n <= stars ? 'lit' : ''}">★</span>`)
        .join('');
      stageNameEl.textContent = stageCfg.name;

      if (arenaBgEl.getAttribute('src') !== arenaThumbUrl) {
        arenaBgEl.src = arenaThumbUrl;
      }
      arenaBgEl.alt = arena.name;

      if (oppPortraitEl.getAttribute('src') !== oppPortraitUrl) {
        oppPortraitEl.src = oppPortraitUrl;
      }
      oppPortraitEl.alt = stageCfg.opponentName;

      arenaLabelEl.textContent = `🏟 ${arena.name}`;
      valOpponentEl.textContent = stageCfg.opponentName;
      valRoundsEl.textContent = `${stageCfg.rounds} Pusingan`;
      valRewardEl.className = `tourn-paper-val tourn-reward-label reward-text-${effectiveReward}`;
      valRewardEl.innerHTML = this.getRewardDetailHtml(effectiveReward, stageCfg.rewardCoins);
      const stagePerks: Record<number, { label: string; cls: string }> = {
        2: { label: 'Bekas Juara', cls: 'is-champ-perk' },
        5: { label: 'Genius', cls: 'is-genius-perk' },
        8: { label: 'Lendir Hijau', cls: 'is-toxic-perk' },
      };
      const perk = stagePerks[stageCfg.stage] ?? { label: 'Tiada', cls: 'is-no-perk' };
      valPerkEl.className = `tourn-paper-val ${perk.cls}`;
      valPerkEl.textContent = perk.label;

      startBtnEl.classList.toggle('btn-trad-primary', isStageUnlocked);
      startBtnEl.classList.toggle('is-stage-locked', !isStageUnlocked);
      startBtnEl.disabled = !isStageUnlocked;
      startBtnEl.title = isStageUnlocked
        ? ''
        : `Habiskan Tahap ${stageCfg.stage - 1} dahulu untuk buka`;
      startLabelEl.textContent = isStageUnlocked
        ? `▶ Cabar Tahap ${stageCfg.stage}`
        : '🔒 Terkunci';
    };

    startBtnEl.addEventListener('click', () => {
      const stageCfg = getTournamentStage(this.selectedTournamentStage);
      if (stageCfg.stage > unlockedMax) {
        this.audio.playKnockout(false);
        return;
      }
      this.audio.playUiClick();
      this.selectedMode = 'vs_tournament';
      this.showTournamentVsIntro(stageCfg.stage);
    });

    updateStageDetail();

    this.modalEl.querySelector('#tourn-back')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.openPlayModeDialog();
    });
    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
    });

    const gateBtn = this.modalEl.querySelector('#tourn-frontier-gate') as HTMLButtonElement | null;
    gateBtn?.addEventListener('click', () => {
      this.audio.playKnockout(false);
      gateBtn.classList.remove('is-locked-shake');
      void gateBtn.offsetWidth;
      gateBtn.classList.add('is-locked-shake');
    });

    let activeNodeEl = this.modalEl.querySelector('[data-stage].selected') as HTMLElement | null;
    this.modalEl.querySelectorAll<HTMLElement>('[data-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const num = Number(btn.dataset.stage);
        if (this.selectedTournamentStage === num && activeNodeEl === btn) return;
        this.audio.playUiClick();
        this.selectedTournamentStage = num;
        activeNodeEl?.classList.remove('selected');
        btn.classList.add('selected');
        activeNodeEl = btn;
        updateStageDetail();
      });
    });
  }

  private drawPosterCap(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    fillColor: string,
    rimColor: string,
    highlight = false
  ): void {
    // Ground contact shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(cx + 3, cy + ry * 0.9, rx * 1.04, ry * 0.95, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crimped metal skirt
    ctx.fillStyle = rimColor;
    ctx.beginPath();
    ctx.ellipse(cx, cy + ry * 0.28, rx * 1.04, ry * 0.96, 0, 0, Math.PI * 2);
    ctx.fill();

    // Cap crown body
    const grad = ctx.createRadialGradient(cx - rx * 0.25, cy - ry * 0.25, rx * 0.1, cx, cy, rx);
    grad.addColorStop(0, '#ffffff55');
    grad.addColorStop(0.35, fillColor);
    grad.addColorStop(1, rimColor);
    ctx.fillStyle = fillColor;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = grad;
    ctx.fill();

    // Outer scalloped metallic rim
    ctx.strokeStyle = highlight ? '#fde047' : '#fef3c7';
    ctx.lineWidth = highlight ? 2.6 : 1.5;
    ctx.stroke();

    // Crisp inner ring motif
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.62, ry * 0.58, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  private renderPracticePoster(variant: PracticeVariant): string {
    const cached = this.practicePosterCache.get(variant);
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 350;
    const ctx = canvas.getContext('2d')!;
    const w = canvas.width;
    const h = canvas.height;
    const horizonY = 122;

    // 1. Atmospheric sky tuned per practice variant (keeping rich Nusantara mood)
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY + 12);
    if (variant === 'biasa') {
      sky.addColorStop(0, '#0369a1');
      sky.addColorStop(0.6, '#38bdf8');
      sky.addColorStop(1, '#fde68a');
    } else if (variant === 'jamban') {
      sky.addColorStop(0, '#78350f');
      sky.addColorStop(0.55, '#d97706');
      sky.addColorStop(1, '#fef08a');
    } else if (variant === 'dekat') {
      sky.addColorStop(0, '#115e59');
      sky.addColorStop(0.58, '#2dd4bf');
      sky.addColorStop(1, '#fef9c3');
    } else {
      sky.addColorStop(0, '#7f1d1d');
      sky.addColorStop(0.5, '#ea580c');
      sky.addColorStop(1, '#fde047');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, horizonY + 10);

    // Warm sun / halo
    ctx.fillStyle = 'rgba(255, 250, 215, 0.78)';
    ctx.beginPath();
    ctx.arc(variant === 'jauh' ? w * 0.52 : w * 0.76, 56, 20, 0, Math.PI * 2);
    ctx.fill();

    // Distant silhouette kampung trees / rooftops along horizon
    ctx.fillStyle =
      variant === 'jauh'
        ? 'rgba(88, 28, 12, 0.48)'
        : variant === 'dekat'
          ? 'rgba(15, 62, 52, 0.45)'
          : 'rgba(54, 42, 20, 0.42)';
    ctx.beginPath();
    ctx.moveTo(0, horizonY + 2);
    ctx.lineTo(0, horizonY - 18);
    ctx.quadraticCurveTo(32, horizonY - 38, 66, horizonY - 14);
    ctx.quadraticCurveTo(106, horizonY - 28, 146, horizonY - 10);
    ctx.quadraticCurveTo(205, horizonY - 32, 248, horizonY - 14);
    ctx.lineTo(w, horizonY - 22);
    ctx.lineTo(w, horizonY + 2);
    ctx.closePath();
    ctx.fill();

    // Traditional wooden kampung fence posts
    ctx.fillStyle = '#5c3818';
    ctx.fillRect(10, horizonY - 10, w - 20, 3);
    for (let x = 22; x < w; x += 48) {
      ctx.fillRect(x, horizonY - 20, 6, 22);
    }

    // 2. Ground texture in perspective
    const groundId: ArenaId =
      variant === 'dekat' ? 'sekolah' : variant === 'jauh' ? 'tanah_lapang' : 'kampung';
    const groundTex = getGroundTextures(groundId);
    const groundImg = groundTex.map.image as HTMLCanvasElement;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonY, w, h - horizonY);
    ctx.clip();
    const pat = ctx.createPattern(groundImg, 'repeat');
    if (pat) {
      ctx.save();
      ctx.translate(w * 0.5, horizonY);
      ctx.scale(0.38, 0.25);
      ctx.fillStyle = pat;
      ctx.fillRect(-w * 2, 0, w * 4, (h - horizonY) * 5);
      ctx.restore();
    }
    const haze = ctx.createLinearGradient(0, horizonY, 0, horizonY + 50);
    haze.addColorStop(0, variant === 'jauh' ? '#fed7aa' : '#fde68a');
    haze.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, horizonY, w, 50);
    ctx.restore();

    // Chalk arena ring
    ctx.strokeStyle = variant === 'dekat' ? '#f8fafc' : '#fef3c7';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.67, 114, 72, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 3. Variant-specific cap choreography & trajectory artwork
    if (variant === 'biasa') {
      // Classic 5 scattered caps with glowing shot arrow
      const caps: Array<[number, number, string, string, boolean]> = [
        [92, 198, '#dc2626', '#7f1d1d', false],
        [188, 194, '#eab308', '#854d0e', true],
        [204, 248, '#0f766e', '#115e59', false],
        [84, 266, '#2563eb', '#1e3a8a', true],
        [142, 232, '#78350f', '#451a03', false],
      ];
      caps.forEach(([x, y, c1, c2, hi]) => this.drawPosterCap(ctx, x, y, 19, 10, c1, c2, hi));

      // Shot arrow from blue shooter to gold target
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(96, 258);
      ctx.quadraticCurveTo(132, 218, 178, 200);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (variant === 'jamban') {
      // Iconic 5-cap Jamban pyramid: back cap, 2 middle bases + stacked top bridge, front shooter
      this.drawPosterCap(ctx, 140, 178, 17, 9, '#eab308', '#854d0e', true); // back target
      this.drawPosterCap(ctx, 118, 224, 20, 10.5, '#dc2626', '#7f1d1d'); // mid left
      this.drawPosterCap(ctx, 162, 224, 20, 10.5, '#0f766e', '#115e59'); // mid right
      this.drawPosterCap(ctx, 140, 211, 21, 11, '#78350f', '#451a03', true); // stacked top bridge!
      this.drawPosterCap(ctx, 140, 276, 22, 11.5, '#2563eb', '#1e3a8a', true); // front shooter

      // High Jamban Lambung arc jumping cleanly over the middle bridge
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(140, 266);
      ctx.quadraticCurveTo(192, 162, 144, 182);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (variant === 'dekat') {
      // Tight close cluster right in center for delicate control & Menimpang
      const rx = 22;
      const ry = 11.5;
      this.drawPosterCap(ctx, 134, 198, rx, ry, '#dc2626', '#7f1d1d');
      this.drawPosterCap(ctx, 168, 212, rx, ry, '#eab308', '#854d0e', true);
      this.drawPosterCap(ctx, 108, 228, rx, ry, '#0f766e', '#115e59');
      this.drawPosterCap(ctx, 152, 246, rx, ry, '#78350f', '#451a03');
      this.drawPosterCap(ctx, 116, 264, rx, ry, '#2563eb', '#1e3a8a', true);

      ctx.strokeStyle = '#2dd4bf';
      ctx.lineWidth = 2.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(124, 255);
      ctx.lineTo(160, 218);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (variant === 'menimbang') {
      // Open cupped palm catching tossed bottle caps mid-air
      ctx.fillStyle = '#e5aa84';
      ctx.strokeStyle = '#9a5b3c';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, 272, 62, 26, -0.05, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 2 resting in palm + 3 tossed caps arcing above
      this.drawPosterCap(ctx, 134, 260, 19, 10, '#2563eb', '#1e3a8a', true);
      this.drawPosterCap(ctx, 152, 248, 19, 10, '#dc2626', '#7f1d1d', true);
      this.drawPosterCap(ctx, 88, 178, 17, 9, '#eab308', '#854d0e', true);
      this.drawPosterCap(ctx, 150, 156, 17, 9, '#0f766e', '#115e59', true);
      this.drawPosterCap(ctx, 198, 192, 16, 8.5, '#ea580c', '#9a3412');

      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(140, 242);
      ctx.quadraticCurveTo(132, 190, 150, 166);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      // Wide-distance power flick across huge arena
      this.drawPosterCap(ctx, 206, 174, 15, 8, '#eab308', '#854d0e', true); // distant target
      this.drawPosterCap(ctx, 232, 198, 15, 8, '#0f766e', '#115e59');
      this.drawPosterCap(ctx, 56, 202, 16, 8.5, '#78350f', '#451a03');
      this.drawPosterCap(ctx, 158, 272, 19, 10, '#dc2626', '#7f1d1d');
      this.drawPosterCap(ctx, 74, 276, 21, 11, '#2563eb', '#1e3a8a', true); // near shooter

      // Long blazing sweep trail
      const trailGrad = ctx.createLinearGradient(74, 276, 206, 174);
      trailGrad.addColorStop(0, '#22d3ee');
      trailGrad.addColorStop(0.6, '#fde047');
      trailGrad.addColorStop(1, '#f97316');
      ctx.strokeStyle = trailGrad;
      ctx.lineWidth = 4;
      ctx.setLineDash([9, 5]);
      ctx.beginPath();
      ctx.moveTo(82, 268);
      ctx.quadraticCurveTo(132, 202, 198, 178);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Decorative tropical kampung grass leaves along bottom corners (nostalgic framing)
    const leafPositions = [
      [12, h, -0.45, 42],
      [26, h, -0.15, 34],
      [40, h, 0.2, 28],
      [w - 14, h, 0.42, 40],
      [w - 28, h, 0.14, 32],
    ];
    for (const [lx, ly, tilt, len] of leafPositions) {
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(tilt);
      ctx.fillStyle = variant === 'jauh' ? '#65a30d' : '#4d7c0f';
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.quadraticCurveTo(0, -len, 6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const url = canvas.toDataURL('image/webp', 0.88);
    this.practicePosterCache.set(variant, url);
    return url;
  }

  private openPracticeModeDialog(): void {
    const cards: Array<{
      id: PracticeVariant;
      prefixWord: string;
      modeWord: string;
      title: string;
      themeClass: string;
    }> = [
        { id: 'biasa', prefixWord: 'BERLATIH', modeWord: 'BIASA', title: 'BERLATIH BIASA', themeClass: 'theme-biasa' },
        { id: 'jamban', prefixWord: 'BERLATIH', modeWord: 'JAMBAN', title: 'BERLATIH JAMBAN', themeClass: 'theme-jamban' },
        { id: 'dekat', prefixWord: 'CEPER', modeWord: 'DEKAT', title: 'CEPER DEKAT', themeClass: 'theme-dekat' },
        { id: 'jauh', prefixWord: 'CEPER', modeWord: 'JAUH', title: 'CEPER JAUH', themeClass: 'theme-jauh' },
        { id: 'menimbang', prefixWord: '', modeWord: 'TIMBANG', title: 'TIMBANG', themeClass: 'theme-menimbang' },
      ];

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-practice">
        <div class="modal-header practice-modal-header">
          <div style="width:42px;"></div>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">MOD LATIHAN</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>

        <div class="modal-body">
          <div class="practice-poster-grid">
            ${cards
        .map(
          (c) => `
              <button class="practice-poster-card ${c.themeClass} ${this.selectedPractice === c.id ? 'selected' : ''}" data-practice="${c.id}">
                <div class="practice-poster-banner play-modern-banner">
                  <div class="play-title-wrap">
                    <div class="play-title-row">
                      ${c.prefixWord ? `<span class="play-vs-chip">${c.prefixWord}</span>` : ''}
                      <span class="play-mode-word">${c.modeWord}</span>
                    </div>
                    <span class="play-title-fade-bar"></span>
                  </div>
                </div>
                <div class="practice-poster-art">
                  <img src="${this.renderPracticePoster(c.id)}" alt="${c.title}" />
                </div>
              </button>`
        )
        .join('')}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:18px;gap:12px;flex-wrap:wrap;">
            <span style="font-size:0.86rem;color:#e7d7b8;">Arena: <strong style="color:#facc15;">${getArena(this.selectedArena).name}</strong></span>
            <button id="practice-start" class="btn-trad btn-trad-primary" style="padding:11px 24px;">▶ Mula Latihan</button>
          </div>
        </div>
      </div>
    `;

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
    });
    const cardsEls = Array.from(this.modalEl.querySelectorAll('[data-practice]'));
    cardsEls.forEach((el) => {
      el.addEventListener('click', () => {
        this.audio.playUiClick();
        this.selectedPractice = el.getAttribute('data-practice') as PracticeVariant;
        cardsEls.forEach((cardEl) => {
          cardEl.classList.toggle(
            'selected',
            cardEl.getAttribute('data-practice') === this.selectedPractice
          );
        });
      });
    });
    this.modalEl.querySelector('#practice-start')!.addEventListener('click', () => {
      this.audio.playUiClick();
      this.selectedMode = 'latihan';
      this.launchGame();
    });
  }

  private renderArenaThumbnail(arenaId: ArenaId): string {
    const cached = this.arenaThumbCache.get(arenaId);
    if (cached) return cached;

    const url = `/assets/arenas/${arenaId}.webp`;
    this.arenaThumbCache.set(arenaId, url);
    return url;
  }

  private openArenaModal(): void {
    const arenaMeta: Record<
      ArenaId,
      { prefixWord: string; modeWord: string; themeClass: string }
    > = {
      kampung: { prefixWord: 'HALAMAN RUMAH', modeWord: 'KAMPUNG', themeClass: 'theme-jamban' },
      sekolah: { prefixWord: 'KAWASAN', modeWord: 'SEKOLAH', themeClass: 'theme-sekolah' },
      tanah_lapang: { prefixWord: 'TANAH', modeWord: 'LAPANG', themeClass: 'theme-jauh' },
      simen: { prefixWord: 'LANTAI', modeWord: 'SIMEN', themeClass: 'theme-simen' },
      kelas: { prefixWord: 'DALAM', modeWord: 'KELAS', themeClass: 'theme-sekolah' },
    };

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-arena">
        <div class="modal-header practice-modal-header">
          <div style="width:42px;"></div>
          <div class="practice-title-wrap">
            <span class="practice-title-bar"></span>
            <h2 class="modal-title practice-modal-title">PILIH ARENA</h2>
            <span class="practice-title-bar"></span>
          </div>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>
        <div class="modal-body">
          <div class="practice-poster-grid">
            ${ARENAS.map((a) => {
      const m = arenaMeta[a.id];
      return `
              <button class="practice-poster-card ${m.themeClass} ${this.selectedArena === a.id ? 'selected' : ''}" data-arena="${a.id}">
                <div class="practice-poster-banner play-modern-banner">
                  <div class="play-title-wrap">
                    <div class="play-title-row arena-title-row">
                      <span class="play-vs-chip">${m.prefixWord}</span>
                      <span class="play-mode-word">${m.modeWord}</span>
                    </div>
                    <span class="play-title-fade-bar"></span>
                  </div>
                </div>
                <div class="practice-poster-art">
                  <img src="${this.renderArenaThumbnail(a.id)}" alt="${a.name}" loading="lazy" decoding="async" />
                </div>
              </button>`;
    }).join('')}
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:18px;gap:12px;flex-wrap:wrap;">
            <span style="font-size:0.86rem;color:#e7d7b8;">Arena dipilih: <strong id="arena-selected-label" style="color:#facc15;">${getArena(this.selectedArena).name}</strong></span>
            <button id="arena-done" class="btn-trad btn-trad-primary" style="padding:11px 24px;">✓ Sahkan Arena</button>
          </div>
        </div>
      </div>
    `;

    const close = () => {
      this.modalEl.classList.add('hidden');
      this.renderMainMenu();
    };
    this.modalEl.querySelector('#modal-close')!.addEventListener('click', close);
    this.modalEl.querySelector('#arena-done')!.addEventListener('click', close);
    const arenaCards = Array.from(this.modalEl.querySelectorAll('[data-arena]'));
    const labelEl = this.modalEl.querySelector('#arena-selected-label');
    arenaCards.forEach((el) => {
      el.addEventListener('click', () => {
        this.audio.playUiClick();
        this.selectedArena = el.getAttribute('data-arena') as ArenaId;
        if (labelEl) {
          labelEl.textContent = getArena(this.selectedArena).name;
        }
        arenaCards.forEach((cardEl) => {
          cardEl.classList.toggle(
            'selected',
            cardEl.getAttribute('data-arena') === this.selectedArena
          );
        });
      });
    });
  }

  private openCollectionModal(): void {
    const token = ++this.collectionOpenToken;
    this.modalEl.classList.remove('hidden');

    const missing = Array.from(
      new Map(
        CAP_SKINS.flatMap((skin) => getCollectionSetSkins(skin.id))
          .filter((s) => !hasCapThumbnail(s.id))
          .map((s) => [s.id, s])
      ).values()
    );

    if (missing.length > 0) {
      this.modalEl.innerHTML = `
        <div class="modal-card modal-card-collection">
          <div class="modal-header">
            <div>
              <h2 class="modal-title">KOLEKSI CEPER</h2>
              <div class="collection-header-sub">Menyediakan semua rekaan tudung botol...</div>
            </div>
            <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
          </div>
          <div class="modal-body collection-loading-body">
            <div class="boot-cap-spinner"></div>
            <div class="boot-track" style="max-width:300px;">
              <div id="col-load-fill" class="boot-fill" style="width:0%;"></div>
            </div>
            <div id="col-load-text" class="boot-status">Memuatkan koleksi ceper (0%)...</div>
          </div>
        </div>
      `;
      this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
        this.collectionOpenToken++;
        this.modalEl.classList.add('hidden');
        this.renderMainMenu();
      });

      void preloadCapThumbnails(
        missing,
        (done, total) => {
          if (token !== this.collectionOpenToken) return;
          const pct = Math.round((done / Math.max(1, total)) * 100);
          const fill = this.modalEl.querySelector('#col-load-fill') as HTMLElement | null;
          const lbl = this.modalEl.querySelector('#col-load-text');
          if (fill) fill.style.width = `${pct}%`;
          if (lbl) lbl.textContent = `Memuatkan koleksi ceper (${pct}%)...`;
        },
        5
      ).then(() => {
        if (token !== this.collectionOpenToken) return;
        this.renderCollectionGrid();
      });
      return;
    }

    this.renderCollectionGrid();
  }

  private renderCollectionGrid(): void {
    const prog = this.game.progress;

    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-collection">
        <div class="modal-header">
          <div>
            <h2 class="modal-title">KOLEKSI CEPER</h2>
            <div class="collection-header-sub">Pilih set 5 tudung botol untuk dimainkan.</div>
          </div>
          <div class="collection-header-right">
            <span class="coin-badge">${this.renderGoldCoinSvg(18)} ${prog.coins}</span>
            <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
          </div>
        </div>

        <div class="modal-body">
          <div class="cap-grid">
            ${CAP_SKINS.map((skin) => {
      const unlocked = prog.unlockedSkins.includes(skin.id);
      const equipped = prog.selectedSkinId === skin.id;
      const setSkins = getCollectionSetSkins(skin.id);
      const swatchesHtml = setSkins
        .map((s, idx) => {
          const url = getCapThumbnailUrl(s);
          return `<img class="cap-swatch-mini" style="z-index:${idx + 1};" src="${url}" alt="${s.name}" title="${s.textLabel}" />`;
        })
        .join('');
      return `
                <div class="cap-card ${skin.rarity} ${equipped ? 'equipped' : ''}">
                  <div class="cap-swatch-row">${swatchesHtml}</div>
                  <span class="rarity-tag rarity-${skin.rarity}">${skin.rarity === 'lagenda' ? '🔥 ' + skin.rarity : skin.rarity}</span>
                  <div class="cap-card-name">${skin.name}</div>
                  <div class="cap-card-sub">${skin.subtitle}</div>
                  ${equipped
          ? `<button class="btn-hud btn-hud-cyan" style="width:100%;justify-content:center;" disabled>✓ Dipakai</button>`
          : unlocked
            ? `<button class="btn-hud" style="width:100%;justify-content:center;" data-equip="${skin.id}">Pakai Ceper</button>`
            : `<button class="btn-trad btn-trad-primary" style="width:100%;justify-content:center;padding:8px 12px;gap:6px;" data-unlock="${skin.id}">${this.renderGoldCoinSvg(17)} ${skin.unlockCost}</button>`
        }
                </div>`;
    }).join('')}
          </div>
        </div>
      </div>
    `;

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      this.collectionOpenToken++;
      this.modalEl.classList.add('hidden');
      this.renderMainMenu();
    });
    this.modalEl.querySelectorAll('[data-equip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.audio.playUiClick();
        this.game.selectSkin(btn.getAttribute('data-equip')!);
        this.renderCollectionGrid();
      });
    });
    this.modalEl.querySelectorAll('[data-unlock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-unlock')!;
        if (this.game.unlockSkin(id)) {
          this.audio.playKnockout(true);
          const unlockedSkin = getCapSkin(id);
          trackGameEvent('skin_unlock', {
            skin_id: unlockedSkin.id,
            rarity: unlockedSkin.rarity,
          });
          this.renderCollectionGrid();
          showNewCap3dShowcase({
            skin: unlockedSkin,
            host: this.root,
            onClose: () => this.audio.playUiClick(),
          });
        } else {
          this.audio.playKnockout(false);
        }
      });
    });
  }

  private openSettingsModal(returnToPause = false): void {
    this.modalEl.classList.remove('hidden');
    const s = this.game.settings;
    const r = this.game.scoring.rules;

    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-narrow">
        <div class="modal-header">
          <h2 class="modal-title">TETAPAN &amp; PERATURAN</h2>
          <button id="modal-close" class="btn-hud btn-hud-icon modal-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>

        <div class="modal-body">
          <div class="section-label">Audio &amp; Paparan</div>
          <div class="settings-row">
            <span>Bunyi Utama</span>
            <input id="set-master" type="range" min="0" max="100" value="${Math.round(s.masterVolume * 100)}" />
          </div>
          <div class="settings-row">
            <span>Kesan Bunyi (SFX)</span>
            <input id="set-sfx" type="range" min="0" max="100" value="${Math.round(s.sfxVolume * 100)}" />
          </div>
          <div class="settings-row">
            <span>Muzik Latar Tradisional</span>
            <input id="set-music" type="checkbox" ${this.audio.musicEnabled ? 'checked' : ''} />
          </div>
          <div class="settings-row">
            <span>Kualiti Grafik</span>
            <select id="set-gfx" class="trad-input">
              <option value="high" ${s.graphicsQuality === 'high' ? 'selected' : ''}>Tinggi ${isMobileDevice() ? '(Bayang 1024px)' : '(Bayang 2048px)'}</option>
              <option value="medium" ${s.graphicsQuality === 'medium' ? 'selected' : ''}>Sederhana ${isMobileDevice() ? '(Optimum Mobile)' : '(Bayang 1024px)'}</option>
              <option value="low" ${s.graphicsQuality === 'low' ? 'selected' : ''}>Rendah (Laju Maksimum)</option>
            </select>
          </div>
          <div class="settings-row">
            <span>Garisan Panduan Arah</span>
            <input id="set-traj" type="checkbox" ${s.showTrajectory ? 'checked' : ''} />
          </div>
          <div class="settings-row">
            <span>Ulang Tayang Gerak Perlahan</span>
            <input id="set-replay" type="checkbox" ${s.autoSlowMoReplay ? 'checked' : ''} />
          </div>

          <div class="section-label">Peraturan Pemarkahan Tradisional</div>
          <div class="settings-row">
            <span>Mata Kena Sasaran</span>
            <span class="trad-input trad-locked" title="Nilai mata tetap">${r.targetHitPoints}</span>
          </div>
          <div class="settings-row">
            <span>Penalti Salah Ceper</span>
            <span class="trad-input trad-locked" title="Nilai mata tetap">${r.wrongCapPenalty}</span>
          </div>
          <div class="settings-row">
            <span>Mata Menimpang</span>
            <span class="trad-input trad-locked" title="Nilai mata tetap">${r.menimpangBasePoints}</span>
          </div>
          <div class="settings-row" style="border-bottom:none;">
            <span>Bila Tidak Kena Sasaran</span>
            <select id="rule-miss" class="trad-input">
              <option value="switch_turn" ${r.missRule === 'switch_turn' ? 'selected' : ''}>Terus Giliran Orang Lain</option>
              <option value="retry" ${r.missRule === 'retry' ? 'selected' : ''}>Cuba Lagi (${r.maxRetriesPerTurn}x)</option>
            </select>
          </div>
        </div>
      </div>
    `;

    this.modalEl.querySelector('#modal-close')!.addEventListener('click', () => {
      if (this.game.state === 'GAME_OVER') {
        if (this.selectedMode === 'vs_online') {
          this.exitOnlineMatchToMenu(undefined, true);
        } else {
          this.modalEl.classList.add('hidden');
          this.hudEl.classList.add('hidden');
          this.game.enterIdleMenu();
          this.renderMainMenu();
          this.menuEl.classList.remove('hidden');
        }
        return;
      }
      if (returnToPause) this.openPauseModal();
      else this.modalEl.classList.add('hidden');
    });

    this.modalEl.querySelector('#set-master')!.addEventListener('input', (e) => {
      this.game.updateSettings({ masterVolume: Number((e.target as HTMLInputElement).value) / 100 });
    });
    this.modalEl.querySelector('#set-sfx')!.addEventListener('input', (e) => {
      this.game.updateSettings({ sfxVolume: Number((e.target as HTMLInputElement).value) / 100 });
    });
    this.modalEl.querySelector('#set-music')!.addEventListener('change', (e) => {
      const wantsOn = (e.target as HTMLInputElement).checked;
      if (wantsOn !== this.audio.musicEnabled) {
        this.audio.toggleMusic();
        this.syncMusicToggleButtons();
      }
    });
    this.modalEl.querySelector('#set-gfx')!.addEventListener('change', (e) => {
      this.game.updateSettings({
        graphicsQuality: (e.target as HTMLSelectElement).value as 'high' | 'medium' | 'low',
      });
    });
    this.modalEl.querySelector('#set-traj')!.addEventListener('change', (e) => {
      this.game.updateSettings({ showTrajectory: (e.target as HTMLInputElement).checked });
    });
    this.modalEl.querySelector('#set-replay')!.addEventListener('change', (e) => {
      this.game.updateSettings({ autoSlowMoReplay: (e.target as HTMLInputElement).checked });
    });

    this.modalEl.querySelector('#rule-miss')!.addEventListener('change', (e) => {
      this.game.updateScoringRules({ missRule: (e.target as HTMLSelectElement).value as 'retry' | 'switch_turn' });
    });
  }

  private openPauseModal(): void {
    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="modal-card modal-card-narrow" style="text-align:center;">
        <div class="modal-header" style="position:relative;">
          <h2 class="modal-title" style="margin:0 auto;">Menu</h2>
          <button id="pause-close-x" class="btn-hud btn-hud-icon modal-close-btn pause-close-btn" title="Tutup" aria-label="Tutup">✕</button>
        </div>
        <div class="modal-body">
          <div class="menu-nav">
            <button id="pause-resume" class="btn-trad btn-trad-primary selected" style="justify-content:center;">▶ Sambung Semula</button>
            ${this.selectedMode !== 'vs_online'
        ? '<button id="pause-restart" class="btn-trad" style="justify-content:center;">↻ Mula Semula</button>'
        : ''
      }
            ${this.selectedMode === 'latihan'
        ? '<button id="pause-practice" class="btn-trad" style="justify-content:center;">🎯 Tukar Jenis Latihan</button>'
        : this.selectedMode === 'vs_tournament'
          ? '<button id="pause-tourn-map" class="btn-trad" style="justify-content:center;">🗺 Peta Kejohanan</button>'
          : ''
      }
            <button id="pause-settings" class="btn-trad" style="justify-content:center;">⚙ Tetapan</button>
            <button id="pause-menu" class="btn-trad" style="justify-content:center;">🏠 Menu Utama</button>
          </div>
        </div>
      </div>
    `;

    this.modalEl.querySelector('#pause-close-x')!.addEventListener('click', () => {
      this.audio.playUiClick();
      if (this.game.state === 'GAME_OVER') {
        if (this.selectedMode === 'vs_online') {
          this.exitOnlineMatchToMenu(undefined, true);
        } else {
          this.modalEl.classList.add('hidden');
          this.hudEl.classList.add('hidden');
          this.game.enterIdleMenu();
          this.renderMainMenu();
          this.menuEl.classList.remove('hidden');
        }
        return;
      }
      this.modalEl.classList.add('hidden');
      this.game.togglePause();
    });
    this.modalEl.querySelector('#pause-resume')!.addEventListener('click', () => {
      this.modalEl.classList.add('hidden');
      this.game.togglePause();
    });
    this.modalEl.querySelector('#pause-restart')?.addEventListener('click', () => {
      if (this.selectedMode === 'vs_online') return;
      this.launchGame();
    });
    this.modalEl.querySelector('#pause-practice')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.openPracticeModeDialog();
    });
    this.modalEl.querySelector('#pause-tourn-map')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.hudEl.classList.add('hidden');
      this.game.enterIdleMenu();
      this.renderMainMenu();
      this.menuEl.classList.remove('hidden');
      this.openTournamentMapModal();
    });
    this.modalEl.querySelector('#pause-settings')!.addEventListener('click', () => {
      this.openSettingsModal(true);
    });
    this.modalEl.querySelector('#pause-menu')!.addEventListener('click', () => {
      if (this.selectedMode === 'vs_online') {
        this.exitOnlineMatchToMenu(undefined, true);
        return;
      }
      this.modalEl.classList.add('hidden');
      this.hudEl.classList.add('hidden');
      this.onlineCtrl.disconnectSession();
      this.game.enterIdleMenu();
      this.renderMainMenu();
    });
  }

  private launchGame(tournamentStage?: number): void {
    if (typeof tournamentStage === 'number') {
      this.selectedTournamentStage = tournamentStage;
    }
    this.menuEl.classList.add('hidden');
    this.modalEl.classList.add('hidden');
    this.hudEl.classList.remove('hidden');
    const launchArena: ArenaId =
      this.selectedMode === 'vs_online'
        ? this.onlineCtrl.getSession()?.arenaId ?? pickRandomOnlineArenaId()
        : this.selectedArena;
    this.game.startGame(
      this.selectedMode,
      launchArena,
      this.selectedPractice,
      this.selectedTournamentStage
    );
  }

  private showTournamentVsIntro(stageNum: number): void {
    const stageCfg = getTournamentStage(stageNum);
    const arena = getArena(stageCfg.arenaId);
    const opponentUrl = this.renderOpponentPortrait(stageCfg.stage);
    this.showVsClashScreen({
      mode: 'vs_tournament',
      tournamentStage: stageCfg.stage,
      arenaId: stageCfg.arenaId,
      arenaName: arena.name,
      rounds: stageCfg.rounds,
      playerName: 'YOU',
      playerTag: 'JUARA KAMPUNG',
      oppTag: `TAHAP ${stageCfg.stage} • ${stageCfg.name}`,
      oppName: stageCfg.opponentName,
      oppImgUrl: opponentUrl,
      onStartMatch: () => this.launchGame(stageCfg.stage),
    });
  }

  private showVsClashScreen(cfg: {
    mode: 'vs_tournament' | 'vs_online';
    tournamentStage?: number;
    arenaId: ArenaId;
    arenaName: string;
    rounds: number;
    playerName: string;
    playerTag: string;
    oppTag: string;
    oppName: string;
    oppImgUrl: string;
    preloadSkinId?: string;
    onStartMatch: () => void;
  }): void {
    const arenaBgUrl = this.renderArenaThumbnail(cfg.arenaId);
    const playerAvatarSrc = '/assets/player-avatar.png?v=5';
    const isOnline = cfg.mode === 'vs_online';

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="tourn-vs-screen" id="tourn-vs-screen" role="dialog" aria-label="Pertarungan">
        <div class="tourn-vs-half is-player">
          <div class="tourn-vs-aura is-cyan"></div>
          <div class="tourn-vs-fighter is-player">
            <div class="tourn-vs-player-stage" id="tourn-vs-player-stage">
              <img
                class="tourn-vs-player-img"
                src="${playerAvatarSrc}"
                alt="YOU"
                onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
              />
              <div class="tourn-vs-hero-crest" style="display:none;" aria-hidden="true">
                <svg viewBox="0 0 120 120" width="150" height="150">
                  <defs>
                    <linearGradient id="heroCrestGrad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stop-color="#67e8f9" />
                      <stop offset="55%" stop-color="#0ea5e9" />
                      <stop offset="100%" stop-color="#fde047" />
                    </linearGradient>
                  </defs>
                  <circle cx="60" cy="60" r="52" fill="rgba(8,47,73,0.75)" stroke="url(#heroCrestGrad)" stroke-width="4" />
                  <circle cx="60" cy="45" r="18" fill="url(#heroCrestGrad)" />
                  <path d="M28 96 C32 72, 88 72, 92 96" fill="url(#heroCrestGrad)" />
                </svg>
              </div>
            </div>
            <div class="tourn-vs-meta">
              ${!isOnline && cfg.playerTag ? `<span class="tourn-vs-tag">${cfg.playerTag}</span>` : ''}
              <h3 class="tourn-vs-name">${cfg.playerName}</h3>
            </div>
          </div>
        </div>

        <div class="tourn-vs-half is-opponent">
          <img class="tourn-vs-arena-bg" src="${arenaBgUrl}" alt="" aria-hidden="true" />
          <div class="tourn-vs-aura is-crimson"></div>
          <div class="tourn-vs-fighter is-opponent">
            <div class="tourn-vs-opp-stage">
              <img class="tourn-vs-opp-img" src="${cfg.oppImgUrl}" alt="${cfg.oppName}" />
            </div>
            <div class="tourn-vs-meta">
              ${!isOnline && cfg.oppTag ? `<span class="tourn-vs-tag is-opp">${cfg.oppTag}</span>` : ''}
              <h3 class="tourn-vs-name is-opp">${cfg.oppName}</h3>
            </div>
          </div>
        </div>

        <div class="tourn-vs-clash" aria-hidden="true">
          <svg class="tourn-vs-slash-svg vs-slash-desktop" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id="vsSlashGradDesk" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.25" />
                <stop offset="28%" stop-color="#fef08a" stop-opacity="1" />
                <stop offset="50%" stop-color="#ffffff" stop-opacity="1" />
                <stop offset="72%" stop-color="#f59e0b" stop-opacity="1" />
                <stop offset="100%" stop-color="#ea580c" stop-opacity="0.25" />
              </linearGradient>
            </defs>
            <line x1="56" y1="0" x2="44" y2="100" stroke="url(#vsSlashGradDesk)" stroke-width="6" vector-effect="non-scaling-stroke" />
          </svg>
          <svg class="tourn-vs-slash-svg vs-slash-mobile" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id="vsSlashGradMob" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.25" />
                <stop offset="28%" stop-color="#fef08a" stop-opacity="1" />
                <stop offset="50%" stop-color="#ffffff" stop-opacity="1" />
                <stop offset="72%" stop-color="#f59e0b" stop-opacity="1" />
                <stop offset="100%" stop-color="#ea580c" stop-opacity="0.25" />
              </linearGradient>
            </defs>
            <line x1="53" y1="0" x2="47" y2="100" stroke="url(#vsSlashGradMob)" stroke-width="5" vector-effect="non-scaling-stroke" />
          </svg>
          <div class="tourn-vs-badge">VS</div>
          ${isOnline
        ? `<span class="tourn-vs-online-sub">${cfg.arenaName} <span class="vs-sub-sep">◆</span> ${cfg.rounds} Pusingan</span>`
        : ''
      }
        </div>

        ${!isOnline
        ? `<div class="tourn-vs-topbar">
                 <span class="tourn-vs-pill">🏟 ${cfg.arenaName} • ${cfg.rounds} Pusingan</span>
               </div>`
        : ''
      }

        <div class="tourn-vs-footer" id="tourn-vs-footer">
          <div class="tourn-vs-load-track">
            <div class="tourn-vs-load-fill" id="tourn-vs-load-fill" style="width: 18%;"></div>
          </div>
          <span id="tourn-vs-status">Menyediakan gelanggang ${cfg.arenaName}...</span>
        </div>
      </div>
    `;

    this.audio.unlock();
    this.audio.setBattleIntensity(0.85);
    this.audio.playFlickSnap(0.85);

    const screenEl = this.modalEl.querySelector('#tourn-vs-screen') as HTMLElement | null;
    const loadFillEl = this.modalEl.querySelector('#tourn-vs-load-fill') as HTMLElement | null;
    const statusEl = this.modalEl.querySelector('#tourn-vs-status') as HTMLElement | null;

    let finished = false;
    let arenaReady = false;
    let minHoldElapsed = false;
    let userClickedToEnter = false;
    let impactTimer = 0;
    let prepTimer = 0;
    let minHoldTimer = 0;
    let exitTimer = 0;

    const beginExitAndLaunch = () => {
      if (finished || !arenaReady) return;
      finished = true;
      window.clearTimeout(impactTimer);
      window.clearTimeout(prepTimer);
      window.clearTimeout(minHoldTimer);
      screenEl?.classList.add('is-exiting');
      exitTimer = window.setTimeout(() => {
        window.clearTimeout(exitTimer);
        cfg.onStartMatch();
      }, 260);
    };

    const maybeProceed = () => {
      if (!arenaReady) return;
      if (userClickedToEnter || minHoldElapsed) {
        beginExitAndLaunch();
      }
    };

    impactTimer = window.setTimeout(() => {
      if (!finished) {
        this.audio.playMetalClink(0.95);
        this.audio.playMenimpangSuccess();
      }
    }, 260);

    prepTimer = window.setTimeout(() => {
      if (finished || !screenEl?.isConnected) return;
      if (loadFillEl) loadFillEl.style.width = '45%';
      getGroundTextures(cfg.arenaId);
      getCapTextures(getCapSkin(cfg.preloadSkinId ?? this.game.progress.selectedSkinId));

      requestAnimationFrame(() => {
        if (finished || !screenEl?.isConnected) return;
        if (loadFillEl) loadFillEl.style.width = '78%';
        this.game.prepareArenaForMatch(cfg.mode, cfg.arenaId, cfg.tournamentStage ?? 1);

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (finished || !screenEl?.isConnected) return;
            arenaReady = true;
            if (loadFillEl) loadFillEl.style.width = '100%';
            if (statusEl) {
              statusEl.textContent = '✓ Gelanggang siap! Tekan skrin atau tunggu sebentar...';
            }
            maybeProceed();
          });
        });
      });
    }, 520);

    minHoldTimer = window.setTimeout(() => {
      minHoldElapsed = true;
      maybeProceed();
    }, 2450);

    screenEl?.addEventListener('click', () => {
      userClickedToEnter = true;
      if (!arenaReady && statusEl) {
        statusEl.textContent = 'Menyiapkan gelanggang... masuk sebentar lagi!';
      }
      maybeProceed();
    });
  }

  private getRewardTitle(type: RewardType, coins: number): string {
    if (type === 'secret') return 'Hadiah Rahsia (Duit / Skin)';
    if (type === 'skin') return 'Hadiah: Skin Ceper';
    return `Hadiah: +${coins} Syiling`;
  }

  private renderRewardBadgeSvg(type: RewardType): string {
    if (type === 'secret') {
      return `<svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="10" width="16" height="11" rx="2" fill="#f43f5e" stroke="#fef08a" stroke-width="1.3"/>
        <rect x="2.8" y="6.5" width="18.4" height="4" rx="1.2" fill="#fb7185" stroke="#fef08a" stroke-width="1.2"/>
        <rect x="10.4" y="6.5" width="3.2" height="14.5" fill="#fde047"/>
        <path d="M12 6.5c-2.5-3.2-6-2.5-4.5 0M12 6.5c2.5-3.2 6-2.5 4.5 0" fill="none" stroke="#fde047" stroke-width="1.6" stroke-linecap="round"/>
      </svg>`;
    }
    if (type === 'skin') {
      return `<svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8.2" fill="#38bdf8" stroke="#fef08a" stroke-width="2" stroke-dasharray="2.5 1.8"/>
        <circle cx="12" cy="12" r="4.6" fill="#0284c7" stroke="#e0f2fe" stroke-width="1.2"/>
        <path d="M17.5 3.5l.8 1.8 1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8z" fill="#fde047"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" fill="#facc15" stroke="#fef9c3" stroke-width="1.6"/>
      <circle cx="12" cy="12" r="5.6" fill="none" stroke="#b45309" stroke-width="1.4"/>
      <path d="M12 8.5v7M9.8 10.2h4.4M9.8 13.8h4.4" stroke="#92400e" stroke-width="1.5" stroke-linecap="round"/>
    </svg>`;
  }

  private getRewardDetailHtml(type: RewardType, coins: number): string {
    if (type === 'secret') {
      return '<span style="color:#9d174d;">🎁 Hadiah Rahsia</span>';
    }
    if (type === 'skin') {
      return '<span style="color:#0369a1;">🧢 Skin Ceper</span>';
    }
    return `<span style="color:#92400e;display:inline-flex;align-items:center;gap:4px;">+${coins} ${this.renderGoldCoinSvg(16)} Syiling</span>`;
  }

  private renderSkinUnlockMarkup(skin: CapSkinDefinition, bonusCoins: number): string {
    const thumb = getCapThumbnailUrl(skin);
    const rarityMap: Record<CapSkinDefinition['rarity'], string> = {
      biasa: 'BIASA',
      jarang: 'JARANG',
      epik: 'EPIK',
      lagenda: 'LAGENDA',
    };
    return `
      <div class="end-skin-reveal">
        <div class="end-cap-stage">
          <div class="end-cap-halo"></div>
          <img class="end-skin-thumb" src="${thumb}" alt="${skin.name}" />
          <span class="end-rarity-stamp stamp-${skin.rarity}">${rarityMap[skin.rarity]}</span>
        </div>
        <div class="end-skin-title">${skin.name}</div>
        <div class="end-skin-sub">Skin Ceper Baharu Dibuka!${bonusCoins > 0 ? ` (+${bonusCoins} ${this.renderGoldCoinSvg(15)})` : ''}</div>
      </div>
    `;
  }

  private launchCoinShower(
    sourceEl: HTMLElement,
    walletEl: HTMLElement,
    startCoins: number,
    addedCoins: number
  ): void {
    const walletValEl = walletEl.querySelector('#end-coin-val, .coin-wallet-val');
    if (addedCoins <= 0) return;

    const fxHost = this.root;
    const srcRect = sourceEl.getBoundingClientRect();
    const dstRect = walletEl.getBoundingClientRect();
    const { x: sx, y: sy } = mapClientPointToHost(
      srcRect.left + srcRect.width * 0.5,
      srcRect.top + srcRect.height * 0.36
    );
    const { x: tx, y: ty } = mapClientPointToHost(
      dstRect.left + 24,
      dstRect.top + dstRect.height * 0.5
    );

    const count = Math.min(26, Math.max(16, Math.round(addedCoins / 4)));
    let arrived = 0;

    const coinSvg = `<svg viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <radialGradient id="cGold" cx="32%" cy="28%" r="72%">
          <stop offset="0%" stop-color="#fffbeb"/>
          <stop offset="35%" stop-color="#fde047"/>
          <stop offset="78%" stop-color="#f59e0b"/>
          <stop offset="100%" stop-color="#92400e"/>
        </radialGradient>
      </defs>
      <circle cx="16" cy="16" r="14.5" fill="url(#cGold)" stroke="#fef9c3" stroke-width="1.8"/>
      <circle cx="16" cy="16" r="10.2" fill="none" stroke="#b45309" stroke-width="1.6"/>
      <polygon points="16,9.5 18.2,13.6 22.8,14.3 19.4,17.5 20.2,22 16,19.8 11.8,22 12.6,17.5 9.2,14.3 13.8,13.6" fill="#fef08a" stroke="#92400e" stroke-width="1"/>
    </svg>`;

    for (let i = 0; i < count; i++) {
      const coin = document.createElement('div');
      coin.className = 'fly-coin';
      coin.innerHTML = coinSvg;
      coin.style.opacity = '0';
      fxHost.appendChild(coin);

      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.42;
      const spread = 72 + Math.random() * 98;
      const bx = sx + Math.cos(angle) * spread;
      const by = sy + Math.sin(angle) * spread * 0.72 - 12;
      const delay = 180 + i * 48;
      const duration = 980 + Math.random() * 260;
      const startTime = performance.now() + delay;

      const step = (now: number) => {
        if (!fxHost.contains(coin)) return;
        if (!fxHost.contains(walletEl)) {
          coin.remove();
          return;
        }
        const elapsed = now - startTime;
        if (elapsed < 0) {
          coin.style.opacity = '0';
          requestAnimationFrame(step);
          return;
        }
        const u = Math.min(1, elapsed / duration);
        coin.style.opacity = u < 0.9 ? '1' : String((1 - u) / 0.1);

        let x: number;
        let y: number;
        if (u < 0.3) {
          // Burst outward and hover briefly ("duit bertaburan")
          const p = 1 - Math.pow(1 - u / 0.3, 2.2);
          x = sx + (bx - sx) * p;
          y = sy + (by - sy) * p;
        } else {
          // Smooth parabolic curve up to user's coin wallet ("masuk ke duit user")
          const p = (u - 0.3) / 0.7;
          const ease = p * p * (2.6 - 1.6 * p);
          const ctrlX = (bx + tx) * 0.5 + (bx > sx ? 58 : -38);
          const ctrlY = Math.min(by, ty) - 42;
          const inv = 1 - ease;
          x = inv * inv * bx + 2 * inv * ease * ctrlX + ease * ease * tx;
          y = inv * inv * by + 2 * inv * ease * ctrlY + ease * ease * ty;
        }

        const spinX = 0.62 + 0.38 * Math.abs(Math.cos(u * Math.PI * 5 + i));
        const scale = u < 0.3 ? 0.75 + (u / 0.3) * 0.4 : 1.15 - ((u - 0.3) / 0.7) * 0.42;
        coin.style.transform = `translate3d(${(x - 17).toFixed(1)}px, ${(y - 17).toFixed(1)}px, 0) scale(${(scale * spinX).toFixed(2)}, ${scale.toFixed(2)})`;

        if (u < 1) {
          requestAnimationFrame(step);
        } else {
          coin.remove();
          arrived++;
          const curDisplay = Math.round(startCoins + (addedCoins * arrived) / count);
          if (walletValEl) walletValEl.textContent = String(curDisplay);
          walletEl.classList.remove('wallet-pop');
          void walletEl.offsetWidth;
          walletEl.classList.add('wallet-pop');
          if (arrived % 3 === 1 || arrived === count) {
            const ring = document.createElement('div');
            ring.className = 'wallet-hit-ring';
            ring.style.left = `${tx}px`;
            ring.style.top = `${ty}px`;
            fxHost.appendChild(ring);
            window.setTimeout(() => ring.remove(), 380);
          }
          this.audio.playCoinTick(arrived);
        }
      };

      requestAnimationFrame(step);
    }
  }

  private spawnTapSparks(originEl: HTMLElement): void {
    const fxHost = this.root;
    const rect = originEl.getBoundingClientRect();
    const { x: cx, y: cy } = mapClientPointToHost(
      rect.left + rect.width * 0.5,
      rect.top + rect.height * 0.46
    );
    for (let i = 0; i < 6; i++) {
      const spark = document.createElement('div');
      spark.className = 'tap-spark';
      fxHost.appendChild(spark);
      const a = Math.random() * Math.PI * 2;
      const dist = 46 + Math.random() * 64;
      const t0 = performance.now();
      const dur = 340 + Math.random() * 140;
      const tick = (now: number) => {
        const u = Math.min(1, (now - t0) / dur);
        const ease = 1 - Math.pow(1 - u, 2);
        const x = cx + Math.cos(a) * dist * ease;
        const y = cy + Math.sin(a) * dist * ease;
        spark.style.transform = `translate3d(${x - 5}px, ${y - 5}px, 0) scale(${(1 - u * 0.75).toFixed(2)})`;
        spark.style.opacity = String(1 - u);
        if (u < 1) requestAnimationFrame(tick);
        else spark.remove();
      };
      requestAnimationFrame(tick);
    }
  }

  public maybeShowDailyRewardOnLaunch(): void {
    if (this.dailyModalShownOnBoot) return;
    if (!this.modalEl.classList.contains('hidden')) return;
    if (!this.game.getDailyRewardStatus().canClaimToday) return;
    this.dailyModalShownOnBoot = true;
    this.openDailyRewardModal();
  }

  private renderDailyBowSvg(): string {
    return `
      <svg class="daily-bow-svg" viewBox="0 0 260 110" aria-hidden="true">
        <defs>
          <linearGradient id="bowWingL" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#f87171"/>
            <stop offset="45%" stop-color="#dc2626"/>
            <stop offset="100%" stop-color="#7f1d1d"/>
          </linearGradient>
          <linearGradient id="bowWingR" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#f87171"/>
            <stop offset="45%" stop-color="#dc2626"/>
            <stop offset="100%" stop-color="#7f1d1d"/>
          </linearGradient>
          <linearGradient id="bowKnot" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#fca5a5"/>
            <stop offset="50%" stop-color="#b91c1c"/>
            <stop offset="100%" stop-color="#450a0a"/>
          </linearGradient>
        </defs>
        <!-- Back trailing tails -->
        <path d="M98 62 L24 44 L42 64 L22 82 L94 78 Z" fill="#991b1b" stroke="#450a0a" stroke-width="2"/>
        <path d="M162 62 L236 44 L218 64 L238 82 L166 78 Z" fill="#991b1b" stroke="#450a0a" stroke-width="2"/>
        <!-- Upper ribbon loops -->
        <path d="M118 64 C84 18, 46 28, 62 62 C72 82, 102 80, 118 68 Z" fill="url(#bowWingL)" stroke="#fde047" stroke-width="1.6"/>
        <path d="M142 64 C176 18, 214 28, 198 62 C188 82, 158 80, 142 68 Z" fill="url(#bowWingR)" stroke="#fde047" stroke-width="1.6"/>
        <!-- Inner shadow fold inside loops -->
        <path d="M114 66 C92 38, 68 44, 78 64 C84 74, 102 74, 114 68 Z" fill="#7f1d1d" opacity="0.58"/>
        <path d="M146 66 C168 38, 192 44, 182 64 C176 74, 158 74, 146 68 Z" fill="#7f1d1d" opacity="0.58"/>
        <!-- Lower plump loops -->
        <path d="M116 68 C78 64, 52 84, 70 98 C88 110, 114 94, 122 76 Z" fill="url(#bowWingL)" stroke="#fca5a5" stroke-width="1.4"/>
        <path d="M144 68 C182 64, 208 84, 190 98 C172 110, 146 94, 138 76 Z" fill="url(#bowWingR)" stroke="#fca5a5" stroke-width="1.4"/>
        <!-- Center knot -->
        <rect x="111" y="48" width="38" height="32" rx="13" fill="url(#bowKnot)" stroke="#fef08a" stroke-width="2"/>
        <ellipse cx="130" cy="56" rx="11" ry="4" fill="#fef3c7" opacity="0.45"/>
      </svg>
    `;
  }

  private renderDailyCoinIconSvg(tier: DailyRewardConfig['tier']): string {
    const drawSingleCoin = (cx: number, cy: number, r: number, idPrefix: string) => `
      <g>
        <circle cx="${cx}" cy="${cy + 2.5}" r="${r}" fill="#92400e"/>
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${idPrefix}Face)" stroke="#fef9c3" stroke-width="2.2"/>
        <circle cx="${cx}" cy="${cy}" r="${(r * 0.72).toFixed(1)}" fill="none" stroke="#b45309" stroke-width="2"/>
        <polygon points="${cx},${cy - r * 0.44} ${cx + r * 0.14},${cy - r * 0.14} ${cx + r * 0.46},${cy - r * 0.09} ${cx + r * 0.22},${cy + r * 0.13} ${cx + r * 0.28},${cy + r * 0.44} ${cx},${cy + r * 0.28} ${cx - r * 0.28},${cy + r * 0.44} ${cx - r * 0.22},${cy + r * 0.13} ${cx - r * 0.46},${cy - r * 0.09} ${cx - r * 0.14},${cy - r * 0.14}" fill="#fef08a" stroke="#b45309" stroke-width="1.4" stroke-linejoin="round"/>
      </g>`;

    if (tier === 'jackpot') {
      return `
        <svg class="daily-reward-art daily-reward-art-jackpot" viewBox="0 0 132 132" aria-hidden="true">
          <defs>
            <linearGradient id="giftBoxBody" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#38bdf8"/>
              <stop offset="100%" stop-color="#0284c7"/>
            </linearGradient>
            <linearGradient id="giftBoxLid" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#7dd3fc"/>
              <stop offset="100%" stop-color="#0ea5e9"/>
            </linearGradient>
            <linearGradient id="giftGoldRib" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#fde047"/>
              <stop offset="100%" stop-color="#d97706"/>
            </linearGradient>
            <radialGradient id="jpCoinFace" cx="32%" cy="28%" r="72%">
              <stop offset="0%" stop-color="#fffbeb"/>
              <stop offset="38%" stop-color="#fde047"/>
              <stop offset="82%" stop-color="#f59e0b"/>
              <stop offset="100%" stop-color="#b45309"/>
            </radialGradient>
          </defs>
          <!-- Soft aura -->
          <ellipse cx="66" cy="112" rx="46" ry="11" fill="#3a0a06" opacity="0.48"/>
          <!-- Gift Box Base (3D isometric look like reference) -->
          <polygon points="22,62 64,76 64,116 24,99" fill="url(#giftBoxBody)" stroke="#0369a1" stroke-width="2" stroke-linejoin="round"/>
          <polygon points="108,62 64,76 64,116 106,99" fill="#0369a1" stroke="#075985" stroke-width="2" stroke-linejoin="round"/>
          <!-- Ribbons on box sides -->
          <polygon points="38,67 48,70.5 48,109 39,105" fill="url(#giftGoldRib)"/>
          <polygon points="82,70.5 92,67 91,105 82,109" fill="#d97706"/>
          <!-- Gift Box Lid slightly lifted by overflowing gold coins -->
          <polygon points="18,46 64,32 112,47 64,63" fill="url(#giftBoxLid)" stroke="#bae6fd" stroke-width="1.8" stroke-linejoin="round"/>
          <polygon points="18,46 64,63 64,72 19,55" fill="#0ea5e9" stroke="#0284c7" stroke-width="1.6" stroke-linejoin="round"/>
          <polygon points="112,47 64,63 64,72 111,56" fill="#0284c7" stroke="#0369a1" stroke-width="1.6" stroke-linejoin="round"/>
          <!-- Ribbon on lid -->
          <polygon points="36,41 88,55 94,53 42,39" fill="url(#giftGoldRib)"/>
          <polygon points="40,54 92,40 86,38 34,52" fill="#f59e0b"/>
          <!-- Big Gold Ribbon Bow -->
          <path d="M64 46 C44 26, 28 36, 40 48 C48 54, 58 50, 64 47 Z" fill="#facc15" stroke="#b45309" stroke-width="1.6"/>
          <path d="M64 46 C84 26, 100 36, 88 48 C80 54, 70 50, 64 47 Z" fill="#f59e0b" stroke="#b45309" stroke-width="1.6"/>
          <circle cx="64" cy="46" r="7" fill="#fde047" stroke="#b45309" stroke-width="1.6"/>
          <!-- Spillover Gold Coins around gift base so Day 7 is unmistakably Coin Jackpot -->
          ${drawSingleCoin(30, 101, 14, 'jpCoin')}
          ${drawSingleCoin(99, 101, 14, 'jpCoin')}
          ${drawSingleCoin(64, 107, 16, 'jpCoin')}
          <!-- Sparkles -->
          <path d="M22 30 L24 36 L30 38 L24 40 L22 46 L20 40 L14 38 L20 36 Z" fill="#fef08a"/>
          <path d="M108 24 L110 29 L115 31 L110 33 L108 38 L106 33 L101 31 L106 29 Z" fill="#fde047"/>
        </svg>
      `;
    }

    const commonDefs = `
      <defs>
        <radialGradient id="dCoinFace" cx="32%" cy="28%" r="72%">
          <stop offset="0%" stop-color="#fffbeb"/>
          <stop offset="35%" stop-color="#fde047"/>
          <stop offset="80%" stop-color="#f59e0b"/>
          <stop offset="100%" stop-color="#b45309"/>
        </radialGradient>
      </defs>`;

    let coinsSvg = '';
    if (tier === 'single') {
      coinsSvg = drawSingleCoin(46, 44, 27, 'dCoin');
    } else if (tier === 'pair') {
      coinsSvg = `
        ${drawSingleCoin(35, 38, 22, 'dCoin')}
        ${drawSingleCoin(56, 51, 24, 'dCoin')}
      `;
    } else if (tier === 'stack') {
      coinsSvg = `
        ${drawSingleCoin(33, 52, 20, 'dCoin')}
        ${drawSingleCoin(58, 52, 20, 'dCoin')}
        ${drawSingleCoin(46, 33, 22, 'dCoin')}
      `;
    } else if (tier === 'rich') {
      coinsSvg = `
        ${drawSingleCoin(31, 40, 19, 'dCoin')}
        ${drawSingleCoin(60, 39, 19, 'dCoin')}
        ${drawSingleCoin(40, 56, 20, 'dCoin')}
        ${drawSingleCoin(55, 53, 21, 'dCoin')}
      `;
    } else if (tier === 'pile') {
      coinsSvg = `
        ${drawSingleCoin(46, 28, 19, 'dCoin')}
        ${drawSingleCoin(29, 43, 19, 'dCoin')}
        ${drawSingleCoin(63, 43, 19, 'dCoin')}
        ${drawSingleCoin(36, 58, 19, 'dCoin')}
        ${drawSingleCoin(56, 58, 20, 'dCoin')}
      `;
    } else {
      // 'pouch' (Day 6 brimming gold coin stack)
      coinsSvg = `
        ${drawSingleCoin(46, 24, 19, 'dCoin')}
        ${drawSingleCoin(28, 37, 19, 'dCoin')}
        ${drawSingleCoin(64, 37, 19, 'dCoin')}
        ${drawSingleCoin(46, 44, 20, 'dCoin')}
        ${drawSingleCoin(32, 59, 19, 'dCoin')}
        ${drawSingleCoin(60, 59, 19, 'dCoin')}
        <path d="M18 18 L20 23 L25 25 L20 27 L18 32 L16 27 L11 25 L16 23 Z" fill="#fef08a"/>
        <path d="M74 16 L75.5 20 L80 21.5 L75.5 23 L74 27 L72.5 23 L68 21.5 L72.5 20 Z" fill="#fef08a"/>
      `;
    }

    return `
      <svg class="daily-reward-art" viewBox="0 0 92 86" aria-hidden="true">
        ${commonDefs}
        ${coinsSvg}
      </svg>
    `;
  }

  private renderDailyStatusBadge(status: 'claimed' | 'claimable' | 'locked'): string {
    if (status === 'claimed') {
      return `
        <span class="daily-status-badge is-check" aria-label="Sudah dituntut">
          <svg width="24" height="24" viewBox="0 0 28 28" fill="none">
            <path d="M6 14.5L11.5 20L22.5 8" stroke="#14532d" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M6 14.5L11.5 20L22.5 8" stroke="#22c55e" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>`;
    }
    if (status === 'locked') {
      return `
        <span class="daily-status-badge is-lock" aria-label="Terkunci">
          <svg width="22" height="24" viewBox="0 0 24 28" fill="none">
            <path d="M6.5 11V8.5a5.5 5.5 0 0 1 11 0V11" stroke="#c2410c" stroke-width="4.2" stroke-linecap="round"/>
            <path d="M6.5 11V8.5a5.5 5.5 0 0 1 11 0V11" stroke="#fdba74" stroke-width="2.2" stroke-linecap="round"/>
            <rect x="3" y="10.5" width="18" height="14" rx="4" fill="#f97316" stroke="#7c2d12" stroke-width="2"/>
            <rect x="5" y="12.5" width="14" height="4" rx="2" fill="#fed7aa" opacity="0.45"/>
            <circle cx="12" cy="17" r="2.2" fill="#7c2d12"/>
            <path d="M12 18.5v2.8" stroke="#7c2d12" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </span>`;
    }
    return '';
  }

  public openRedeemCodeModal(): void {
    const leafCornerSvg = `
      <svg class="redeem-leaf-svg" width="54" height="54" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <path d="M12 46C6 30 16 12 36 10C38 28 28 42 12 46Z" fill="#65a30d" stroke="#1a2e05" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M12 46C20 32 28 22 36 10" stroke="#bef264" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M24 54C26 36 42 24 56 26C52 44 40 54 24 54Z" fill="#84cc16" stroke="#1a2e05" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M24 54C34 44 44 36 56 26" stroke="#ecfccb" stroke-width="1.7" stroke-linecap="round"/>
      </svg>`;

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="redeem-stage" id="redeem-stage" role="dialog" aria-label="Tebus Kod">
        <div class="daily-topbar-wallet">
          <div class="end-coin-wallet" id="redeem-coin-wallet" title="Syiling Anda">
            ${this.renderGoldCoinSvg(22)}
            <span class="coin-wallet-val">${this.game.progress.coins}</span>
          </div>
        </div>
        <div class="redeem-board-wrap">
          <div class="redeem-leaves is-tl">${leafCornerSvg}</div>
          <div class="redeem-leaves is-tr">${leafCornerSvg}</div>
          <div class="redeem-leaves is-bl">${leafCornerSvg}</div>
          <div class="redeem-leaves is-br">${leafCornerSvg}</div>

          <div class="redeem-header-plank">
            <span class="redeem-rivet"></span>
            <h2 class="redeem-header-title">REDEEM A CODE</h2>
            <span class="redeem-rivet"></span>
          </div>

          <button id="redeem-close" class="redeem-close-x" type="button" title="Tutup" aria-label="Tutup">✕</button>

          <div class="redeem-board">
            <span class="redeem-corner-bolt is-tl"></span>
            <span class="redeem-corner-bolt is-tr"></span>
            <span class="redeem-corner-bolt is-bl"></span>
            <span class="redeem-corner-bolt is-br"></span>

            <label class="redeem-label" for="redeem-code-input">ENTER THE CODE BELOW</label>

            <input
              id="redeem-code-input"
              class="redeem-input"
              type="text"
              maxlength="24"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              placeholder="TAIP KOD..."
            />

            <div class="redeem-status-msg" id="redeem-status-msg" aria-live="polite"></div>

            <div class="redeem-btn-row">
              <button id="redeem-codes-btn" class="redeem-action-btn is-purple" type="button">CODES?</button>
              <button id="redeem-submit-btn" class="redeem-action-btn is-green" type="button">SUBMIT</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const stageEl = this.modalEl.querySelector('#redeem-stage') as HTMLElement;
    const walletEl = this.modalEl.querySelector('#redeem-coin-wallet') as HTMLElement;
    const inputEl = this.modalEl.querySelector('#redeem-code-input') as HTMLInputElement;
    const statusEl = this.modalEl.querySelector('#redeem-status-msg') as HTMLElement;
    const submitBtn = this.modalEl.querySelector('#redeem-submit-btn') as HTMLButtonElement;
    const codesBtn = this.modalEl.querySelector('#redeem-codes-btn') as HTMLButtonElement;

    const closeRedeemModal = () => {
      document.querySelectorAll('.fly-coin, .tap-spark').forEach((el) => el.remove());
      this.modalEl.classList.add('hidden');
    };

    this.modalEl.querySelector('#redeem-close')!.addEventListener('click', () => {
      this.audio.playUiClick();
      closeRedeemModal();
    });

    stageEl.addEventListener('click', (e) => {
      if (e.target === stageEl) {
        this.audio.playUiClick();
        closeRedeemModal();
      }
    });

    inputEl.addEventListener('input', () => {
      inputEl.value = inputEl.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });

    const setStatus = (msg: string, tone: 'ok' | 'err' | 'hint') => {
      statusEl.textContent = msg;
      statusEl.classList.remove('is-ok', 'is-err', 'is-hint');
      statusEl.classList.add(`is-${tone}`);
    };

    const handleSubmit = () => {
      const res = this.game.redeemCode(inputEl.value);
      if (res.status === 'success') {
        this.audio.playGiftOpen();
        setStatus(`CODE SUCCESSFULLY REDEEMED (+${res.coinsEarned} SYILING)`, 'ok');
        inputEl.value = '';
        this.spawnTapSparks(submitBtn);
        requestAnimationFrame(() => {
          this.launchCoinShower(statusEl, walletEl, res.coinsBefore, res.coinsEarned);
        });
        const menuCoinEl = this.menuEl.querySelector('#menu-coin-val');
        if (menuCoinEl) {
          menuCoinEl.innerHTML = `${this.renderGoldCoinSvg(20)} ${res.coinsAfter}`;
        }
        return;
      }

      this.audio.playKnockout(false);
      if (res.status === 'already_used') {
        setStatus('KOD INI SUDAH DITEBUS (SEKALI PAKAI SAHAJA)', 'err');
      } else if (res.status === 'empty') {
        setStatus('SILA MASUKKAN KOD TERLEBIH DAHULU', 'err');
      } else {
        setStatus('KOD TIDAK SAH!', 'err');
      }
    };

    submitBtn.addEventListener('click', handleSubmit);
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        handleSubmit();
      }
    });

    codesBtn.addEventListener('click', () => {
      this.audio.playUiClick();
      setStatus('KOD BOLEH DITEBUS SEKALI SAHAJA UNTUK SYILING PERCUMA!', 'hint');
    });

    window.setTimeout(() => inputEl.focus(), 40);
  }

  public openDailyRewardModal(): void {
    const dailyState = this.game.getDailyRewardStatus();
    const smallDays = dailyState.days.slice(0, 6);
    const day7 = dailyState.days[6];

    const renderDayCard = (entry: (typeof dailyState.days)[number], extraClass = '') => {
      const stateClass =
        entry.status === 'claimed'
          ? 'is-claimed'
          : entry.status === 'claimable'
            ? 'is-claimable'
            : 'is-locked';
      const sparkleLayer =
        entry.status === 'claimable'
          ? `<span class="daily-card-spark sp-1" aria-hidden="true">✦</span>
             <span class="daily-card-spark sp-2" aria-hidden="true">✦</span>
             <span class="daily-card-spark sp-3" aria-hidden="true">✦</span>`
          : '';
      return `
        <button
          type="button"
          class="daily-day-card ${stateClass} ${extraClass}"
          data-daily-day="${entry.day}"
          ${entry.status === 'claimable' ? '' : 'aria-disabled="true"'}
        >
          <span class="daily-day-tab">Hari ${entry.day}</span>
          ${sparkleLayer}
          <div class="daily-card-visual">
            ${this.renderDailyCoinIconSvg(entry.tier)}
            <span class="daily-amount">×${entry.coins}</span>
          </div>
          ${this.renderDailyStatusBadge(entry.status)}
        </button>
      `;
    };

    const claimableEntry = dailyState.days.find((d) => d.status === 'claimable');
    const hintText = claimableEntry
      ? `✨ Tekan kad bercahaya untuk tuntut +${claimableEntry.coins} syiling!`
      : '✅ Ganjaran hari ini telah dituntut • Kembali esok!';

    this.modalEl.innerHTML = `
      <div class="daily-reward-stage">
        <div class="daily-topbar-wallet">
          <div class="end-coin-wallet" id="daily-coin-wallet" title="Syiling Anda">
            ${this.renderGoldCoinSvg(22)}
            <span class="coin-wallet-val">${this.game.progress.coins}</span>
          </div>
        </div>

        <div class="daily-reward-shell">
          ${this.renderDailyBowSvg()}
          <div class="daily-ribbon-wing wing-left" aria-hidden="true"></div>
          <div class="daily-ribbon-wing wing-right" aria-hidden="true"></div>
          <div class="daily-ribbon-tail tail-left" aria-hidden="true"></div>
          <div class="daily-ribbon-tail tail-right" aria-hidden="true"></div>

          <div class="daily-banner-ribbon">
            <span>Daily Reward</span>
          </div>

          <div class="daily-card-frame">
            <button id="daily-close" class="daily-close-btn" type="button" title="Tutup" aria-label="Tutup">✕</button>
            <p class="daily-subtitle">Main setiap hari dan dapatkan syiling bonus tambahan</p>

            <div class="daily-grid">
              <div class="daily-grid-left">
                ${smallDays.map((d) => renderDayCard(d)).join('')}
              </div>
              <div class="daily-day-7-slot">
                ${renderDayCard(day7, 'day-7')}
              </div>
            </div>

            <div class="daily-hint-bar" id="daily-hint">${hintText}</div>
          </div>
        </div>
      </div>
    `;
    this.modalEl.classList.remove('hidden');

    const closeDailyModal = () => {
      document.querySelectorAll('.fly-coin, .tap-spark').forEach((el) => el.remove());
      this.modalEl.classList.add('hidden');
      const menuCoinEl = this.menuEl.querySelector('#menu-coin-val');
      if (menuCoinEl) {
        menuCoinEl.innerHTML = `${this.renderGoldCoinSvg(20)} ${this.game.progress.coins}`;
      }
      const dailyBtn = this.menuEl.querySelector('#menu-daily-reward');
      if (dailyBtn && !this.game.getDailyRewardStatus().canClaimToday) {
        dailyBtn.classList.remove('has-claimable');
        dailyBtn.querySelector('.daily-alert-dot')?.remove();
      }
    };

    this.modalEl.querySelector('#daily-close')!.addEventListener('click', () => {
      this.audio.playUiClick();
      closeDailyModal();
    });

    const stageEl = this.modalEl.querySelector('.daily-reward-stage') as HTMLElement | null;
    stageEl?.addEventListener('click', (e) => {
      if (e.target === stageEl) {
        this.audio.playUiClick();
        closeDailyModal();
      }
    });

    const walletEl = this.modalEl.querySelector('#daily-coin-wallet') as HTMLElement;
    const hintEl = this.modalEl.querySelector('#daily-hint') as HTMLElement;

    this.modalEl.querySelectorAll<HTMLButtonElement>('[data-daily-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!btn.classList.contains('is-claimable')) {
          if (btn.classList.contains('is-locked')) {
            this.audio.playKnockout(false);
          }
          return;
        }
        const dayNum = Number(btn.getAttribute('data-daily-day'));
        const curStatus = this.game.getDailyRewardStatus();
        if (!curStatus.canClaimToday || curStatus.claimableDay !== dayNum) return;

        const res = this.game.claimDailyRewardToday();
        if (!res.claimed) return;

        this.audio.playGiftOpen();
        btn.classList.remove('is-claimable');
        btn.classList.add('is-claimed', 'just-claimed');
        btn.setAttribute('aria-disabled', 'true');
        btn.querySelectorAll('.daily-card-spark').forEach((s) => s.remove());
        btn.insertAdjacentHTML('beforeend', this.renderDailyStatusBadge('claimed'));

        hintEl.textContent = `✅ +${res.coinsEarned} syiling berjaya dituntut! Kembali esok untuk ganjaran seterusnya.`;

        const menuCoinEl = this.menuEl.querySelector('#menu-coin-val');
        if (menuCoinEl) {
          menuCoinEl.innerHTML = `${this.renderGoldCoinSvg(20)} ${res.coinsAfter}`;
        }
        const dailyBtn = this.menuEl.querySelector('#menu-daily-reward');
        if (dailyBtn) {
          dailyBtn.classList.remove('has-claimable');
          dailyBtn.querySelector('.daily-alert-dot')?.remove();
        }

        this.spawnTapSparks(btn);
        this.launchCoinShower(btn, walletEl, res.coinsBefore, res.coinsEarned);
      });
    });
  }

  private clearRematchState(): void {
    if (this.rematchIntervalId !== null) {
      window.clearInterval(this.rematchIntervalId);
      this.rematchIntervalId = null;
    }
    this.localRematchRequested = false;
    this.remoteRematchRequested = false;
    this.rematchSecondsLeft = 0;
    this.pendingRematchArenaId = null;
  }

  private showMenuNotice(text: string): void {
    if (this.menuNoticeTimerId !== null) {
      window.clearTimeout(this.menuNoticeTimerId);
      this.menuNoticeTimerId = null;
    }
    document.querySelectorAll('.menu-online-notice').forEach((el) => el.remove());
    const toast = document.createElement('div');
    toast.className = 'menu-online-notice';
    toast.textContent = text;
    this.menuEl.appendChild(toast);
    this.menuNoticeTimerId = window.setTimeout(() => {
      toast.remove();
      this.menuNoticeTimerId = null;
    }, 4200);
  }

  private exitOnlineMatchToMenu(noticeText?: string, notifyPeer = true): void {
    this.clearRematchState();
    this.onlineMatchSummary = null;
    this.onlineStickerStageEl.innerHTML = '';
    this.onlineChatPickerEl.classList.add('hidden');
    document.querySelectorAll('.reward-overlay, .fly-coin, .tap-spark').forEach((el) => el.remove());
    this.modalEl.classList.add('hidden');
    this.hudEl.classList.add('hidden');
    this.onlineCtrl.disconnectSession(notifyPeer);
    this.game.enterIdleMenu();
    this.renderMainMenu();
    this.menuEl.classList.remove('hidden');
    if (noticeText) {
      this.showMenuNotice(noticeText);
    }
  }

  private startOnlineRematch(): void {
    const session = this.onlineCtrl.getSession();
    this.clearRematchState();
    this.onlineMatchSummary = null;
    this.onlineStickerStageEl.innerHTML = '';
    this.onlineChatPickerEl.classList.add('hidden');
    document.querySelectorAll('.reward-overlay, .fly-coin, .tap-spark').forEach((el) => el.remove());
    if (!session) {
      this.exitOnlineMatchToMenu('Sesi dalam talian telah tamat.', false);
      return;
    }
    this.selectedMode = 'vs_online';
    this.game.setOnlineSession(session, (pkt) => this.onlineCtrl.sendPacket(pkt));
    this.launchGame();
  }

  private updateRematchBannerUI(): void {
    const statusEl = this.modalEl.querySelector('#end-rematch-status') as HTMLElement | null;
    const againBtn = this.modalEl.querySelector('#end-again') as HTMLButtonElement | null;
    if (!statusEl || !againBtn) return;

    if (this.localRematchRequested) {
      statusEl.classList.remove('hidden', 'is-incoming');
      statusEl.classList.add('is-waiting');
      statusEl.textContent = 'Menunggu kawan';
      againBtn.disabled = true;
      againBtn.textContent = `⏳ Menunggu (${this.rematchSecondsLeft}s)`;
    } else if (this.remoteRematchRequested) {
      statusEl.classList.remove('hidden', 'is-waiting');
      statusEl.classList.add('is-incoming');
      statusEl.textContent = 'Main Semula';
      againBtn.disabled = false;
      againBtn.textContent = `↻ Main Semula (${this.rematchSecondsLeft}s)`;
    } else {
      statusEl.classList.add('hidden');
      statusEl.classList.remove('is-waiting', 'is-incoming');
      againBtn.disabled = false;
      againBtn.textContent = '↻ Main Semula';
    }
  }

  private startRematchCountdown(seconds = 5): void {
    if (this.rematchIntervalId !== null) {
      window.clearInterval(this.rematchIntervalId);
      this.rematchIntervalId = null;
    }
    this.rematchSecondsLeft = seconds;
    this.updateRematchBannerUI();
    this.rematchIntervalId = window.setInterval(() => {
      this.rematchSecondsLeft -= 1;
      if (this.rematchSecondsLeft <= 0) {
        const waitingLocal = this.localRematchRequested && !this.remoteRematchRequested;
        this.clearRematchState();
        this.exitOnlineMatchToMenu(
          waitingLocal
            ? 'Lawan tidak memberi respon dalam 5 saat — keluar permainan.'
            : 'Permintaan Main Semula tamat tempoh (5s) — keluar permainan.',
          true
        );
        return;
      }
      this.updateRematchBannerUI();
    }, 1000);
  }

  private static readonly STICKER_META: Record<
    OnlineStickerId,
    { emoji: string; text: string; themeClass: string }
  > = {
      noob: { emoji: '😜', text: 'NOOB!', themeClass: 'is-rose' },
      good_job: { emoji: '👍', text: 'GOOD JOB!', themeClass: 'is-emerald' },
      power: { emoji: '⚡', text: 'POWER!', themeClass: 'is-amber' },
      nice_try: { emoji: '👏', text: 'NICE TRY!', themeClass: 'is-sky' },
      cry: { emoji: '😭', text: '', themeClass: 'is-blue' },
      love: { emoji: '😍', text: '', themeClass: 'is-pink' },
    };

  private showOnlineStickerBubble(
    stickerId: OnlineStickerId,
    isSelf: boolean
  ): void {
    const meta = UIManager.STICKER_META[stickerId];
    if (!meta || !this.onlineStickerStageEl) return;

    this.audio.playCoinTick(isSelf ? 4 : 7);

    // Keep at most 1 active bubble per side so screen stays clean
    const sideSel = isSelf ? '.online-sticker-bubble.is-self' : '.online-sticker-bubble.is-opp';
    this.onlineStickerStageEl.querySelectorAll(sideSel).forEach((el) => el.remove());

    const bubble = document.createElement('div');
    bubble.className = `online-sticker-bubble ${meta.themeClass} ${isSelf ? 'is-self' : 'is-opp'}`;
    bubble.innerHTML = `
      <div class="sticker-bubble-face">
        <span class="sticker-bubble-emoji">${meta.emoji}</span>
        ${meta.text ? `<span class="sticker-bubble-text">${meta.text}</span>` : ''}
      </div>
    `;
    this.onlineStickerStageEl.appendChild(bubble);

    window.setTimeout(() => {
      bubble.classList.add('is-fading');
      window.setTimeout(() => bubble.remove(), 260);
    }, 2400);
  }

  private sendOnlineSticker(stickerId: OnlineStickerId): void {
    this.onlineChatPickerEl.classList.add('hidden');
    if (this.selectedMode !== 'vs_online') return;
    const now = Date.now();
    if (now - this.lastStickerSentAt < 750) return;
    this.lastStickerSentAt = now;

    const session = this.onlineCtrl.getSession();
    const senderName = session?.playerName || this.getSavedPlayerName();
    this.showOnlineStickerBubble(stickerId, true);

    if (session?.isLiveRemote) {
      this.onlineCtrl.sendPacket({
        kind: 'chat_sticker',
        stickerId,
        senderName,
      });
    } else if (session && Math.random() < 0.45) {
      const replies: OnlineStickerId[] = ['good_job', 'power', 'nice_try', 'love'];
      const pick = replies[Math.floor(Math.random() * replies.length)];
      window.setTimeout(() => {
        if (this.selectedMode === 'vs_online' && this.game.state !== 'IDLE') {
          this.showOnlineStickerBubble(pick, false);
        }
      }, 950);
    }
  }

  private handleOnlineControlPacket(pkt: OnlineGamePacket): void {
    if (this.selectedMode !== 'vs_online') return;

    if (pkt.kind === 'chat_sticker') {
      this.showOnlineStickerBubble(pkt.stickerId, false);
      return;
    }

    if (pkt.kind === 'rematch_request') {
      if (this.game.state !== 'GAME_OVER') return;
      const session = this.onlineCtrl.getSession();
      if (pkt.arenaId) {
        this.pendingRematchArenaId = pkt.arenaId;
      }
      if (this.localRematchRequested) {
        const nextArena =
          this.pendingRematchArenaId ??
          (session?.role === 'host' ? pickRandomOnlineArenaId() : session?.arenaId ?? pickRandomOnlineArenaId());
        if (session) session.arenaId = nextArena;
        this.onlineCtrl.sendPacket({ kind: 'rematch_accept', arenaId: nextArena });
        this.audio.playMenimpangSuccess();
        this.startOnlineRematch();
        return;
      }
      this.remoteRematchRequested = true;
      if (document.querySelector('.reward-overlay') && this.onlineMatchSummary) {
        document.querySelectorAll('.reward-overlay, .fly-coin, .tap-spark').forEach((el) => el.remove());
        this.renderMatchSummaryModal(this.onlineMatchSummary);
      }
      this.startRematchCountdown(5);
      this.audio.playUiClick();
      return;
    }

    if (pkt.kind === 'rematch_accept') {
      if (this.game.state !== 'GAME_OVER') return;
      const session = this.onlineCtrl.getSession();
      if (session) {
        session.arenaId = pkt.arenaId ?? this.pendingRematchArenaId ?? session.arenaId;
      }
      this.audio.playMenimpangSuccess();
      this.startOnlineRematch();
      return;
    }

    if (pkt.kind === 'rematch_decline' || (pkt.kind === 'opponent_left' && this.game.state === 'GAME_OVER')) {
      this.exitOnlineMatchToMenu('Lawan telah keluar dari permainan.', false);
    }
  }

  public showMatchEnd(summary: MatchEndSummary): void {
    this.clearRematchState();
    this.onlineMatchSummary = this.selectedMode === 'vs_online' ? summary : null;
    if (!summary.won) {
      this.renderMatchSummaryModal(summary);
      return;
    }
    this.showRewardCeremonyOverlay(summary);
  }

  private showRewardCeremonyOverlay(summary: MatchEndSummary): void {
    this.modalEl.classList.add('hidden');
    document.querySelectorAll('.reward-overlay, .fly-coin, .tap-spark').forEach((el) => el.remove());

    const overlay = document.createElement('div');
    overlay.className = 'reward-overlay interactive';

    const isSecret = summary.rewardType === 'secret';
    const isSkin = summary.rewardType === 'skin' && Boolean(summary.unlockedSkin);

    const buildRevealHtml = (): string => {
      if (isSkin || (isSecret && summary.secretOutcome === 'skin' && summary.unlockedSkin)) {
        return `<div class="reward-reveal-card" id="reward-origin">${this.renderSkinUnlockMarkup(summary.unlockedSkin!, summary.coinsEarned)}</div>`;
      }
      return `
        <div class="reward-reveal-card" id="reward-origin">
          <div class="reward-coin-emblem">${this.renderGoldCoinSvg(64)}</div>
          <div class="reward-amount-big">+${summary.coinsEarned} Syiling!</div>
        </div>
      `;
    };

    overlay.innerHTML = `
      <div class="reward-topbar">
        <div class="end-coin-wallet" id="reward-coin-wallet" title="Syiling Anda">
          ${this.renderGoldCoinSvg(22)}
          <span id="end-coin-val">${summary.coinsBefore}</span>
        </div>
      </div>

      <div class="reward-center">
        <div class="reward-sunburst"></div>
        <h2 class="reward-title">${summary.title}</h2>
        <p class="reward-sub">${summary.subtitle}</p>

        ${isSecret
        ? `
            <div id="reward-tap-stage" style="position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;">
              <button class="reward-tap-box" id="reward-tap-box" aria-label="Tekan kotak hadiah untuk buka">
                <div class="gift-glow-core" id="gift-glow-core"></div>
                <svg class="secret-gift-svg" viewBox="0 0 120 120" aria-hidden="true">
                  <defs>
                    <linearGradient id="giftBodyGrad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stop-color="#f43f5e"/>
                      <stop offset="100%" stop-color="#881337"/>
                    </linearGradient>
                    <linearGradient id="giftGoldGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color="#fef08a"/>
                      <stop offset="100%" stop-color="#d97706"/>
                    </linearGradient>
                  </defs>
                  <g id="secret-gift-base">
                    <rect x="22" y="50" width="76" height="54" rx="8" fill="url(#giftBodyGrad)" stroke="#fef08a" stroke-width="2.5"/>
                    <rect x="53" y="50" width="14" height="54" fill="url(#giftGoldGrad)"/>
                    <rect x="22" y="50" width="76" height="7" fill="rgba(0,0,0,0.22)"/>
                    <circle cx="60" cy="77" r="12" fill="#fef08a" stroke="#92400e" stroke-width="2"/>
                    <text x="60" y="82" text-anchor="middle" font-size="14" font-weight="900" fill="#92400e">?</text>
                  </g>
                  <g id="secret-gift-lid">
                    <rect x="16" y="34" width="88" height="17" rx="5" fill="#e11d48" stroke="#fef08a" stroke-width="2.5"/>
                    <rect x="52" y="34" width="16" height="17" fill="url(#giftGoldGrad)"/>
                    <path d="M60 34c-12-18-30-10-18 0M60 34c12-18 30-10 18 0" fill="none" stroke="#fde047" stroke-width="5" stroke-linecap="round"/>
                  </g>
                </svg>
              </button>
              <div class="tap-pips-row" id="tap-pips-row">
                <span class="tap-pip"></span>
                <span class="tap-pip"></span>
                <span class="tap-pip"></span>
                <span class="tap-pip"></span>
                <span class="tap-pip"></span>
              </div>
              <div class="tap-hint-pill" id="tap-hint-pill">👆 Tekan hadiah banyak kali untuk buka! (0/5)</div>
            </div>
            <div id="reward-reveal-slot" class="hidden" style="position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;"></div>
          `
        : `<div id="reward-reveal-slot" style="position:relative;z-index:2;display:flex;flex-direction:column;align-items:center;">${buildRevealHtml()}</div>`
      }

        <button id="reward-continue-btn" class="btn-trad btn-trad-primary ${isSecret ? 'hidden' : ''}" style="position:relative;z-index:2;min-width:210px;justify-content:center;padding:12px 26px;">
          <span>▶ Teruskan</span>
        </button>
      </div>
    `;

    const fxHost = this.root;
    fxHost.appendChild(overlay);

    const walletEl = overlay.querySelector('#reward-coin-wallet') as HTMLElement;
    const continueBtn = overlay.querySelector('#reward-continue-btn') as HTMLButtonElement;

    if (isSecret) {
      const tapStageEl = overlay.querySelector('#reward-tap-stage') as HTMLElement;
      const tapBoxEl = overlay.querySelector('#reward-tap-box') as HTMLButtonElement;
      const lidEl = overlay.querySelector('#secret-gift-lid') as SVGElement | null;
      const glowEl = overlay.querySelector('#gift-glow-core') as HTMLElement | null;
      const pips = Array.from(overlay.querySelectorAll('#tap-pips-row .tap-pip'));
      const hintEl = overlay.querySelector('#tap-hint-pill') as HTMLElement;
      const revealSlot = overlay.querySelector('#reward-reveal-slot') as HTMLElement;

      let taps = 0;
      const requiredTaps = 5;
      let opened = false;

      tapBoxEl.addEventListener('click', () => {
        if (opened) return;
        taps++;
        this.audio.playCoinTick(taps * 2);
        this.spawnTapSparks(tapBoxEl);

        tapBoxEl.classList.remove('is-hit');
        void tapBoxEl.offsetWidth;
        tapBoxEl.classList.add('is-hit');

        const p = Math.min(1, taps / requiredTaps);
        pips.forEach((pip, idx) => pip.classList.toggle('lit', idx < taps));
        hintEl.textContent =
          taps < requiredTaps
            ? `👆 Lagi! Tekan untuk buka (${taps}/${requiredTaps})`
            : '🎉 Terbuka!';

        if (lidEl) {
          lidEl.style.transform = `translateY(${(-p * 20).toFixed(1)}px) rotate(${(-p * 18).toFixed(1)}deg)`;
        }
        if (glowEl) {
          glowEl.style.opacity = String(0.35 + p * 0.65);
          glowEl.style.transform = `scale(${(1 + p * 0.45).toFixed(2)})`;
        }

        if (taps >= requiredTaps) {
          opened = true;
          this.audio.playGiftOpen();
          window.setTimeout(() => {
            if (!fxHost.contains(overlay)) return;
            tapStageEl.classList.add('hidden');
            revealSlot.classList.remove('hidden');
            revealSlot.innerHTML = buildRevealHtml();
            continueBtn.classList.remove('hidden');

            const originEl = revealSlot.querySelector('#reward-origin') as HTMLElement | null;
            if (originEl && summary.coinsEarned > 0) {
              requestAnimationFrame(() => {
                this.launchCoinShower(originEl, walletEl, summary.coinsBefore, summary.coinsEarned);
              });
            }
          }, 180);
        }
      });
    } else {
      if (isSkin) {
        this.audio.playGiftOpen();
      }
      const originEl = overlay.querySelector('#reward-origin') as HTMLElement | null;
      if (originEl && summary.coinsEarned > 0) {
        requestAnimationFrame(() => {
          this.launchCoinShower(originEl, walletEl, summary.coinsBefore, summary.coinsEarned);
        });
      }
    }

    continueBtn.addEventListener('click', () => {
      this.audio.playUiClick();
      document.querySelectorAll('.fly-coin, .tap-spark').forEach((el) => el.remove());
      overlay.remove();
      this.renderMatchSummaryModal(summary);
    });
  }

  private renderMatchSummaryModal(summary: MatchEndSummary): void {
    const isTourn = typeof summary.tournamentStage === 'number';
    const nextStage = isTourn
      ? Math.min(TOURNAMENT_STAGES.length, summary.tournamentStage! + 1)
      : null;
    const canAdvanceNext =
      Boolean(
        isTourn &&
        summary.won &&
        nextStage &&
        summary.tournamentStage! < TOURNAMENT_STAGES.length
      );
    const starsHtml =
      typeof summary.starsEarned === 'number' && summary.starsEarned > 0
        ? `<div class="end-stars-row">${[1, 2, 3]
          .map((n) => `<span class="${n <= summary.starsEarned! ? 'lit' : ''}">★</span>`)
          .join('')}</div>`
        : '';

    const coinChipSvg = `
      <svg class="end-coin-svg" viewBox="0 0 28 28" aria-hidden="true">
        <defs>
          <radialGradient id="endCoinG" cx="32%" cy="28%" r="72%">
            <stop offset="0%" stop-color="#fffbeb"/>
            <stop offset="38%" stop-color="#fde047"/>
            <stop offset="82%" stop-color="#f59e0b"/>
            <stop offset="100%" stop-color="#92400e"/>
          </radialGradient>
        </defs>
        <circle cx="14" cy="14" r="12.5" fill="url(#endCoinG)" stroke="#fef9c3" stroke-width="1.6"/>
        <circle cx="14" cy="14" r="8.6" fill="none" stroke="#b45309" stroke-width="1.4"/>
        <polygon points="14,8.2 15.8,11.8 19.8,12.4 16.9,15.2 17.6,19.2 14,17.3 10.4,19.2 11.1,15.2 8.2,12.4 12.2,11.8" fill="#fef08a" stroke="#92400e" stroke-width="1"/>
      </svg>`;

    const trophyCrestSvg = summary.won
      ? `
        <svg class="end-crest-svg" viewBox="0 0 96 96" aria-hidden="true">
          <defs>
            <linearGradient id="trCupG" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#fffbeb"/>
              <stop offset="35%" stop-color="#fde047"/>
              <stop offset="78%" stop-color="#f59e0b"/>
              <stop offset="100%" stop-color="#b45309"/>
            </linearGradient>
            <linearGradient id="trPedG" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#e11d48"/>
              <stop offset="100%" stop-color="#7f1d1d"/>
            </linearGradient>
          </defs>
          <!-- Laurel leaves -->
          <path d="M22 66 C11 54, 10 34, 22 20 C19 34, 20 48, 28 60 Z" fill="#fde047" opacity="0.88"/>
          <path d="M74 66 C85 54, 86 34, 74 20 C77 34, 76 48, 68 60 Z" fill="#fde047" opacity="0.88"/>
          <!-- Trophy handles -->
          <path d="M30 24 C17 24, 17 44, 31 46" fill="none" stroke="#f59e0b" stroke-width="4.5" stroke-linecap="round"/>
          <path d="M66 24 C79 24, 79 44, 65 46" fill="none" stroke="#f59e0b" stroke-width="4.5" stroke-linecap="round"/>
          <!-- Trophy cup -->
          <path d="M28 18 H68 L64 44 C62 54, 55 60, 48 60 C41 60, 34 54, 32 44 Z" fill="url(#trCupG)" stroke="#fef9c3" stroke-width="2" stroke-linejoin="round"/>
          <path d="M48 60 V70" stroke="#d97706" stroke-width="6" stroke-linecap="round"/>
          <!-- Trophy star -->
          <polygon points="48,27 50.8,33 57.4,34 52.6,38.6 53.8,45 48,41.8 42.2,45 43.4,38.6 38.6,34 45.2,33" fill="#fffbeb" stroke="#b45309" stroke-width="1.2"/>
          <!-- Pedestal -->
          <rect x="31" y="70" width="34" height="12" rx="4" fill="url(#trPedG)" stroke="#fde047" stroke-width="1.8"/>
          <rect x="39" y="74" width="18" height="4" rx="1.5" fill="#fde047"/>
          <!-- Sparkles -->
          <path d="M18 14 L19.5 18 L23.5 19.5 L19.5 21 L18 25 L16.5 21 L12.5 19.5 L16.5 18 Z" fill="#fef08a"/>
          <path d="M78 12 L79.3 15.5 L82.8 16.8 L79.3 18.1 L78 21.6 L76.7 18.1 L73.2 16.8 L76.7 15.5 Z" fill="#fde047"/>
        </svg>`
      : `
        <svg class="end-crest-svg" viewBox="0 0 96 96" aria-hidden="true">
          <circle cx="48" cy="48" r="32" fill="#450a0a" stroke="#fb7185" stroke-width="3"/>
          <circle cx="48" cy="48" r="22" fill="#991b1b" stroke="#fef2f2" stroke-width="3"/>
          <circle cx="48" cy="48" r="11" fill="#fde047" stroke="#7f1d1d" stroke-width="2.5"/>
          <path d="M68 24 L50 42" stroke="#fef08a" stroke-width="4" stroke-linecap="round"/>
          <polygon points="46,46 53,43 49,39" fill="#fef08a"/>
        </svg>`;

    const ganjaranMarkup =
      summary.won && summary.unlockedSkin
        ? `<span class="end-stat-val reward-skin-val"><img class="end-stat-cap-icon" src="${getCapThumbnailUrl(summary.unlockedSkin)}" alt="" />${summary.unlockedSkin.name}</span>`
        : `<span class="end-stat-val reward-coin-val">+${summary.coinsEarned} ${coinChipSvg}</span>`;

    const primaryHtml = canAdvanceNext
      ? `<button id="end-next-stage" class="btn-end btn-end-primary">▶ Tahap ${nextStage}</button>`
      : `<button id="end-again" class="btn-end btn-end-primary">↻ Main Semula</button>`;

    const secondaryButtons: string[] = [];
    if (isTourn) {
      secondaryButtons.push('<button id="end-tourn-map" class="btn-end">🗺 Peta Kejohanan</button>');
    }
    if (canAdvanceNext) {
      secondaryButtons.push('<button id="end-again" class="btn-end">↻ Main Semula</button>');
    }

    this.modalEl.classList.remove('hidden');
    this.modalEl.innerHTML = `
      <div class="end-summary-wrap">
        <button id="end-close-x" class="btn-hud btn-hud-icon end-close-x" type="button" title="Keluar Permainan" aria-label="Keluar Permainan">✕</button>
        <div class="end-hero-glow ${summary.won ? 'is-win' : 'is-miss'}"></div>
        ${summary.won ? '<div class="end-sunburst" aria-hidden="true"></div>' : ''}
        <div class="end-trophy-badge ${summary.won ? 'is-win' : 'is-miss'}">${trophyCrestSvg}</div>
        ${starsHtml}
        <h2 class="end-hero-title ${summary.won ? 'is-win' : 'is-miss'}">${summary.title}</h2>
        <div class="end-title-ornament" aria-hidden="true"><span>◆</span></div>
        <p class="end-hero-sub">${summary.subtitle}</p>

        <div class="end-stats-grid" id="end-stats-card">
          <div class="end-stat-tile is-score">
            <span class="end-stat-label">${summary.aiScore > 0 || isTourn ? 'YOU' : 'MATA'}</span>
            <span class="end-stat-val is-cyan">${summary.score}</span>
          </div>
          ${summary.aiScore > 0 || summary.onlineSubMode
        ? `<div class="end-stat-tile is-opp">
                  <span class="end-stat-label">${isTourn && summary.opponentName ? summary.opponentName.toUpperCase() : isTourn || summary.onlineSubMode ? 'LAWAN' : 'BOT'}</span>
                  <span class="end-stat-val is-rose">${summary.aiScore}</span>
                </div>`
        : ''
      }
          <div class="end-stat-tile is-reward">
            <span class="end-stat-label">GANJARAN</span>
            ${ganjaranMarkup}
          </div>
        </div>

        <div id="end-rematch-status" class="end-rematch-banner hidden"></div>

        <div class="end-actions">
          <div class="end-primary-row">
            ${primaryHtml}
            <button id="end-menu" class="btn-end btn-end-home-icon" title="Menu Utama" aria-label="Menu Utama">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M3 10.8L12 3.2L21 10.8V20.2C21 20.9 20.4 21.5 19.7 21.5H14.8V15.2H9.2V21.5H4.3C3.6 21.5 3 20.9 3 20.2V10.8Z" fill="#fde047" stroke="#451a03" stroke-width="1.6" stroke-linejoin="round"/>
              </svg>
            </button>
          </div>
          ${secondaryButtons.length > 0
        ? `<div class="end-actions-row ${secondaryButtons.length === 1 ? 'single' : ''}">${secondaryButtons.join('')}</div>`
        : ''
      }
        </div>
      </div>
    `;

    this.updateRematchBannerUI();

    const exitToMainMenu = () => {
      this.audio.playUiClick();
      if (this.selectedMode === 'vs_online') {
        this.exitOnlineMatchToMenu(undefined, true);
        return;
      }
      this.modalEl.classList.add('hidden');
      this.hudEl.classList.add('hidden');
      this.onlineCtrl.disconnectSession();
      this.game.enterIdleMenu();
      this.renderMainMenu();
      this.menuEl.classList.remove('hidden');
    };

    this.modalEl.querySelector('#end-close-x')!.addEventListener('click', exitToMainMenu);
    this.modalEl.querySelector('#end-next-stage')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.selectedMode = 'vs_tournament';
      this.showTournamentVsIntro(nextStage!);
    });
    this.modalEl.querySelector('#end-tourn-map')?.addEventListener('click', () => {
      this.audio.playUiClick();
      this.hudEl.classList.add('hidden');
      this.game.enterIdleMenu();
      this.renderMainMenu();
      this.menuEl.classList.remove('hidden');
      this.openTournamentMapModal();
    });
    this.modalEl.querySelector('#end-again')!.addEventListener('click', () => {
      if (this.selectedMode === 'vs_online') {
        this.audio.playUiClick();
        const session = this.onlineCtrl.getSession();
        if (summary.opponentLeft || !session) {
          this.exitOnlineMatchToMenu('Lawan telah meninggalkan perlawanan.', false);
          return;
        }
        if (!session.isLiveRemote) {
          session.arenaId = pickRandomOnlineArenaId();
          this.startOnlineRematch();
          return;
        }
        if (this.localRematchRequested) return;
        if (this.remoteRematchRequested) {
          const nextArena =
            this.pendingRematchArenaId ??
            (session.role === 'host' ? pickRandomOnlineArenaId() : session.arenaId);
          session.arenaId = nextArena;
          this.onlineCtrl.sendPacket({ kind: 'rematch_accept', arenaId: nextArena });
          this.audio.playMenimpangSuccess();
          this.startOnlineRematch();
          return;
        }
        this.localRematchRequested = true;
        const proposedArena =
          session.role === 'host' ? pickRandomOnlineArenaId() : undefined;
        if (proposedArena) {
          this.pendingRematchArenaId = proposedArena;
          session.arenaId = proposedArena;
        }
        this.onlineCtrl.sendPacket({ kind: 'rematch_request', arenaId: proposedArena });
        this.startRematchCountdown(5);
        return;
      }
      this.launchGame(summary.tournamentStage);
    });
    this.modalEl.querySelector('#end-menu')!.addEventListener('click', exitToMainMenu);
  }

  public updateHud(hud: CeperHUDState): void {
    if (hud.state === 'IDLE') return;

    if (hud.state === 'PAUSED') {
      if (this.modalEl.classList.contains('hidden')) {
        this.openPauseModal();
      }
      return;
    }

    this.turnCardEl.classList.toggle('ai-turn', !hud.isPlayerTurn);
    this.phaseBadgeEl.textContent = hud.phaseTitleBM;

    const hasOpponent =
      hud.mode === 'vs_komputer' || hud.mode === 'vs_tournament' || hud.mode === 'vs_online';
    const oppTitle =
      hud.mode === 'vs_tournament' || hud.mode === 'vs_online'
        ? hud.opponentName.toUpperCase()
        : 'BOT';
    const roundValHtml =
      typeof hud.totalRounds === 'number'
        ? `${hud.round}<span class="score-sub">/${hud.totalRounds}</span>`
        : `${hud.round}`;

    const nextScoreHtml = hasOpponent
      ? `
      <div class="score-block">
        <span class="score-label">PUSINGAN</span>
        <span class="score-val" style="color:#fef3c7;">${roundValHtml}</span>
      </div>
      <div class="score-block score-block-hero">
        <span class="score-label">YOU</span>
        <span class="score-val" style="color:#67e8f9;">${hud.score}</span>
      </div>
      <div class="score-vs-block" aria-hidden="true">
        <span class="score-vs-pill">VS</span>
      </div>
      <div class="score-block score-block-hero score-block-opp">
        <span class="score-label">${oppTitle}</span>
        <span class="score-val" style="color:#fda4af;">${hud.aiScore}</span>
      </div>
      <div class="score-block">
        <span class="score-label">MENIMPANG</span>
        <span class="score-val" style="color:#fdba74;">${hud.menimpangSuccessCount}${hud.menimpangCombo > 1 ? `<span class="combo-tag">x${hud.menimpangCombo}</span>` : ''}</span>
      </div>
    `
      : `
      <div class="score-block">
        <span class="score-label">PUSINGAN</span>
        <span class="score-val" style="color:#fef3c7;">${roundValHtml}</span>
      </div>
      <div class="score-block score-block-hero">
        <span class="score-label">YOU</span>
        <span class="score-val" style="color:#67e8f9;">${hud.score}</span>
      </div>
      <div class="score-block">
        <span class="score-label">MENIMPANG</span>
        <span class="score-val" style="color:#fdba74;">${hud.menimpangSuccessCount}${hud.menimpangCombo > 1 ? `<span class="combo-tag">x${hud.menimpangCombo}</span>` : ''}</span>
      </div>
    `;
    if (this.lastScoreHtml !== nextScoreHtml) {
      this.lastScoreHtml = nextScoreHtml;
      this.scoreboardEl.innerHTML = nextScoreHtml;
    }

    // Highlight active circular controller button: Bawah vs Lambung
    const isLob = hud.elevationDegrees >= 10;
    this.shotLowBtnEl.classList.toggle('active-low', !isLob);
    this.shotLobBtnEl.classList.toggle('active-lob', isLob);

    if (hud.bannerBM) {
      if (this.lastBannerRendered !== hud.bannerBM) {
        this.lastBannerRendered = hud.bannerBM;
        const isNegative =
          hud.bannerBM.includes('SALAH') ||
          hud.bannerBM.includes('TIDAK KENA') ||
          hud.bannerBM.includes('GAGAL') ||
          hud.bannerBM.includes('GARIP') ||
          hud.bannerBM.includes('TERLEPAS') ||
          hud.bannerBM.includes('melanggar');
        const isPositive =
          hud.bannerBM.includes('BAAM!') ||
          hud.bannerBM.includes('TEPAT KENA') ||
          hud.bannerBM.includes('MENIMPANG BERJAYA') ||
          hud.bannerBM.includes('PENUH') ||
          hud.bannerBM.includes('SAMBUT') ||
          hud.bannerBM.includes('LAMBUNG RENDAH');

        const variant = isNegative ? 'comic-miss' : isPositive ? 'comic-win' : '';
        const span = document.createElement('span');
        span.className = `comic-text ${variant}`;
        span.setAttribute('data-text', hud.bannerBM);
        span.textContent = hud.bannerBM;

        this.bannerEl.innerHTML = '';
        this.bannerEl.appendChild(span);

        // Retrigger comicPop animation cleanly
        this.bannerEl.classList.remove('hidden');
        this.bannerEl.style.animation = 'none';
        void this.bannerEl.offsetWidth;
        this.bannerEl.style.animation = '';
      } else {
        this.bannerEl.classList.remove('hidden');
      }
    } else {
      this.lastBannerRendered = null;
      this.bannerEl.classList.add('hidden');
    }

    const showCancel =
      hud.isDraggingAim && (hud.state === 'SHOOTING' || hud.state === 'MENIMPANG');
    this.aimCancelBtnEl.classList.toggle('hidden', !showCancel);
    this.aimCancelBtnEl.classList.toggle('hovered', showCancel && hud.isAimCancelHovered);

    this.powerFillEl.style.width =
      hud.isDraggingAim && hud.isAimCancelHovered ? '0%' : `${hud.powerPercent}%`;
    const oppLabel =
      hud.mode === 'vs_tournament' || hud.mode === 'vs_online' ? hud.opponentName : 'Bot';
    if (hud.state === 'CAP_SCATTER') {
      this.powerTextEl.textContent = 'Melambung & menyelerak 5 ceper atas tanah...';
    } else if (hud.state === 'TWO_OVERLAP_JUMP') {
      this.powerTextEl.textContent = hud.twoOverlapJumping
        ? 'Ceper sedang melompat untuk berpisah...'
        : hud.isPlayerTurn
          ? '2 ceper bertindih! Tekan Lompat Ceper supaya tidak bertindih'
          : `2 ceper bertindih — ${oppLabel} melompatkan ceper...`;
    } else if (hud.state === 'JAMBAN_ARRANGE') {
      this.powerTextEl.textContent = hud.jambanArranged
        ? 'Susunan Jamban siap dibentuk!'
        : hud.isPlayerTurn
          ? '3 ceper bertindih! Tekan Susun Jamban untuk susun semula'
          : `${oppLabel} sedang menyusun Jamban...`;
    } else if (hud.state === 'CAP_SELECTION') {
      this.powerTextEl.textContent = hud.isPlayerTurn
        ? 'Klik 1 daripada 5 ceper untuk dibuang keluar (4 ceper tinggal berpasangan)'
        : `${oppLabel} sedang memilih 1 ceper untuk dibuang...`;
    } else if (hud.isDraggingAim && hud.isAimCancelHovered) {
      this.powerTextEl.textContent = 'Lepaskan di butang merah untuk BATAL tembakan!';
    } else if (hud.isDraggingAim && hud.powerPercent > 0) {
      const modeLabel = hud.elevationDegrees >= 10 ? 'Songket' : 'Bawah';
      this.powerTextEl.textContent = `Kuasa ${hud.powerPercent}% • Arah ${hud.aimAngleDegrees}° • ${modeLabel}`;
    } else if (hud.state === 'COLLISION_CHECK') {
      if (hud.menimpangEval && hud.menimpangEval.isOverlapping && hud.menimpangEval.isAbove) {
        const pct = Math.round(hud.menimpangEval.stabilityProgress * 100);
        this.powerTextEl.textContent = `Menilai Kestabilan Menimpang... ${pct}%`;
      } else {
        this.powerTextEl.textContent = 'Ceper sedang bergerak...';
      }
    } else if (hud.state === 'MENIMBANG') {
      if (hud.menimbangStage === 'ready') {
        this.powerTextEl.textContent = hud.isPlayerTurn
          ? `Tekan LAMBUNG (+${hud.menimbangPointsPerCap} mata/ceper)`
          : `${oppLabel} bersiap...`;
      } else if (hud.menimbangStage === 'metering') {
        this.powerTextEl.textContent = hud.isPlayerTurn
          ? hud.menimbangMeterInGreen
            ? '🟢 ZON HIJAU! Tekan LEPAS!'
            : '🟠 Tekan di ZON HIJAU'
          : `${oppLabel} menyukat...`;
      } else if (hud.menimbangStage === 'capture_ready') {
        this.powerTextEl.textContent = hud.isPlayerTurn
          ? `Tekan TANGKAP untuk tangkap ${hud.menimbangCaughtCount} ceper!`
          : `${oppLabel} bersiap menangkap...`;
      } else if (hud.menimbangStage === 'capturing') {
        this.powerTextEl.textContent = 'Menangkap ceper...';
      } else if (hud.menimbangStage === 'tossing' || hud.menimbangStage === 'catching') {
        this.powerTextEl.textContent = hud.isPlayerTurn
          ? 'Gerakkan tangan untuk sambut'
          : `${oppLabel} menyambut...`;
      } else {
        this.powerTextEl.textContent = `Sambut ${hud.menimbangCaughtCount}/${hud.menimbangTotalCaps} (+${hud.menimbangEarnedPoints} mata)`;
      }
    } else if (!hud.isPlayerTurn) {
      this.powerTextEl.textContent =
        hud.phaseTitleBM === 'MENIMPANG'
          ? `${oppLabel} sedang cuba menimpang...`
          : `${oppLabel} sedang membidik...`;
    } else if (hud.phaseTitleBM === 'MENIMPANG') {
      this.powerTextEl.textContent = 'MENIMPANG: Jentik supaya bertindih atas sasaran!';
    } else {
      this.powerTextEl.textContent = 'Tarik dari ceper biru untuk tembak ceper pasangan kuning';
    }

    const showOnlineWait = hud.mode === 'vs_online' && !hud.isPlayerTurn;
    this.oppTurnPillEl.classList.toggle('hidden', !showOnlineWait);
    if (showOnlineWait) {
      this.oppTurnPillEl.textContent = `⏳ GILIRAN LAWAN`;
    }

    const showToxic = Boolean(hud.toxicActive) && hud.isPlayerTurn;
    this.toxicPillEl.classList.toggle('hidden', !showToxic);

    // Shooting buttons & power meter only appear when active human player can shoot
    const canHumanPlay = hud.isPlayerTurn;
    const canUseHand =
      (hud.state === 'SHOOTING' || hud.state === 'MENIMPANG') && canHumanPlay;
    this.ctrlPadEl.classList.toggle('hud-ctrl-hidden', !canUseHand);
    this.powerTrackEl.classList.toggle('hidden', !canUseHand);
    this.controlsHintEl.classList.toggle('hidden', !canUseHand);
    this.handBtnEl.classList.toggle('hidden', !canUseHand);
    this.handBtnEl.classList.toggle('active-hand', hud.isPlacingHand || hud.handPlaced);
    this.handBtnIconEl.textContent = hud.isPlacingHand ? '✕' : '🖐';
    this.handBtnLabelEl.textContent = hud.isPlacingHand
      ? 'Tutup'
      : hud.handPlaced
        ? 'Alih'
        : 'Tangan';
    this.handEditBtnEl.classList.toggle('hidden', !canUseHand || !hud.handPlaced || hud.isPlacingHand);
    const showJump =
      hud.state === 'TWO_OVERLAP_JUMP' && !hud.twoOverlapJumping && canHumanPlay;
    this.jumpOverlapBtnEl.classList.toggle('hidden', !showJump);
    if (showJump && hud.overlapButtonPos) {
      this.jumpOverlapBtnEl.style.left = `${hud.overlapButtonPos.xPct}%`;
      this.jumpOverlapBtnEl.style.top = `${hud.overlapButtonPos.yPct}%`;
    }
    const showJamban =
      hud.state === 'JAMBAN_ARRANGE' && !hud.jambanArranged && canHumanPlay;
    this.jambanBtnEl.classList.toggle('hidden', !showJamban);
    if (showJamban && hud.overlapButtonPos) {
      this.jambanBtnEl.style.left = `${hud.overlapButtonPos.xPct}%`;
      this.jambanBtnEl.style.top = `${hud.overlapButtonPos.yPct}%`;
    }
    const inMenimbang = hud.state === 'MENIMBANG';
    const isCaptureReady = inMenimbang && hud.menimbangStage === 'capture_ready';
    const showLambungBtn =
      inMenimbang &&
      (hud.menimbangStage === 'ready' ||
        hud.menimbangStage === 'metering' ||
        isCaptureReady) &&
      canHumanPlay;
    this.menimbangLambungBtnEl.classList.toggle('hidden', !showLambungBtn);
    this.menimbangLambungBtnEl.classList.toggle(
      'is-metering',
      inMenimbang && hud.menimbangStage === 'metering'
    );
    this.menimbangLambungBtnEl.classList.toggle(
      'in-green',
      inMenimbang && hud.menimbangStage === 'metering' && hud.menimbangMeterInGreen
    );
    this.menimbangLambungBtnEl.classList.toggle('is-tangkap', isCaptureReady);
    this.menimbangLambungTextEl.textContent = isCaptureReady
      ? '✊ TANGKAP'
      : hud.menimbangStage === 'metering'
        ? 'LEPAS!'
        : 'LAMBUNG';

    const showMeter = inMenimbang && hud.menimbangStage === 'metering';
    this.menimbangMeterWrapEl.classList.toggle('hidden', !showMeter);
    if (showMeter) {
      this.menimbangMeterNeedleEl.style.left = `${(hud.menimbangMeterValue * 100).toFixed(1)}%`;
      this.menimbangMeterNeedleEl.classList.toggle('in-green', hud.menimbangMeterInGreen);
    }

    this.handBarEl.classList.toggle('hidden', !hud.isPlacingHand);
    const isOnlineMatch = hud.mode === 'vs_online' && hud.state !== 'GAME_OVER';
    this.onlineChatDockEl.classList.toggle('hidden', !isOnlineMatch);
    if (!isOnlineMatch) {
      this.onlineChatPickerEl.classList.add('hidden');
    }

    if (hud.isPlacingHand) {
      this.handSaveBtnEl.classList.toggle('hidden', !hud.isEditingHand);
      this.handRemoveBarBtnEl.classList.toggle('hidden', !hud.handPlaced);
      this.powerTextEl.textContent = !hud.handValid
        ? '✕ Jauhkan tangan dari ceper lain'
        : hud.isEditingHand
          ? 'Seret atas gelanggang untuk alih • Q / E pusing'
          : 'Klik ruang kosong • Q / E pusing';
    }
  }
}
