import * as THREE from 'three';
import {
  ArenaDefinition,
  ArenaId,
  CapPoseSnapshot,
  CeperHUDState,
  FlickParameters,
  GameSettings,
  GameState,
  MatchEndSummary,
  MenimpangEvaluation,
  OnlineGamePacket,
  OnlineMatchSession,
  PlayerProgress,
  PlayMode,
  PracticeVariant,
  ReplayFrame,
  RewardType,
  ScoringRulesConfig,
} from '../types/game';
import {
  getCapSkin,
  getHighestValueOwnedSkinId,
  pickMostExpensiveOnlineSkinId,
} from '../data/caps';
import { getArena } from '../data/environments';
import {
  applyTournamentResult,
  calculateTournamentStars,
  getEffectiveTournamentRewardType,
  getTournamentStage,
  getTournamentStageRewardOptions,
  resolveWinReward,
} from '../data/tournament';
import {
  claimDailyReward,
  DailyRewardClaimResult,
  DailyRewardState,
  getDailyRewardState,
} from '../data/dailyReward';
import { redeemPromoCode, RedeemCodeResult } from '../data/redeemCodes';
import { CeperPhysics, CollisionEventInfo } from './CeperPhysics';
import { trackGameEvent } from '../utils/analytics';
import { CeperCap, CeperController } from './CeperController';
import { TargetSelectionManager } from './TargetSelectionManager';
import { MenimpangDetector } from './MenimpangDetector';
import { BossTurnPlan, getSmartAiPlanConfig, planBossStage8Turn } from './BossAiPlanner';
import { ToxicSlimeController } from './ToxicSlimeController';
import { ScoringManager } from './ScoringManager';
import { EnvironmentManager } from './EnvironmentManager';
import { ShootingController } from './ShootingController';
import { CameraController } from './CameraController';
import { AudioManager } from './AudioManager';
import { ParticleSystem } from './ParticleSystem';
import { HandBarrierController } from './HandBarrierController';
import { MENIMBANG_HAND_Y, MenimbangController } from './MenimbangController';
import { MenuShowcaseManager } from './MenuShowcaseManager';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { evaluateGaripCollision, GaripReason } from './GaripRule';
import { mapClientPointToViewportNdc } from '../utils/device';
import { isMobileDevice } from '../utils/device';

const STORAGE_PROGRESS_KEY = 'ceper_legends_progress_bm_v1';
const STORAGE_SETTINGS_KEY = 'ceper_legends_settings_bm_v1';
const STORAGE_RULES_KEY = 'ceper_legends_rules_bm_v2';

export class GameStateManager {
  private physics: CeperPhysics;
  private ceperCtrl: CeperController;
  private targetMgr: TargetSelectionManager;
  private menimpangDetector: MenimpangDetector;
  public scoring: ScoringManager;
  private envMgr: EnvironmentManager;
  private shootCtrl: ShootingController;
  private cameraCtrl: CameraController;
  private audio: AudioManager;
  private particles: ParticleSystem;
  private handCtrl: HandBarrierController;
  private menimbangCtrl: MenimbangController;
  private menuShowcase: MenuShowcaseManager;
  private toxicCtrl: ToxicSlimeController;

  public state: GameState = 'IDLE';
  private prePauseState: GameState = 'SHOOTING';
  public mode: PlayMode = 'vs_komputer';
  public practiceVariant: PracticeVariant = 'biasa';
  public activeTournamentStage = 1;
  public arena: ArenaDefinition = getArena('kampung');

  private isPlayerTurn = true;
  private inMenimpangPhase = false;
  private pendingMenimbang = false;
  private menimbangEarnedThisRound = 0;
  private jambanArranged = false;
  private twoOverlapJumping = false;
  private overlappingTwoCaps: CeperCap[] = [];
  private jambanOverlapCaps: CeperCap[] = [];
  private playerCap: CeperCap | null = null;

  private retriesLeft = 2;
  private stateTimer = 0;
  private pendingAiPlan: BossTurnPlan | null = null;
  private maghribSpokenThisMatch = false;
  private simElapsed = 0;
  private pulseTime = 0;
  private bannerBM: string | null = null;
  private bannerTimer = 0;

  // Collision tracking for the active shot
  private firstHitTargetCap: CeperCap | null = null;
  private hitSelectedTarget = false;
  private shooterBounced = false;
  private isGarip = false;
  private garipReason: GaripReason = 'none';
  private lastMenimpangEval: MenimpangEvaluation | null = null;

  // Aim telemetry
  private isDraggingAim = false;
  private isAimCancelHovered = false;
  private currentAim: FlickParameters | null = null;

  // Replay recording
  private recordedFrames: ReplayFrame[] = [];
  private lastShotFrames: ReplayFrame[] = [];
  private replayActive = false;
  private replayTimer = 0;
  private replayFocal = new THREE.Vector3();
  private replayMode: 'replay' | 'menimpang_closeup' = 'replay';
  private hadDramaticHit = false;

  // Hand Barrier placement / edit state
  private isPlacingHand = false;
  private isEditingHand = false;
  private isDraggingHandPos = false;
  private prevHandBackup: { placed: boolean; x: number; z: number; rotY: number } | null = null;
  private handValid = false;
  private handWarningBM: string | null = null;
  private handRaycaster = new THREE.Raycaster();
  private handPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private menimbangPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -MENIMBANG_HAND_Y);
  private handHoverPt = new THREE.Vector3();
  private preloadedArenaId: ArenaId | null = null;
  private onlineSession: OnlineMatchSession | null = null;
  private onlineSendFn: ((pkt: OnlineGamePacket) => void) | null = null;
  private pendingOnlinePackets: OnlineGamePacket[] = [];
  private waitingRemoteScatter = false;
  private remoteScatterLaunched = false;
  private waitingRemoteTurnResult = false;
  private pendingRemoteTurnResult: Extract<OnlineGamePacket, { kind: 'turn_result' }> | null = null;
  private waitingRemoteMenimbangResult = false;
  private pendingRemoteMenimbangResult: Extract<OnlineGamePacket, { kind: 'menimbang_result' }> | null = null;
  private roundActiveSkinId = 'vintage_cola';
  private lastRemoteHandSentAt = 0;
  private remoteHandDirty = false;

  public progress: PlayerProgress;
  public settings: GameSettings;

  private onHudUpdate: (hud: CeperHUDState) => void;
  private onMatchEnd: (summary: MatchEndSummary) => void;

  constructor(
    physics: CeperPhysics,
    ceperCtrl: CeperController,
    targetMgr: TargetSelectionManager,
    menimpangDetector: MenimpangDetector,
    scoring: ScoringManager,
    envMgr: EnvironmentManager,
    shootCtrl: ShootingController,
    cameraCtrl: CameraController,
    audio: AudioManager,
    particles: ParticleSystem,
    handCtrl: HandBarrierController,
    menimbangCtrl: MenimbangController,
    onHudUpdate: (hud: CeperHUDState) => void,
    onMatchEnd: (summary: MatchEndSummary) => void
  ) {
    this.physics = physics;
    this.ceperCtrl = ceperCtrl;
    this.targetMgr = targetMgr;
    this.menimpangDetector = menimpangDetector;
    this.scoring = scoring;
    this.envMgr = envMgr;
    this.shootCtrl = shootCtrl;
    this.cameraCtrl = cameraCtrl;
    this.audio = audio;
    this.particles = particles;
    this.handCtrl = handCtrl;
    this.menimbangCtrl = menimbangCtrl;
    this.menuShowcase = new MenuShowcaseManager(this.ceperCtrl, this.handCtrl, this.cameraCtrl);
    this.toxicCtrl = new ToxicSlimeController(this.particles.getScene());
    this.onHudUpdate = onHudUpdate;
    this.onMatchEnd = onMatchEnd;

    this.progress = this.loadProgress();
    this.settings = this.loadSettings();
    this.loadRules();
    this.applySettings();
  }

  private loadProgress(): PlayerProgress {
    try {
      const raw = localStorage.getItem(STORAGE_PROGRESS_KEY);
      if (raw) {
        const p = JSON.parse(raw) as Partial<PlayerProgress>;
        return {
          coins: p.coins ?? 120,
          unlockedSkins: p.unlockedSkins ?? ['vintage_cola', 'classic_wave'],
          selectedSkinId: p.selectedSkinId ?? 'vintage_cola',
          wins: p.wins ?? 0,
          menimpangCount: p.menimpangCount ?? 0,
          bestScore: p.bestScore ?? 0,
          tournamentUnlockedStage: p.tournamentUnlockedStage ?? 1,
          tournamentStars: p.tournamentStars ?? {},
          dailyRewardStreak: p.dailyRewardStreak ?? 0,
          dailyRewardLastClaimDate: p.dailyRewardLastClaimDate ?? '',
          redeemedCodes: Array.isArray(p.redeemedCodes) ? p.redeemedCodes : [],
        };
      }
    } catch {
      // Ignore
    }
    return {
      coins: 120,
      unlockedSkins: ['vintage_cola', 'classic_wave'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 1,
      tournamentStars: {},
      dailyRewardStreak: 0,
      dailyRewardLastClaimDate: '',
      redeemedCodes: [],
    };
  }

  public saveProgress(): void {
    try {
      localStorage.setItem(STORAGE_PROGRESS_KEY, JSON.stringify(this.progress));
    } catch {
      // Ignore
    }
  }

  private loadSettings(): GameSettings {
    const defaultQuality: GameSettings['graphicsQuality'] = isMobileDevice() ? 'medium' : 'high';
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (raw) {
        return {
          masterVolume: 0.8,
          sfxVolume: 0.85,
          graphicsQuality: defaultQuality,
          showTrajectory: true,
          cameraSensitivity: 1.0,
          autoSlowMoReplay: true,
          ...(JSON.parse(raw) as Partial<GameSettings>),
        };
      }
    } catch {
      // Ignore
    }
    return {
      masterVolume: 0.8,
      sfxVolume: 0.85,
      graphicsQuality: defaultQuality,
      showTrajectory: true,
      cameraSensitivity: 1.0,
      autoSlowMoReplay: true,
    };
  }

  public updateSettings(next: Partial<GameSettings>): void {
    this.settings = { ...this.settings, ...next };
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore
    }
    this.applySettings();
  }

  private loadRules(): void {
    try {
      const raw = localStorage.getItem(STORAGE_RULES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ScoringRulesConfig>;
        this.scoring.updateRules({
          missRule: parsed.missRule === 'retry' ? 'retry' : 'switch_turn',
        });
      }
    } catch {
      // Ignore
    }
  }

  public updateScoringRules(next: Partial<ScoringRulesConfig>): void {
    // Point values stay fixed; only missRule may be changed by the player
    if (next.missRule !== undefined) {
      this.scoring.updateRules({ missRule: next.missRule });
    }
    try {
      localStorage.setItem(STORAGE_RULES_KEY, JSON.stringify(this.scoring.rules));
    } catch {
      // Ignore
    }
  }

  private applySettings(): void {
    this.audio.setVolumes(this.settings.masterVolume, this.settings.sfxVolume);
    this.envMgr.setGraphicsQuality(this.settings.graphicsQuality);
    this.shootCtrl.setShowTrajectory(this.settings.showTrajectory);
    this.cameraCtrl.sensitivity = this.settings.cameraSensitivity;
  }

  public unlockSkin(skinId: string): boolean {
    const skin = getCapSkin(skinId);
    if (this.progress.unlockedSkins.includes(skinId)) return true;
    if (this.progress.coins < skin.unlockCost) return false;
    this.progress.coins -= skin.unlockCost;
    this.progress.unlockedSkins.push(skinId);
    this.progress.selectedSkinId = skinId;
    this.saveProgress();
    return true;
  }

  public selectSkin(skinId: string): void {
    if (!this.progress.unlockedSkins.includes(skinId)) return;
    this.progress.selectedSkinId = skinId;
    this.saveProgress();
  }

  public getDailyRewardStatus(): DailyRewardState {
    return getDailyRewardState(this.progress);
  }

  public claimDailyRewardToday(): DailyRewardClaimResult {
    const result = claimDailyReward(this.progress);
    if (result.claimed) {
      this.saveProgress();
    }
    return result;
  }

  public redeemCode(rawCode: string): RedeemCodeResult {
    const result = redeemPromoCode(this.progress, rawCode);
    if (result.status === 'success') {
      this.saveProgress();
    }
    return result;
  }

  public setOnlineSession(
    session: OnlineMatchSession | null,
    sendFn?: ((pkt: OnlineGamePacket) => void) | null
  ): void {
    this.onlineSession = session;
    this.onlineSendFn = sendFn ?? null;
    this.pendingOnlinePackets = [];
    this.waitingRemoteScatter = false;
    this.remoteScatterLaunched = false;
    this.waitingRemoteTurnResult = false;
    this.pendingRemoteTurnResult = null;
    this.waitingRemoteMenimbangResult = false;
    this.pendingRemoteMenimbangResult = null;
    this.remoteHandDirty = false;
  }

  public isLiveRemoteOnline(): boolean {
    return this.mode === 'vs_online' && Boolean(this.onlineSession?.isLiveRemote);
  }

  public isWaitingRemoteOpponent(): boolean {
    return this.isLiveRemoteOnline() && !this.isPlayerTurn;
  }

  private sendOnline(pkt: OnlineGamePacket): void {
    if (this.isLiveRemoteOnline()) {
      this.onlineSendFn?.(pkt);
    }
  }

  private getScoresForSync(): { hostScore: number; guestScore: number } {
    const isHost = this.onlineSession?.role === 'host';
    return {
      hostScore: isHost ? this.scoring.score : this.scoring.aiScore,
      guestScore: isHost ? this.scoring.aiScore : this.scoring.score,
    };
  }

  private applySyncedScores(hostScore: number, guestScore: number): void {
    const isHost = this.onlineSession?.role === 'host';
    this.scoring.score = isHost ? hostScore : guestScore;
    this.scoring.aiScore = isHost ? guestScore : hostScore;
  }

  private exportCapPoses(): CapPoseSnapshot[] {
    return this.targetMgr.allFiveCaps.map((cap, index) => {
      const p = cap.body.translation();
      const q = cap.body.rotation();
      return {
        index,
        pos: [p.x, p.y, p.z],
        quat: [q.x, q.y, q.z, q.w],
        completed: cap.completed,
        discarded: cap.discarded,
      };
    });
  }

  private applyCapPoses(poses: CapPoseSnapshot[]): void {
    for (const snap of poses) {
      const cap = this.targetMgr.allFiveCaps[snap.index];
      if (!cap) continue;
      if (snap.discarded && !cap.discarded) {
        this.ceperCtrl.setCapDiscarded(cap, snap.pos);
      } else {
        cap.completed = snap.completed;
        cap.body.setTranslation({ x: snap.pos[0], y: snap.pos[1], z: snap.pos[2] }, true);
        cap.body.setRotation(
          { x: snap.quat[0], y: snap.quat[1], z: snap.quat[2], w: snap.quat[3] },
          true
        );
        cap.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        cap.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  private flushPendingOnlinePackets(): void {
    if (this.pendingOnlinePackets.length === 0) return;
    const queued = [...this.pendingOnlinePackets];
    this.pendingOnlinePackets = [];
    for (const pkt of queued) {
      this.handleOnlinePacket(pkt);
    }
  }

  private applyRemoteTurnResult(pkt: Extract<OnlineGamePacket, { kind: 'turn_result' }>): void {
    this.waitingRemoteTurnResult = false;
    this.pendingRemoteTurnResult = null;
    this.replayActive = false;
    this.ceperCtrl.setGuidesVisible(true);
    this.physics.timeScale = 1.0;

    this.applyCapPoses(pkt.poses);
    this.applySyncedScores(pkt.hostScore, pkt.guestScore);
    this.retriesLeft = pkt.retriesLeft;
    this.targetMgr.currentPairIndex = pkt.currentPairIndex;
    this.targetMgr.pairs.forEach((p, idx) => {
      if (typeof pkt.completedPairs[idx] === 'boolean') {
        p.completed = pkt.completedPairs[idx];
      }
    });
    if (this.onlineSession) {
      this.isPlayerTurn = this.onlineSession.role === pkt.nextTurnRole;
    }
    if (pkt.banner.startsWith('GARIP!') && !this.isGarip) {
      this.audio.playGarip();
    }
    this.setBanner(pkt.banner, 2.0);

    if (pkt.outcome === 'next_target') {
      this.audio.playKnockout(true);
      this.state = 'NEXT_TARGET';
      this.stateTimer = 0.95;
    } else if (pkt.outcome === 'retry_shot') {
      this.audio.playKnockout(false);
      this.enterShootingPhase(pkt.banner);
      return;
    } else if (pkt.outcome === 'switch_turn') {
      this.audio.playKnockout(false);
      this.handCtrl.clearHand();
      this.isPlacingHand = false;
      this.shootCtrl.suppressLeftClick = true;
      this.ceperCtrl.updatePairVisuals(null, null, null, null);
      this.state = 'NEXT_ROUND';
      this.stateTimer = 1.35;
    } else if (pkt.outcome === 'menimpang_win') {
      this.audio.playMenimpangSuccess();
      this.pendingMenimbang = true;
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.state = 'SCORING';
      this.stateTimer = 1.45;
    } else {
      this.audio.playKnockout(false);
      this.pendingMenimbang = true;
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.state = 'SCORING';
      this.stateTimer = 1.45;
    }
    this.emitHud();
  }

  private applyRemoteMenimbangResult(
    pkt: Extract<OnlineGamePacket, { kind: 'menimbang_result' }>
  ): void {
    this.waitingRemoteMenimbangResult = false;
    this.pendingRemoteMenimbangResult = null;
    this.menimbangCtrl.applyRemoteFinished(pkt.caughtIndices, pkt.caughtCount);
    this.applySyncedScores(pkt.hostScore, pkt.guestScore);
    this.menimbangEarnedThisRound = pkt.earned;
    this.shootCtrl.suppressLeftClick = false;
    if (pkt.caughtCount === this.menimbangCtrl.totalCaps) {
      this.audio.playMenimpangSuccess();
      this.setBanner(`PENUH ${pkt.caughtCount}/${this.menimbangCtrl.totalCaps}! +${pkt.earned} MATA`, 2.4);
    } else if (pkt.caughtCount > 0) {
      this.audio.playKnockout(true);
      this.setBanner(`SAMBUT ${pkt.caughtCount}/${this.menimbangCtrl.totalCaps}! +${pkt.earned} MATA`, 2.2);
    } else {
      this.audio.playKnockout(false);
      this.setBanner('TERLEPAS! 0 MATA', 2.0);
    }
    this.state = 'SCORING';
    this.pendingMenimbang = false;
    this.stateTimer = 1.85;
    this.emitHud();
  }

  public handleOnlinePacket(pkt: OnlineGamePacket): void {
    if (!this.onlineSession?.isLiveRemote) return;
    if (
      pkt.kind === 'rematch_request' ||
      pkt.kind === 'rematch_accept' ||
      pkt.kind === 'rematch_decline' ||
      pkt.kind === 'chat_sticker'
    ) {
      return;
    }
    if (this.mode !== 'vs_online' || this.state === 'IDLE') {
      if (pkt.kind !== 'opponent_left') {
        this.pendingOnlinePackets.push(pkt);
      }
      return;
    }
    if (this.state === 'GAME_OVER') {
      if (pkt.kind !== 'opponent_left' && pkt.kind !== 'match_end') {
        this.pendingOnlinePackets.push(pkt);
      }
      return;
    }
    if (
      (pkt.kind === 'round_scatter' || pkt.kind === 'round_init') &&
      (this.state === 'NEXT_ROUND' || this.state === 'SCORING')
    ) {
      this.pendingOnlinePackets.push(pkt);
      return;
    }

    if (pkt.kind === 'round_scatter') {
      if (pkt.round >= 1) {
        this.scoring.round = pkt.round;
        this.scoring.difficultyLevel = pkt.round;
      }
      this.roundActiveSkinId = pkt.skinId || this.roundActiveSkinId;
      this.ceperCtrl.clearAll();
      this.isPlayerTurn = this.onlineSession.role === pkt.activeTurnRole;
      this.targetMgr.scatterFiveCapsFromParams(
        this.ceperCtrl,
        this.arena,
        this.roundActiveSkinId,
        pkt.caps
      );
      this.waitingRemoteScatter = true;
      this.remoteScatterLaunched = true;
      this.simElapsed = 0;
      this.state = 'CAP_SCATTER';
      this.emitHud();
      return;
    }

    if (pkt.kind === 'round_init') {
      if (pkt.round >= 1) {
        this.scoring.round = pkt.round;
        this.scoring.difficultyLevel = pkt.round;
      }
      if (this.targetMgr.allFiveCaps.length !== 5 || (pkt.skinId && this.roundActiveSkinId !== pkt.skinId)) {
        this.roundActiveSkinId = pkt.skinId || this.roundActiveSkinId;
        this.ceperCtrl.clearAll();
        this.targetMgr.arrangeFiveCapsForRound(
          this.ceperCtrl,
          this.arena,
          this.roundActiveSkinId,
          this.scoring.difficultyLevel
        );
      }
      this.waitingRemoteScatter = false;
      this.remoteScatterLaunched = false;
      this.waitingRemoteTurnResult = false;
      this.pendingRemoteTurnResult = null;
      this.waitingRemoteMenimbangResult = false;
      this.pendingRemoteMenimbangResult = null;
      this.isPlayerTurn = this.onlineSession.role === pkt.activeTurnRole;
      this.applyCapPoses(pkt.poses);
      this.handleScatterSettled(true);
      return;
    }

    if (pkt.kind === 'jump_overlap') {
      this.jumpTwoOverlapNow(true);
      return;
    }

    if (pkt.kind === 'jump_settled') {
      this.applyCapPoses(pkt.poses);
      this.twoOverlapJumping = false;
      this.overlappingTwoCaps = [];
      this.enterCapSelection();
      return;
    }

    if (pkt.kind === 'arrange_jamban') {
      this.arrangeJambanNow(true);
      return;
    }

    if (pkt.kind === 'discard_cap') {
      const cap = this.targetMgr.allFiveCaps[pkt.capIndex];
      if (cap) {
        this.chooseInitialCap(cap, true);
      }
      return;
    }

    if (pkt.kind === 'hand_commit') {
      this.handCtrl.commitPlacement(pkt.posX, pkt.posZ, pkt.rotY, pkt.twoHands);
      this.setBanner(`${this.getOpponentUpper()} MELETAK TANGAN PENGHADANG`, 1.4);
      this.emitHud();
      return;
    }

    if (pkt.kind === 'hand_remove') {
      this.handCtrl.clearHand();
      this.emitHud();
      return;
    }

    if (pkt.kind === 'shoot') {
      const cap = this.targetMgr.allFiveCaps[pkt.capIndex] ?? this.getActiveShooterCap();
      if (cap) {
        cap.body.setTranslation(
          { x: pkt.fromPos[0], y: pkt.fromPos[1], z: pkt.fromPos[2] },
          true
        );
        cap.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        cap.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.executeShot(cap, pkt.params, true);
      }
      return;
    }

    if (pkt.kind === 'turn_result') {
      if (this.waitingRemoteTurnResult) {
        this.applyRemoteTurnResult(pkt);
      } else {
        this.pendingRemoteTurnResult = pkt;
      }
      return;
    }

    if (pkt.kind.startsWith('menimbang_') && this.state === 'SCORING' && this.pendingMenimbang) {
      this.pendingMenimbang = false;
      this.enterMenimbangPhase();
    }

    if (pkt.kind === 'menimbang_begin') {
      this.menimbangCtrl.beginMeter();
      this.audio.playUiClick();
      this.emitHud();
      return;
    }

    if (pkt.kind === 'menimbang_toss') {
      if (this.menimbangCtrl.applyRemoteToss(pkt.isGreen, pkt.caps)) {
        this.audio.playFlickSnap(pkt.isGreen ? 0.42 : 0.92);
        this.setBanner(
          `${this.getOpponentUpper()} MELAMBUNG ${pkt.isGreen ? 'RENDAH!' : 'TINGGI!'}`,
          1.8
        );
        this.emitHud();
      }
      return;
    }

    if (pkt.kind === 'menimbang_hand') {
      this.menimbangCtrl.setTargetHandPos(pkt.x, pkt.z);
      return;
    }

    if (pkt.kind === 'menimbang_cap_state') {
      const pos = this.menimbangCtrl.applyRemoteCapOutcome(
        pkt.capIndex,
        pkt.outcome,
        pkt.caughtCount,
        {
          caughtStackIdx: pkt.caughtStackIdx,
          offsetX: pkt.offsetX,
          offsetZ: pkt.offsetZ,
          tiltX: pkt.tiltX,
          tiltZ: pkt.tiltZ,
        }
      );
      this.applySyncedScores(pkt.hostScore, pkt.guestScore);
      this.menimbangEarnedThisRound =
        pkt.caughtCount * this.scoring.rules.menimbangPointsPerCap;
      if (pkt.outcome === 'caught') {
        this.audio.playCoinTick(pkt.caughtCount * 2);
        if (pos) this.particles.emitBurst(pos, 10, 0xfacc15, 2.9, 0.36);
      } else {
        this.audio.playMetalClink(0.55);
      }
      this.emitHud();
      return;
    }

    if (pkt.kind === 'menimbang_capture_ready') {
      this.menimbangCtrl.applyRemoteCaptureReady(pkt.caughtIndices, pkt.caughtCount);
      this.applySyncedScores(pkt.hostScore, pkt.guestScore);
      this.menimbangEarnedThisRound =
        pkt.caughtCount * this.scoring.rules.menimbangPointsPerCap;
      this.setBanner(`${this.getOpponentUpper()} TANGKAP CEPER!`, 2.2);
      this.emitHud();
      return;
    }

    if (pkt.kind === 'menimbang_tangkap') {
      if (pkt.caughtIndices) {
        this.menimbangCtrl.applyRemoteCaptureReady(pkt.caughtIndices, pkt.caughtIndices.length);
      }
      if (this.menimbangCtrl.triggerTangkap(true)) {
        this.audio.playFlickSnap(0.45);
        this.emitHud();
      }
      return;
    }

    if (pkt.kind === 'menimbang_result') {
      if (
        !this.waitingRemoteMenimbangResult &&
        this.state === 'MENIMBANG' &&
        this.menimbangCtrl.stage === 'capturing'
      ) {
        this.pendingRemoteMenimbangResult = pkt;
      } else {
        this.applyRemoteMenimbangResult(pkt);
      }
      return;
    }

    if (pkt.kind === 'match_end') {
      this.replayActive = false;
      this.replayOnComplete = null;
      this.ceperCtrl.setGuidesVisible(true);
      this.menimbangCtrl.reset();
      this.handCtrl.clearHand();
      this.waitingRemoteScatter = false;
      this.waitingRemoteTurnResult = false;
      this.pendingRemoteTurnResult = null;
      this.waitingRemoteMenimbangResult = false;
      this.pendingRemoteMenimbangResult = null;
      this.applySyncedScores(pkt.hostScore, pkt.guestScore);
      this.finishMatchEnd(true);
      return;
    }

    if (pkt.kind === 'opponent_left') {
      const coinsBefore = this.progress.coins;
      const coinsEarned = 18;
      this.progress.coins += coinsEarned;
      this.progress.wins++;
      this.saveProgress();
      this.state = 'GAME_OVER';
      this.emitHud();
      this.onMatchEnd({
        won: true,
        title: 'Menang!',
        subtitle: `${this.onlineSession?.subMode === 'vs_friends' ? 'VS Friends' : 'Online 1v1'} • Lawan meninggalkan perlawanan`,
        rewardType: 'coins',
        coinsBefore,
        coinsEarned,
        score: this.scoring.score,
        aiScore: this.scoring.aiScore,
        menimpangCount: this.scoring.menimpangSuccessCount,
        onlineSubMode: this.onlineSession?.subMode,
        opponentLeft: true,
      });
    }
  }

  public enterIdleMenu(): void {
    this.state = 'IDLE';
    this.preloadedArenaId = null;
    this.waitingRemoteScatter = false;
    this.remoteScatterLaunched = false;
    this.waitingRemoteTurnResult = false;
    this.pendingRemoteTurnResult = null;
    this.waitingRemoteMenimbangResult = false;
    this.pendingRemoteMenimbangResult = null;
    this.pendingOnlinePackets = [];
    this.onlineSession = null;
    this.onlineSendFn = null;
    this.replayActive = false;
    this.ceperCtrl.setGuidesVisible(true);
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.prevHandBackup = null;
    this.shootCtrl.suppressLeftClick = false;
    this.handCtrl.clearHand();
    this.menimbangCtrl.reset();
    this.toxicCtrl.clear();
    this.pendingAiPlan = null;
    this.maghribSpokenThisMatch = false;
    this.pendingMenimbang = false;
    this.menimbangEarnedThisRound = 0;
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.ceperCtrl.clearAll();
    this.arena = getArena('kampung');
    this.envMgr.loadArena(this.arena);
    this.physics.updateSurface(this.arena.surface, this.arena.arenaRadius + 1.0);
    this.menuShowcase.setup(this.arena.surface, this.arena.arenaRadius);
    this.audio.setBattleIntensity(0.2);
    this.audio.setAimTension(false, 0);

    this.cameraCtrl.setMode('menu');
    this.emitHud();
  }

  /** Preloads the target arena environment, physics surface, and WebGL shaders ahead of match start. */
  public prepareArenaForMatch(
    mode: PlayMode,
    arenaId: ArenaId,
    tournamentStage = 1
  ): void {
    this.menuShowcase.reset();
    this.ceperCtrl.clearAll();
    this.handCtrl.clearHand();
    const targetArena =
      mode === 'vs_tournament'
        ? getArena(getTournamentStage(tournamentStage).arenaId)
        : mode === 'vs_online' && this.onlineSession
          ? getArena(this.onlineSession.arenaId)
          : getArena(arenaId);
    this.arena = targetArena;
    this.envMgr.loadArena(this.arena);
    this.physics.updateSurface(this.arena.surface, this.arena.arenaRadius + 1.0);
    this.cameraCtrl.resetView();
    this.envMgr.warmupShaders(this.cameraCtrl.camera);
    this.preloadedArenaId = this.arena.id;
  }

  public startGame(
    mode: PlayMode,
    arenaId: ArenaId,
    practiceVariant: PracticeVariant = 'biasa',
    tournamentStage = 1
  ): void {
    this.audio.unlock();
    this.menuShowcase.reset();
    this.mode = mode;
    this.practiceVariant = practiceVariant;
    this.maghribSpokenThisMatch = false;
    this.scoring.resetMatch();

    if (mode === 'vs_tournament') {
      const stageCfg = getTournamentStage(tournamentStage);
      this.activeTournamentStage = stageCfg.stage;
      this.scoring.difficultyLevel = stageCfg.difficultyLevel;
      this.arena = getArena(stageCfg.arenaId);
    } else if (mode === 'vs_online') {
      this.scoring.difficultyLevel = 3;
      this.arena = getArena(this.onlineSession?.arenaId ?? arenaId);
    } else {
      this.arena = getArena(arenaId);
    }

    const alreadyPrepared = this.preloadedArenaId === this.arena.id;
    this.preloadedArenaId = null;
    if (!alreadyPrepared) {
      this.envMgr.loadArena(this.arena);
      this.physics.updateSurface(this.arena.surface, this.arena.arenaRadius + 1.0);
    }
    this.isPlayerTurn =
      mode === 'vs_online' && this.onlineSession?.isLiveRemote
        ? this.onlineSession.role === 'host'
        : true;
    this.waitingRemoteScatter = false;
    this.remoteScatterLaunched = false;
    this.cameraCtrl.resetView();
    this.lastShotFrames = [];
    this.replayActive = false;

    this.setupRound();
    this.flushPendingOnlinePackets();
    trackGameEvent('match_start', {
      mode,
      arena_id: this.arena.id,
      tournament_stage: mode === 'vs_tournament' ? this.activeTournamentStage : undefined,
      online_sub_mode: mode === 'vs_online' ? this.onlineSession?.subMode : undefined,
    });
  }

  private setupRound(): void {
    this.ceperCtrl.clearAll();
    this.ceperCtrl.setHoveredCap(null);
    this.ceperCtrl.updatePairVisuals(null, null, null, null);
    this.handCtrl.clearHand();
    this.menimbangCtrl.reset();
    this.toxicCtrl.clear();
    this.pendingAiPlan = null;
    this.maghribSpokenThisMatch = false;
    this.pendingMenimbang = false;
    this.menimbangEarnedThisRound = 0;
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.prevHandBackup = null;
    this.menimpangDetector.reset();
    this.inMenimpangPhase = false;
    this.jambanArranged = false;
    this.twoOverlapJumping = false;
    this.overlappingTwoCaps = [];
    this.jambanOverlapCaps = [];
    this.retriesLeft = this.scoring.rules.maxRetriesPerTurn;
    this.lastMenimpangEval = null;
    this.playerCap = null;
    this.audio.setBattleIntensity(0.35);

    const playerSkin = getCapSkin(this.progress.selectedSkinId);
    const localBestSkinId = getHighestValueOwnedSkinId(
      this.progress.unlockedSkins,
      this.progress.selectedSkinId
    );
    const activeRoundSkinId =
      this.mode === 'vs_online'
        ? pickMostExpensiveOnlineSkinId({
            role: this.onlineSession?.role ?? 'host',
            localSkinId: this.onlineSession?.playerSkinId ?? localBestSkinId,
            opponentSkinId: this.onlineSession?.opponentSkinId,
          })
        : playerSkin.id;
    this.roundActiveSkinId = activeRoundSkinId;

    // Practice Jamban starts directly in the 5-cap Jamban formation
    if (this.mode === 'latihan' && this.practiceVariant === 'jamban') {
      this.targetMgr.arrangeFiveCapsForRound(
        this.ceperCtrl,
        this.arena,
        playerSkin.id,
        this.scoring.difficultyLevel
      );
      this.targetMgr.arrangeJambanFormation(this.ceperCtrl);
      this.jambanArranged = true;
      this.shootCtrl.suppressLeftClick = false;
      this.enterTargetSelection();
      this.setBanner('LATIHAN JAMBAN! TEMBAK HUJUNG KE HUJUNG!', 2.4);
      return;
    }

    // Practice Menimbang starts directly on the palm with 5 caps stacked ready to toss & catch
    if (this.mode === 'latihan' && this.practiceVariant === 'menimbang') {
      this.targetMgr.arrangeFiveCapsForRound(
        this.ceperCtrl,
        this.arena,
        playerSkin.id,
        this.scoring.difficultyLevel
      );
      this.enterMenimbangPhase();
      return;
    }

    const scatterMode =
      this.mode === 'latihan' &&
      (this.practiceVariant === 'dekat' || this.practiceVariant === 'jauh')
        ? this.practiceVariant
        : 'auto';

    if (this.isLiveRemoteOnline() && !this.isPlayerTurn) {
      this.waitingRemoteScatter = true;
      this.remoteScatterLaunched = false;
      this.state = 'CAP_SCATTER';
      this.simElapsed = 0;
      this.shootCtrl.suppressLeftClick = true;
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.cameraCtrl.clearTargetFocus();
      this.cameraCtrl.setFocus(new THREE.Vector3(0, 0.2, -0.4));
      this.cameraCtrl.setMode('tactical');
      this.setBanner(`${this.getOpponentUpper()} SEDANG MELAMBUNG CEPER...`, 3.5);
      this.emitHud();
      this.flushPendingOnlinePackets();
      return;
    }

    this.waitingRemoteScatter = false;
    this.remoteScatterLaunched = false;
    // 1. Toss & scatter 5 caps onto the ground before choosing 1 to discard
    this.targetMgr.scatterFiveCapsForRound(
      this.ceperCtrl,
      this.arena,
      activeRoundSkinId,
      this.scoring.difficultyLevel,
      scatterMode
    );

    if (this.isLiveRemoteOnline() && this.onlineSession) {
      this.sendOnline({
        kind: 'round_scatter',
        round: this.scoring.round,
        skinId: activeRoundSkinId,
        activeTurnRole: this.onlineSession.role,
        caps: this.targetMgr.lastScatterLaunch,
      });
    }

    this.state = 'CAP_SCATTER';
    this.simElapsed = 0;
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.cameraCtrl.clearTargetFocus();
    this.cameraCtrl.setFocus(new THREE.Vector3(0, 0.2, -0.4));
    this.cameraCtrl.setMode('tactical');
    this.setBanner('LAMBUNG & SELERAK CEPER!', 2.0);
    this.emitHud();
  }

  private handleScatterSettled(fromRemote = false): void {
    // Keep any caps inside arena boundary and ensure no lone cap freezes tilted without support
    const maxAllowedR = this.arena.arenaRadius * 0.8;
    for (const cap of this.targetMgr.allFiveCaps) {
      const p = cap.body.translation();
      const r = cap.body.rotation();
      const distCenter = Math.hypot(p.x, p.z);
      const nx = distCenter > maxAllowedR ? (p.x / distCenter) * maxAllowedR : p.x;
      const nz = distCenter > maxAllowedR ? (p.z / distCenter) * maxAllowedR : p.z;

      const absUp = Math.min(1, Math.abs(1 - 2 * (r.x * r.x + r.z * r.z)));
      const hasCapSupport = this.targetMgr.allFiveCaps.some(
        (other) =>
          other !== cap &&
          p.y > other.body.translation().y + CAP_HEIGHT * 0.15 &&
          this.physics.hasActiveContact(cap.collider, other.collider)
      );

      if (distCenter > maxAllowedR || (absUp < 0.92 && !hasCapSupport)) {
        this.ceperCtrl.resetCapTransform(cap, [nx, CAP_HEIGHT * 0.5 + 0.005, nz]);
      }
    }

    if (!fromRemote && this.isLiveRemoteOnline() && this.isPlayerTurn && this.onlineSession) {
      this.sendOnline({
        kind: 'round_init',
        round: this.scoring.round,
        skinId: this.roundActiveSkinId,
        poses: this.exportCapPoses(),
        activeTurnRole: this.onlineSession.role,
      });
    }

    // Check if 3 caps overlapped ("bertindih tiga") -> must arrange Jamban!
    const threeOverlap = this.targetMgr.detectThreeCapOverlap();
    if (threeOverlap) {
      this.enterJambanArrange(threeOverlap);
      return;
    }

    // Check if 2 caps overlapped ("bertindih dua") -> show Jump button to separate them!
    const twoOverlap = this.targetMgr.detectTwoCapOverlap();
    if (twoOverlap) {
      this.enterTwoOverlapJump(twoOverlap);
      return;
    }

    this.enterCapSelection();
  }

  private enterTwoOverlapJump(caps: CeperCap[]): void {
    this.state = 'TWO_OVERLAP_JUMP';
    this.twoOverlapJumping = false;
    this.overlappingTwoCaps = caps;
    this.simElapsed = 0;
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);

    const p0 = caps[0].body.translation();
    this.cameraCtrl.setFocus(new THREE.Vector3(p0.x, 0.1, p0.z));
    this.cameraCtrl.setMode('tactical');

    if (this.isHumanControl()) {
      this.setBanner('BERTINDIH DUA! TEKAN LOMPAT CEPER!', 3.6);
    } else {
      this.setBanner('BERTINDIH DUA! CEPER MELOMPAT...', 1.8);
      this.stateTimer = 0.85;
    }
    this.emitHud();
  }

  public jumpTwoOverlapNow(fromRemote = false): void {
    if (this.state !== 'TWO_OVERLAP_JUMP' || this.twoOverlapJumping) return;
    this.twoOverlapJumping = true;
    this.simElapsed = 0;
    if (!fromRemote && this.isPlayerTurn) {
      this.sendOnline({ kind: 'jump_overlap' });
    }
    this.audio.playFlickSnap(0.65);
    this.targetMgr.jumpOverlappingCaps(this.overlappingTwoCaps);
    this.setBanner('HOP! CEPER MELOMPAT!', 1.5);
    this.emitHud();
  }

  private enterJambanArrange(caps: CeperCap[] = []): void {
    this.state = 'JAMBAN_ARRANGE';
    this.jambanArranged = false;
    this.jambanOverlapCaps = caps;
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.cameraCtrl.clearTargetFocus();
    if (caps.length > 0) {
      const p0 = caps[0].body.translation();
      this.cameraCtrl.setFocus(new THREE.Vector3(p0.x, 0.1, p0.z));
    } else {
      this.cameraCtrl.setFocus(new THREE.Vector3(0, 0.1, 0));
    }
    this.cameraCtrl.setMode('tactical');

    if (this.isHumanControl()) {
      this.setBanner('BERTINDIH TIGA! SUSUN JAMBAN!', 4.0);
    } else {
      this.setBanner(`BERTINDIH TIGA! ${this.getOpponentUpper()} SUSUN JAMBAN...`, 1.8);
      this.stateTimer = 0.95;
    }
    this.emitHud();
  }

  public arrangeJambanNow(fromRemote = false): void {
    if (this.state !== 'JAMBAN_ARRANGE' || this.jambanArranged) return;
    this.jambanArranged = true;
    this.jambanOverlapCaps = [];
    if (!fromRemote && this.isPlayerTurn) {
      this.sendOnline({ kind: 'arrange_jamban' });
    }
    this.audio.playMenimpangSuccess();
    this.targetMgr.arrangeJambanFormation(this.ceperCtrl);
    this.cameraCtrl.setFocus(new THREE.Vector3(0, 0.1, 0.1));
    this.cameraCtrl.setMode('tactical');
    this.setBanner('JAMBAN SIAP! TEMBAK HUJUNG KE HUJUNG!', 1.8);
    this.stateTimer = 1.45;
    this.emitHud();
  }

  private enterCapSelection(): void {
    this.state = 'CAP_SELECTION';
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.cameraCtrl.clearTargetFocus();
    this.cameraCtrl.setFocus(new THREE.Vector3(0, 0, -0.4));
    this.cameraCtrl.setMode('topdown');

    if (this.isHumanControl()) {
      this.setBanner(`${this.getCurrentTurnNameBM()}: PILIH 1 CEPER UNTUK DIBUANG`, 4.0);
    } else {
      this.setBanner(`${this.getOpponentUpper()} MEMILIH 1 CEPER UNTUK DIBUANG...`, 1.5);
      this.stateTimer = 0.95;
    }
    this.emitHud();
  }

  private chooseInitialCap(chosenCap: CeperCap, fromRemote = false): void {
    if (this.state !== 'CAP_SELECTION') return;
    if (!fromRemote && this.isPlayerTurn) {
      const capIndex = this.targetMgr.allFiveCaps.findIndex((c) => c.id === chosenCap.id);
      if (capIndex >= 0) {
        this.sendOnline({ kind: 'discard_cap', capIndex });
      }
    }
    this.targetMgr.discardOneAndPairFour(chosenCap, this.scoring.difficultyLevel);
    this.ceperCtrl.setHoveredCap(null);
    // Put discarded cap outside the arena; it does not play—only 4 caps remain in 2 pairs
    this.ceperCtrl.setCapDiscarded(chosenCap, [
      -this.arena.arenaRadius - 1.6,
      CAP_HEIGHT * 0.5 + 0.005,
      -2.0,
    ]);
    this.shootCtrl.suppressLeftClick = false;
    this.audio.playUiClick();

    this.enterTargetSelection();
  }

  private pickBestCapForComputerDiscard(): CeperCap {
    const caps = this.targetMgr.allFiveCaps;
    let cx = 0;
    let cz = 0;
    for (const c of caps) {
      const p = c.body.translation();
      cx += p.x;
      cz += p.z;
    }
    cx /= caps.length || 1;
    cz /= caps.length || 1;

    // Computer discards the outermost cap so the 4 remaining caps form tighter pairs
    let best = caps[0];
    let maxDist = -1;
    for (const c of caps) {
      const p = c.body.translation();
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (d > maxDist) {
        maxDist = d;
        best = c;
      }
    }
    return best;
  }

  private enterTargetSelection(): void {
    this.state = 'TARGET_SELECTION';
    this.inMenimpangPhase = false;
    this.shootCtrl.setState(false, null, this.arena.surface);

    const pair = this.targetMgr.selectNextPair();
    if (!pair) {
      this.ceperCtrl.updatePairVisuals(null, null, null, null);
      this.enterMenimpangPhase();
      return;
    }

    this.playerCap = pair.shooter;
    this.ceperCtrl.setSelectedTarget(pair.target.id, false);
    this.ceperCtrl.setActiveShooter(pair.shooter.id);

    const otherPair = this.targetMgr.pairs.find((p) => p.pairNumber !== pair.pairNumber && !p.completed) ?? null;
    this.ceperCtrl.updatePairVisuals(
      pair.shooter,
      pair.target,
      otherPair?.shooter ?? null,
      otherPair?.target ?? null
    );

    const tp = pair.target.body.translation();
    this.cameraCtrl.setFocus(new THREE.Vector3(tp.x, tp.y, tp.z));
    this.cameraCtrl.setMode('topdown');

    this.setBanner(`PASANGAN ${pair.pairNumber}: TEMBAK ${pair.target.label}`, 1.8);
    this.stateTimer = 1.05;
    this.emitHud();
  }

  private getSelectableShooterCaps(): CeperCap[] {
    return [];
  }

  public onSelectShooterCap(cap: CeperCap): void {
    if ((this.state !== 'SHOOTING' && this.state !== 'MENIMPANG') || !this.isHumanControl()) return;
    this.playerCap = cap;
    this.ceperCtrl.setActiveShooter(cap.id);
    const p = cap.body.translation();
    this.cameraCtrl.setFocus(new THREE.Vector3(p.x, p.y, p.z));
    this.audio.playUiClick();
    this.emitHud();
  }

  private isHumanControl(): boolean {
    return this.isPlayerTurn;
  }

  private getOpponentName(): string {
    if (this.mode === 'vs_tournament') {
      return getTournamentStage(this.activeTournamentStage).opponentName;
    }
    if (this.mode === 'vs_online') {
      return this.onlineSession?.opponentName || 'Pencabar Online';
    }
    return 'Bot';
  }

  private getOpponentUpper(): string {
    return this.getOpponentName().toUpperCase();
  }

  private getCurrentTurnNameBM(): string {
    if (this.isPlayerTurn) return 'GILIRAN PEMAIN';
    if (this.mode === 'vs_tournament' || this.mode === 'vs_online') {
      return `GILIRAN ${this.getOpponentUpper()}`;
    }
    return 'GILIRAN BOT';
  }

  private enterShootingPhase(customBanner?: string): void {
    this.state = 'SHOOTING';
    this.shootCtrl.setElevation(0.06); // flat crisp slide shot default

    const pair = this.targetMgr.getCurrentPair();
    if (pair) {
      this.playerCap = pair.shooter;
    }
    const activeShooter = this.getActiveShooterCap();
    if (!activeShooter) return;

    this.ceperCtrl.setActiveShooter(activeShooter.id);

    const otherPair =
      this.targetMgr.pairs.find((p) => p.pairNumber !== pair?.pairNumber && !p.completed) ?? null;
    this.ceperCtrl.updatePairVisuals(
      pair?.shooter ?? null,
      pair?.target ?? null,
      otherPair?.shooter ?? null,
      otherPair?.target ?? null
    );

    // Keep shooter inside arena boundary and ensure minimal flick clearance if overlapping its own target
    const sp = activeShooter.body.translation();
    const tCap = this.targetMgr.currentTarget;
    if (tCap) {
      const tp = tCap.body.translation();
      const d = Math.hypot(sp.x - tp.x, sp.z - tp.z);
      if (d < CAP_RADIUS * 2.1) {
        const ang = d > 0.02 ? Math.atan2(sp.z - tp.z, sp.x - tp.x) : Math.PI * 0.5;
        const safeDist = CAP_RADIUS * 2.35;
        this.ceperCtrl.resetCapTransform(activeShooter, [
          tp.x + Math.cos(ang) * safeDist,
          CAP_HEIGHT * 0.5 + 0.005,
          tp.z + Math.sin(ang) * safeDist,
        ]);
      }
    }
    const playLimitR = this.arena.arenaRadius + 1.0 - CAP_RADIUS;
    const spAfter = activeShooter.body.translation();
    if (Math.hypot(spAfter.x, spAfter.z) > playLimitR) {
      const ang = Math.atan2(spAfter.z, spAfter.x);
      this.ceperCtrl.resetCapTransform(activeShooter, [
        Math.cos(ang) * playLimitR,
        CAP_HEIGHT * 0.5 + 0.005,
        Math.sin(ang) * playLimitR,
      ]);
    }

    const pos = activeShooter.body.translation();
    const targetCap = this.targetMgr.currentTarget;
    if (targetCap) {
      const tp = targetCap.body.translation();
      this.cameraCtrl.focusShooterToTarget(
        new THREE.Vector3(pos.x, pos.y, pos.z),
        new THREE.Vector3(tp.x, tp.y, tp.z)
      );
    } else {
      this.cameraCtrl.setFocus(new THREE.Vector3(pos.x, pos.y, pos.z));
    }
    this.cameraCtrl.setMode('tactical');

    if (this.isHumanControl()) {
      const activatedToxicNow = this.maybeActivateBossToxicForPlayerTurn(
        activeShooter,
        targetCap ?? null
      );
      const playedArenaVoice = this.maybePlayArenaRound2Voice();
      this.shootCtrl.setState(
        true,
        activeShooter,
        this.arena.surface,
        this.getSelectableShooterCaps()
      );
      this.setBanner(
        activatedToxicNow
          ? '☣ BOS AKTIFKAN CEPER TOKSIK! ELAK LENDIR HIJAU!'
          : playedArenaVoice === 'kampung'
            ? '🏠 "Dah, dahlah tu, dah nak maghrib ni..."'
            : playedArenaVoice === 'kelas'
              ? '🏫 "Ingat ya semua, kerja sekolah jangan lupa siapkan."'
              : customBanner ??
                  `${this.getCurrentTurnNameBM()}: Tembak ${this.targetMgr.currentTarget?.label ?? ''}`,
        activatedToxicNow || playedArenaVoice ? 3.2 : 2.2
      );
    } else {
      this.toxicCtrl.clear();
      this.handCtrl.clearHand();
      this.isPlacingHand = false;
      this.pendingAiPlan = null;
      this.shootCtrl.suppressLeftClick = false;
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.setBanner(customBanner ?? `GILIRAN ${this.getOpponentUpper()} MEMBIDIK...`, 1.8);
      this.stateTimer = 0.9;
    }
    this.emitHud();
  }

  private enterMenimpangPhase(): void {
    this.state = 'MENIMPANG';
    this.inMenimpangPhase = true;
    this.menimpangDetector.reset();
    this.lastMenimpangEval = null;

    const menimpangTarget = this.targetMgr.selectMenimpangTarget();
    if (!menimpangTarget) {
      this.enterScoringPhase(false);
      return;
    }

    const lastPair = this.targetMgr.pairs[this.targetMgr.pairs.length - 1];
    this.playerCap = lastPair?.shooter ?? this.targetMgr.targetCaps[0] ?? null;
    const activeShooter = this.getActiveShooterCap();
    if (!activeShooter) return;

    this.ceperCtrl.updatePairVisuals(activeShooter, menimpangTarget, null, null);
    this.ceperCtrl.setSelectedTarget(menimpangTarget.id, true);
    this.ceperCtrl.setActiveShooter(activeShooter.id);

    // Default loft angle 18 degrees for arcing onto the target cap!
    this.shootCtrl.setElevation((18 * Math.PI) / 180);

    // Ensure enough distance from the Menimpang target for a clean arc
    const sp = activeShooter.body.translation();
    const tp = menimpangTarget.body.translation();
    if (Math.hypot(sp.x - tp.x, sp.z - tp.z) < 1.2) {
      const awayX = sp.x - tp.x || 0;
      const awayZ = sp.z - tp.z || 1;
      const len = Math.hypot(awayX, awayZ) || 1;
      let nx = tp.x + (awayX / len) * 2.4;
      let nz = tp.z + (awayZ / len) * 2.4;
      const playLimitR = this.arena.arenaRadius + 1.0 - CAP_RADIUS;
      if (Math.hypot(nx, nz) > playLimitR) {
        const inLen = Math.hypot(-tp.x, -tp.z) || 1;
        nx = tp.x + (-tp.x / inLen) * 2.4;
        nz = tp.z + (-tp.z / inLen) * 2.4;
      }
      this.ceperCtrl.resetCapTransform(activeShooter, [
        nx,
        CAP_HEIGHT * 0.5 + 0.005,
        nz,
      ]);
    }

    const p = activeShooter.body.translation();
    const mt = menimpangTarget.body.translation();
    this.cameraCtrl.focusShooterToTarget(
      new THREE.Vector3(p.x, p.y, p.z),
      new THREE.Vector3(mt.x, mt.y, mt.z)
    );
    this.cameraCtrl.setMode('tactical');
    this.audio.setBattleIntensity(0.84);

    if (this.isHumanControl()) {
      const activatedToxicNow = this.maybeActivateBossToxicForPlayerTurn(
        activeShooter,
        menimpangTarget
      );
      const playedArenaVoice = this.maybePlayArenaRound2Voice();
      this.shootCtrl.setState(
        true,
        activeShooter,
        this.arena.surface,
        this.getSelectableShooterCaps()
      );
      this.setBanner(
        activatedToxicNow
          ? '☣ BOS AKTIFKAN CEPER TOKSIK! ELAK LENDIR HIJAU!'
          : playedArenaVoice === 'kampung'
            ? '🏠 "Dah, dahlah tu, dah nak maghrib ni..."'
            : playedArenaVoice === 'kelas'
              ? '🏫 "Ingat ya semua, kerja sekolah jangan lupa siapkan."'
              : 'FASA MENIMPANG! Jentik ceper supaya bertindih',
        3.2
      );
    } else {
      this.toxicCtrl.clear();
      this.handCtrl.clearHand();
      this.isPlacingHand = false;
      this.pendingAiPlan = null;
      this.shootCtrl.suppressLeftClick = false;
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.setBanner(`${this.getOpponentUpper()} CUBA MENIMPANG!`, 1.8);
      this.stateTimer = 1.0;
    }
    this.emitHud();
  }

  public setAimCancelZoneElement(el: HTMLElement | null): void {
    this.shootCtrl.setCancelZoneElement(el);
  }

  public onAimChange(
    params: FlickParameters | null,
    isDragging: boolean,
    isCancelHovered = false
  ): void {
    const wasCancelHovered = this.isAimCancelHovered;
    this.currentAim = params;
    this.isDraggingAim = isDragging;
    this.isAimCancelHovered = isDragging && isCancelHovered;
    if (wasCancelHovered && !isDragging && !params) {
      this.audio.playUiClick();
      this.setBanner('TEMBAKAN DIBATALKAN', 1.1);
    }
    if ((this.state === 'SHOOTING' || this.state === 'MENIMPANG') && this.isHumanControl()) {
      const baseIntensity = this.inMenimpangPhase ? 0.88 : 0.5;
      const powerBoost = isDragging && params ? params.power * 0.28 : 0;
      this.audio.setBattleIntensity(
        isDragging ? Math.min(1, Math.max(0.76, baseIntensity + powerBoost)) : baseIntensity
      );
      this.audio.setAimTension(isDragging && !isCancelHovered, params?.power ?? 0);
      const shooter = this.getActiveShooterCap();
      if (shooter) {
        const p = shooter.body.translation();
        const dir = params ? new THREE.Vector3(params.directionX, 0, params.directionZ) : undefined;
        this.cameraCtrl.setFocus(new THREE.Vector3(p.x, p.y, p.z), dir);
        this.cameraCtrl.setMode(isDragging ? 'aim_closeup' : 'tactical');
        this.emitHud();
      }
    }
  }

  public executeShot(cap: CeperCap, params: FlickParameters, fromRemote = false): void {
    if (this.state !== 'SHOOTING' && this.state !== 'MENIMPANG') return;

    if (!fromRemote && this.isPlayerTurn) {
      const p = cap.body.translation();
      const capIndex = this.targetMgr.allFiveCaps.findIndex((c) => c.id === cap.id);
      this.sendOnline({
        kind: 'shoot',
        capIndex: capIndex >= 0 ? capIndex : 0,
        params,
        fromPos: [p.x, p.y, p.z],
      });
    }

    this.shootCtrl.setState(false, null, this.arena.surface);
    this.ceperCtrl.flickCap(cap, params);
    this.audio.playFlickSnap(params.power);

    this.state = 'COLLISION_CHECK';
    this.simElapsed = 0;
    this.firstHitTargetCap = null;
    this.hitSelectedTarget = false;
    this.shooterBounced = false;
    this.isGarip = false;
    this.garipReason = 'none';
    this.hadDramaticHit = false;
    this.recordedFrames = [];
    this.menimpangDetector.reset();
    this.physics.timeScale = 1.0;

    this.audio.setAimTension(false, 0);
    this.audio.setBattleIntensity(this.inMenimpangPhase ? 0.94 : 0.65);
    this.cameraCtrl.setMode('tracking');
    this.emitHud();
  }

  private maybePlayArenaRound2Voice(): 'kampung' | 'kelas' | null {
    if (this.scoring.round !== 2 || !this.isHumanControl() || this.maghribSpokenThisMatch) {
      return null;
    }
    if (this.arena.id === 'kampung') {
      this.maghribSpokenThisMatch = true;
      this.audio.playMaghribVoice();
      return 'kampung';
    }
    if (this.arena.id === 'kelas') {
      this.maghribSpokenThisMatch = true;
      this.audio.playKelasVoice();
      return 'kelas';
    }
    return null;
  }

  private maybeActivateBossToxicForPlayerTurn(
    shooter: CeperCap,
    target: CeperCap | null
  ): boolean {
    if (
      this.mode !== 'vs_tournament' ||
      this.activeTournamentStage !== 8 ||
      !this.isPlayerTurn ||
      this.toxicCtrl.isActiveForTurn() ||
      !target
    ) {
      return false;
    }

    const sp = shooter.body.translation();
    const tp = target.body.translation();
    const others = this.ceperCtrl.caps
      .filter((c) => !c.stored && !c.discarded && c.id !== shooter.id && c.id !== target.id)
      .map((c) => {
        const p = c.body.translation();
        return { x: p.x, z: p.z };
      });

    this.toxicCtrl.activateForPlayerTurn(
      { x: sp.x, z: sp.z },
      { x: tp.x, z: tp.z },
      others,
      this.arena.arenaRadius
    );
    this.audio.playKnockout(false);
    return true;
  }

  private executeAIShot(): void {
    const shooter = this.getActiveShooterCap();
    const target = this.inMenimpangPhase
      ? this.targetMgr.menimpangTarget
      : this.targetMgr.currentTarget;
    if (!shooter || !target) return;

    if (this.pendingAiPlan) {
      const plan = this.pendingAiPlan;
      this.pendingAiPlan = null;
      this.executeShot(shooter, plan.shotParams);
      return;
    }

    const smartAiCfg = getSmartAiPlanConfig({
      mode: this.mode,
      activeTournamentStage: this.activeTournamentStage,
      onlineSession: this.onlineSession,
    });

    if (smartAiCfg !== null) {
      const sp = shooter.body.translation();
      const tp = target.body.translation();
      const otherCaps = this.ceperCtrl.caps
        .filter((c) => !c.stored && !c.discarded && c.id !== shooter.id && c.id !== target.id)
        .map((c) => {
          const p = c.body.translation();
          return { x: p.x, z: p.z };
        });

      const plan = planBossStage8Turn({
        shooterPos: { x: sp.x, z: sp.z },
        targetPos: { x: tp.x, z: tp.z },
        otherCaps,
        surface: this.arena.surface,
        arenaRadius: this.arena.arenaRadius,
        handWallThick: this.handCtrl.wallThick,
        missOrGaripChance: smartAiCfg.missOrGaripChance,
        songketOnly: smartAiCfg.songketOnly,
        avoidGarip: smartAiCfg.avoidGarip,
        useHandGuard: smartAiCfg.useHandGuard,
        useHandBankWhenPinpoint: smartAiCfg.useHandBankWhenPinpoint,
        inMenimpangPhase: this.inMenimpangPhase,
        isJambanShot: this.targetMgr.pairs.length === 1,
        validateHandPlacement: (x, z, rotY) =>
          this.handCtrl.validatePlacement(
            x,
            z,
            rotY,
            false,
            this.ceperCtrl.caps,
            this.arena.arenaRadius
          ).valid,
      });

      if ((plan.kind === 'hand_bank' || plan.kind === 'hand_guard') && plan.handPlacement) {
        this.pendingAiPlan = plan;
        this.handCtrl.commitPlacement(
          plan.handPlacement.x,
          plan.handPlacement.z,
          plan.handPlacement.rotY,
          plan.handPlacement.twoHands
        );
        this.audio.playUiClick();
        this.setBanner(
          plan.kind === 'hand_guard'
            ? `${this.getOpponentUpper()} GUNA TANGAN HADANG!`
            : `${this.getOpponentUpper()} MELETAK TANGAN! (PANTULAN)`,
          1.5
        );
        this.stateTimer = 0.72;
        this.emitHud();
        return;
      }

      if (plan.kind === 'songket') {
        this.pendingAiPlan = plan;
        this.setBanner(`${this.getOpponentUpper()} GUNA SONGKET!`, 1.2);
        this.stateTimer = 0.45;
        this.emitHud();
        return;
      }

      this.executeShot(shooter, plan.shotParams);
      return;
    }

    const sp = shooter.body.translation();
    const tp = target.body.translation();
    const dist = Math.hypot(tp.x - sp.x, tp.z - sp.z) || 0.1;
    const dirX = (tp.x - sp.x) / dist;
    const dirZ = (tp.z - sp.z) / dist;

    // Tighter AI precision based on stage jitter in Tournament vs standard Bot matches
    const maxJitter =
      this.mode === 'vs_tournament'
        ? getTournamentStage(this.activeTournamentStage).aiJitter
        : 0.12;
    const jitter = (Math.random() - 0.5) * maxJitter;
    const angle = Math.atan2(dirZ, dirX) + jitter;

    const dragFactor =
      0.55 + this.arena.surface.linearDamping * 0.72 + this.arena.surface.rollingResistance * 0.45;
    const power = Math.min(
      0.95,
      Math.max(0.15, ((dist + (this.inMenimpangPhase ? 0.05 : 0.9)) * dragFactor) / 14.5)
    );

    const isJambanShot = this.targetMgr.pairs.length === 1;
    this.executeShot(shooter, {
      directionX: Math.cos(angle),
      directionZ: Math.sin(angle),
      power,
      elevation: this.inMenimpangPhase
        ? (20 * Math.PI) / 180
        : isJambanShot
          ? (22 * Math.PI) / 180
          : 0.05,
      spin: 0,
    });
  }

  public setElevation(rad: number): void {
    this.shootCtrl.setElevation(rad);
    this.emitHud();
  }

  public setSpin(spin: number): void {
    this.shootCtrl.setSpin(spin);
    this.emitHud();
  }

  public toggleHandPlacementMode(): void {
    if ((this.state !== 'SHOOTING' && this.state !== 'MENIMPANG') || !this.isHumanControl()) return;

    if (this.isPlacingHand) {
      this.cancelHandPlacement();
      return;
    }

    this.handCtrl.twoHandsMode = false;
    this.isPlacingHand = true;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.prevHandBackup = this.handCtrl.isPlaced
      ? {
          placed: true,
          x: this.handCtrl.posX,
          z: this.handCtrl.posZ,
          rotY: this.handCtrl.rotY,
        }
      : null;
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);

    // Suggest an initial clear angle pointing from shooter toward current target
    const shooter = this.getActiveShooterCap();
    const target = this.inMenimpangPhase
      ? this.targetMgr.menimpangTarget
      : this.targetMgr.currentTarget;
    let initX = 0;
    let initZ = 1.4;
    let initRot = 0;

    if (shooter && target) {
      const sp = shooter.body.translation();
      const tp = target.body.translation();
      const dx = tp.x - sp.x;
      const dz = tp.z - sp.z;
      const len = Math.hypot(dx, dz) || 1;
      const nx = dx / len;
      const nz = dz / len;
      // Offset perpendicular so 1-hand barrier sits beside the line of fire
      const perpX = -nz * 0.68;
      const perpZ = nx * 0.68;
      initX = (sp.x + tp.x) * 0.5 + perpX;
      initZ = (sp.z + tp.z) * 0.5 + perpZ;
      initRot = Math.atan2(-nx, -nz);
    }

    this.cameraCtrl.setMode('topdown');
    this.refreshHandPreview(initX, initZ, initRot, false);
    this.bannerBM = null;
    this.bannerTimer = 0;
    this.emitHud();
  }

  public editPlacedHand(): void {
    if ((this.state !== 'SHOOTING' && this.state !== 'MENIMPANG') || !this.isHumanControl()) return;
    if (!this.handCtrl.isPlaced) {
      this.toggleHandPlacementMode();
      return;
    }

    this.prevHandBackup = {
      placed: true,
      x: this.handCtrl.posX,
      z: this.handCtrl.posZ,
      rotY: this.handCtrl.rotY,
    };
    this.isPlacingHand = true;
    this.isEditingHand = true;
    this.isDraggingHandPos = false;
    this.shootCtrl.suppressLeftClick = true;
    this.shootCtrl.setState(false, null, this.arena.surface);

    this.cameraCtrl.setMode('topdown');
    this.refreshHandPreview(this.handCtrl.posX, this.handCtrl.posZ, this.handCtrl.rotY, false);
    this.bannerBM = null;
    this.bannerTimer = 0;
    this.emitHud();
  }

  public confirmHandEdit(): void {
    if (!this.isPlacingHand) return;
    if (!this.handValid) {
      this.audio.playKnockout(false);
      this.setBanner('Tangan tidak boleh melanggar atau menyentuh ceper lain!', 2.0);
      this.emitHud();
      return;
    }

    this.handCtrl.commitPlacement(this.handCtrl.posX, this.handCtrl.posZ, this.handCtrl.rotY, false);
    this.sendOnline({
      kind: 'hand_commit',
      posX: this.handCtrl.posX,
      posZ: this.handCtrl.posZ,
      rotY: this.handCtrl.rotY,
      twoHands: false,
    });
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.prevHandBackup = null;
    this.shootCtrl.suppressLeftClick = false;
    this.handWarningBM = null;
    this.audio.playUiClick();

    const shooter = this.getActiveShooterCap();
    this.cameraCtrl.setMode('tactical');
    this.shootCtrl.setState(true, shooter, this.arena.surface, this.getSelectableShooterCaps());
    this.setBanner('Tangan dikemas kini!', 1.5);
    this.emitHud();
  }

  public cancelHandPlacement(): void {
    if (!this.isPlacingHand) return;
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.shootCtrl.suppressLeftClick = false;
    this.handWarningBM = null;

    if (this.prevHandBackup?.placed) {
      this.handCtrl.commitPlacement(
        this.prevHandBackup.x,
        this.prevHandBackup.z,
        this.prevHandBackup.rotY,
        false
      );
    } else if (this.handCtrl.isPlaced) {
      this.handCtrl.commitPlacement(
        this.handCtrl.posX,
        this.handCtrl.posZ,
        this.handCtrl.rotY,
        this.handCtrl.twoHandsMode
      );
    } else {
      this.handCtrl.clearHand();
    }
    this.prevHandBackup = null;

    const shooter = this.getActiveShooterCap();
    this.cameraCtrl.setMode('tactical');
    this.shootCtrl.setState(true, shooter, this.arena.surface, this.getSelectableShooterCaps());
    this.emitHud();
  }

  public removeHandBarrier(): void {
    this.handCtrl.clearHand();
    if (this.isPlayerTurn) {
      this.sendOnline({ kind: 'hand_remove' });
    }
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.isDraggingHandPos = false;
    this.prevHandBackup = null;
    this.shootCtrl.suppressLeftClick = false;
    this.handWarningBM = null;
    if ((this.state === 'SHOOTING' || this.state === 'MENIMPANG') && this.isHumanControl()) {
      this.cameraCtrl.setMode('tactical');
      this.shootCtrl.setState(
        true,
        this.getActiveShooterCap(),
        this.arena.surface,
        this.getSelectableShooterCaps()
      );
    }
    this.setBanner('Tangan penghadang diangkat.', 1.4);
    this.emitHud();
  }

  public rotateHand(deltaRad: number): void {
    if (!this.isPlacingHand) return;
    this.refreshHandPreview(
      this.handCtrl.posX,
      this.handCtrl.posZ,
      this.handCtrl.rotY + deltaRad,
      this.handCtrl.twoHandsMode
    );
    this.emitHud();
  }

  public setHandTwoMode(twoHands: boolean): void {
    if (!this.isPlacingHand) {
      this.handCtrl.twoHandsMode = twoHands;
      this.emitHud();
      return;
    }
    this.refreshHandPreview(
      this.handCtrl.posX,
      this.handCtrl.posZ,
      this.handCtrl.rotY,
      twoHands
    );
    this.emitHud();
  }

  private broadcastMenimbangHandThrottled(force = false): void {
    if (!this.isLiveRemoteOnline() || !this.isPlayerTurn) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - this.lastRemoteHandSentAt < 33) {
      this.remoteHandDirty = true;
      return;
    }
    this.lastRemoteHandSentAt = now;
    this.remoteHandDirty = false;
    this.sendOnline({
      kind: 'menimbang_hand',
      x: this.menimbangCtrl.targetHandX,
      z: this.menimbangCtrl.targetHandZ,
    });
  }

  public triggerMenimbangToss(): void {
    if (this.state !== 'MENIMBANG' || !this.isHumanControl()) return;
    if (this.menimbangCtrl.stage === 'ready') {
      if (this.menimbangCtrl.beginMeter()) {
        this.sendOnline({ kind: 'menimbang_begin' });
        this.audio.playUiClick();
        this.setBanner('TEPATI ZON HIJAU!', 2.2);
        this.emitHud();
      }
      return;
    }
    if (this.menimbangCtrl.stage === 'metering') {
      if (this.menimbangCtrl.toss()) {
        this.sendOnline({
          kind: 'menimbang_toss',
          isGreen: this.menimbangCtrl.lastTossWasGreen,
          caps: this.menimbangCtrl.exportTossParams(),
        });
        this.audio.playFlickSnap(this.menimbangCtrl.lastTossWasGreen ? 0.42 : 0.92);
        this.setBanner(
          this.menimbangCtrl.lastTossWasGreen ? 'LAMBUNG RENDAH!' : 'LAMBUNG TINGGI!',
          2.0
        );
        this.emitHud();
      }
      return;
    }
    if (this.menimbangCtrl.stage === 'capture_ready') {
      const caughtIndices = this.menimbangCtrl.getCaughtCapIndices();
      if (this.menimbangCtrl.triggerTangkap()) {
        this.sendOnline({ kind: 'menimbang_tangkap', caughtIndices });
        this.audio.playFlickSnap(0.45);
        this.setBanner('TANGKAP!', 1.4);
        this.emitHud();
      }
    }
  }

  public nudgeMenimbangHand(dx: number, dz: number): void {
    if (this.state !== 'MENIMBANG' || !this.isHumanControl()) return;
    this.menimbangCtrl.nudgeHand(dx, dz);
    this.broadcastMenimbangHandThrottled(true);
  }

  public handleCanvasPointerMove(clientX: number, clientY: number, dom: HTMLElement): void {
    if (this.state === 'MENIMBANG' && this.isHumanControl()) {
      if (this.projectPointerToPlane(clientX, clientY, dom, this.menimbangPlane, this.handHoverPt)) {
        this.menimbangCtrl.setTargetHandPos(this.handHoverPt.x, this.handHoverPt.z);
        this.broadcastMenimbangHandThrottled();
      }
      return;
    }

    if (this.state === 'CAP_SELECTION' && this.isHumanControl()) {
      if (!this.projectPointerToGround(clientX, clientY, dom, this.handHoverPt)) return;
      const hovered = this.findCapNearPoint(this.handHoverPt.x, this.handHoverPt.z);
      this.ceperCtrl.setHoveredCap(hovered?.id ?? null);
      return;
    }

    if (!this.isPlacingHand) return;
    if (this.isEditingHand && !this.isDraggingHandPos) return;
    if (!this.projectPointerToGround(clientX, clientY, dom, this.handHoverPt)) return;
    this.refreshHandPreview(
      this.handHoverPt.x,
      this.handHoverPt.z,
      this.handCtrl.rotY,
      this.handCtrl.twoHandsMode
    );
    this.emitHud();
  }

  public handleCanvasPointerUp(): void {
    this.isDraggingHandPos = false;
  }

  public handleCanvasPointerDown(
    clientX: number,
    clientY: number,
    button: number,
    dom: HTMLElement
  ): void {
    if (this.state === 'MENIMBANG' && this.isHumanControl() && button === 0) {
      if (this.menimbangCtrl.stage === 'metering') {
        this.triggerMenimbangToss();
        return;
      }
      if (this.projectPointerToPlane(clientX, clientY, dom, this.menimbangPlane, this.handHoverPt)) {
        this.menimbangCtrl.setTargetHandPos(this.handHoverPt.x, this.handHoverPt.z);
        this.broadcastMenimbangHandThrottled(true);
      }
      return;
    }

    if (this.state === 'CAP_SELECTION' && this.isHumanControl() && button === 0) {
      if (!this.projectPointerToGround(clientX, clientY, dom, this.handHoverPt)) return;
      const picked = this.findCapNearPoint(this.handHoverPt.x, this.handHoverPt.z);
      if (picked) {
        this.chooseInitialCap(picked);
      }
      return;
    }

    if (!this.isPlacingHand || button !== 0) return;
    if (!this.projectPointerToGround(clientX, clientY, dom, this.handHoverPt)) return;

    if (this.isEditingHand) {
      this.isDraggingHandPos = true;
      this.refreshHandPreview(
        this.handHoverPt.x,
        this.handHoverPt.z,
        this.handCtrl.rotY,
        false
      );
      this.emitHud();
      return;
    }

    this.refreshHandPreview(
      this.handHoverPt.x,
      this.handHoverPt.z,
      this.handCtrl.rotY,
      this.handCtrl.twoHandsMode
    );

    if (!this.handValid) {
      this.audio.playKnockout(false);
      this.setBanner('Tangan tidak boleh melanggar atau menyentuh ceper lain!', 2.0);
      this.emitHud();
      return;
    }

    this.handCtrl.commitPlacement(
      this.handHoverPt.x,
      this.handHoverPt.z,
      this.handCtrl.rotY,
      this.handCtrl.twoHandsMode
    );
    this.sendOnline({
      kind: 'hand_commit',
      posX: this.handHoverPt.x,
      posZ: this.handHoverPt.z,
      rotY: this.handCtrl.rotY,
      twoHands: this.handCtrl.twoHandsMode,
    });
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.prevHandBackup = null;
    this.shootCtrl.suppressLeftClick = false;
    this.handWarningBM = null;
    this.audio.playUiClick();

    const shooter = this.getActiveShooterCap();
    this.cameraCtrl.setMode('tactical');
    this.shootCtrl.setState(true, shooter, this.arena.surface, this.getSelectableShooterCaps());
    this.setBanner('Laluan tangan diletakkan! Sekarang bidik & jentik ceper.', 2.2);
    this.emitHud();
  }

  private projectPointerToGround(
    clientX: number,
    clientY: number,
    dom: HTMLElement,
    out: THREE.Vector3
  ): boolean {
    return this.projectPointerToPlane(clientX, clientY, dom, this.handPlane, out);
  }

  private projectPointerToPlane(
    clientX: number,
    clientY: number,
    dom: HTMLElement,
    plane: THREE.Plane,
    out: THREE.Vector3
  ): boolean {
    const { x: ndcX, y: ndcY } = mapClientPointToViewportNdc(clientX, clientY, dom);
    this.handRaycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cameraCtrl.camera);
    return this.handRaycaster.ray.intersectPlane(plane, out) !== null;
  }

  private refreshHandPreview(x: number, z: number, rotY: number, twoHands: boolean): void {
    const check = this.handCtrl.validatePlacement(
      x,
      z,
      rotY,
      twoHands,
      this.ceperCtrl.caps,
      this.arena.arenaRadius
    );
    this.handValid = check.valid;
    this.handWarningBM = check.reason;
    this.handCtrl.updatePreview(x, z, rotY, twoHands, check.valid);
  }

  public togglePause(): void {
    if (this.state === 'IDLE' || this.state === 'GAME_OVER') return;
    if (this.state === 'PAUSED') {
      this.state = this.prePauseState;
      const canShoot =
        (this.state === 'SHOOTING' || this.state === 'MENIMPANG') && this.isHumanControl();
      this.shootCtrl.setState(
        canShoot,
        canShoot ? this.getActiveShooterCap() : null,
        this.arena.surface,
        canShoot ? this.getSelectableShooterCaps() : []
      );
    } else {
      this.prePauseState = this.state;
      this.state = 'PAUSED';
      this.shootCtrl.setState(false, null, this.arena.surface);
      this.audio.updateScrape(0, this.arena.surface.acoustic);
    }
    this.emitHud();
  }

  public triggerManualReplay(): void {
    if (this.lastShotFrames.length < 10) return;
    if (this.state === 'COLLISION_CHECK' || this.state === 'IDLE') return;
    this.startReplay('replay', () => {
      this.ceperCtrl.syncVisuals(0, this.pulseTime, this.arena.surface);
      this.cameraCtrl.setMode('tactical');
    });
  }

  private replayOnComplete: (() => void) | null = null;

  private startReplay(
    mode: 'replay' | 'menimpang_closeup',
    onComplete: () => void,
    customBanner?: string
  ): void {
    this.replayActive = true;
    this.replayMode = mode;
    this.replayTimer = 0;
    this.replayOnComplete = onComplete;
    this.ceperCtrl.setGuidesVisible(false);
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.cameraCtrl.setFocus(this.replayFocal);
    this.cameraCtrl.setMode(mode);
    this.setBanner(
      customBanner ??
        (mode === 'menimpang_closeup' ? 'ULANG TAYANG MENIMPANG!' : 'ULANG TAYANG GERAK PERLAHAN'),
      2.6
    );
    this.emitHud();
  }

  public update(dt: number): void {
    this.pulseTime += dt;
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.bannerBM = null;
        this.emitHud();
      }
    }

    this.updateLagendaFlames(dt);
    this.toxicCtrl.updateVisuals(dt);
    this.particles.update(dt);
    this.cameraCtrl.update(dt);
    this.envMgr.update(dt);

    if (this.state === 'PAUSED' || this.state === 'GAME_OVER') return;

    if (this.state === 'IDLE') {
      this.menuShowcase.update(dt, this.arena.surface);
      this.physics.step(dt, (ev) => {
        const isCapHit = ev.a.kind === 'cap' && ev.b.kind === 'cap';
        const isHandHit =
          (ev.a.kind === 'cap' && ev.b.kind === 'hand') ||
          (ev.a.kind === 'hand' && ev.b.kind === 'cap');
        if ((isCapHit || isHandHit) && ev.relativeSpeed > 1.2) {
          this.particles.emitBurst(ev.point, isHandHit ? 6 : 10, 0xfbbf24, 3.1, 0.35);
          const capA = ev.a.kind === 'cap' ? this.ceperCtrl.getCapById(ev.a.id) : undefined;
          const capB = ev.b.kind === 'cap' ? this.ceperCtrl.getCapById(ev.b.id) : undefined;
          if (capA?.skin.rarity === 'lagenda' || capB?.skin.rarity === 'lagenda') {
            this.particles.emitDarkFlameBurst(
              ev.point,
              10,
              Math.min(4.5, ev.relativeSpeed * 0.45)
            );
          }
        }
      });
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      return;
    }

    if (this.replayActive) {
      const playbackSpeed = this.replayMode === 'menimpang_closeup' ? 0.28 : 0.34;
      this.replayTimer += dt * playbackSpeed;
      const frames = this.lastShotFrames;
      if (frames.length === 0 || this.replayTimer >= frames[frames.length - 1].time) {
        this.replayActive = false;
        this.ceperCtrl.setGuidesVisible(true);
        const cb = this.replayOnComplete;
        this.replayOnComplete = null;
        cb?.();
        return;
      }

      let idx = 0;
      while (idx < frames.length - 1 && frames[idx + 1].time < this.replayTimer) idx++;
      const f0 = frames[idx];
      const f1 = frames[Math.min(frames.length - 1, idx + 1)];
      const span = Math.max(0.0001, f1.time - f0.time);
      const alpha = Math.min(1, Math.max(0, (this.replayTimer - f0.time) / span));

      for (let i = 0; i < f0.caps.length; i++) {
        const c0 = f0.caps[i];
        const c1 = f1.caps[i];
        const entity = this.ceperCtrl.getCapById(c0.id);
        if (!entity || !c1) continue;
        entity.group.position.set(
          THREE.MathUtils.lerp(c0.position[0], c1.position[0], alpha),
          THREE.MathUtils.lerp(c0.position[1], c1.position[1], alpha),
          THREE.MathUtils.lerp(c0.position[2], c1.position[2], alpha)
        );
        const q0 = new THREE.Quaternion(...c0.quaternion);
        const q1 = new THREE.Quaternion(...c1.quaternion);
        entity.group.quaternion.slerpQuaternions(q0, q1, alpha);
      }
      return;
    }

    if (this.state === 'CAP_SCATTER') {
      if (this.waitingRemoteScatter && !this.remoteScatterLaunched) {
        return;
      }
      this.simElapsed += dt;
      this.physics.step(dt, (ev) => this.handleCollision(ev));

      // Keep all tossed caps softly inside the arena circle while scattering
      const containR = this.arena.arenaRadius * 0.78;
      for (const cap of this.targetMgr.allFiveCaps) {
        const p = cap.body.translation();
        const r = Math.hypot(p.x, p.z);
        if (r > containR) {
          const nx = p.x / r;
          const nz = p.z / r;
          cap.body.setTranslation({ x: nx * containR, y: p.y, z: nz * containR }, true);
          const lv = cap.body.linvel();
          const radialOut = lv.x * nx + lv.z * nz;
          if (radialOut > 0) {
            cap.body.setLinvel(
              {
                x: lv.x - nx * radialOut * 1.6,
                y: lv.y,
                z: lv.z - nz * radialOut * 1.6,
              },
              true
            );
          }
        }
      }

      const { allSettled, fastestGroundedSpeed } = this.ceperCtrl.syncVisuals(
        dt,
        this.pulseTime,
        this.arena.surface
      );
      this.audio.updateScrape(fastestGroundedSpeed, this.arena.surface.acoustic);

      if (!this.waitingRemoteScatter && ((allSettled && this.simElapsed > 0.65) || this.simElapsed > 4.2)) {
        this.audio.updateScrape(0, this.arena.surface.acoustic);
        this.handleScatterSettled();
      }
      return;
    }

    if (this.state === 'TWO_OVERLAP_JUMP') {
      if (this.twoOverlapJumping) {
        this.simElapsed += dt;
        this.physics.step(dt, (ev) => this.handleCollision(ev));

        // Keep jumping caps inside arena bounds
        const containR = this.arena.arenaRadius * 0.8;
        for (const cap of this.targetMgr.allFiveCaps) {
          const p = cap.body.translation();
          const r = Math.hypot(p.x, p.z);
          if (r > containR) {
            const nx = p.x / r;
            const nz = p.z / r;
            cap.body.setTranslation({ x: nx * containR, y: p.y, z: nz * containR }, true);
            const lv = cap.body.linvel();
            const outV = lv.x * nx + lv.z * nz;
            if (outV > 0) {
              cap.body.setLinvel(
                { x: lv.x - nx * outV * 1.5, y: lv.y, z: lv.z - nz * outV * 1.5 },
                true
              );
            }
          }
        }

        const { allSettled, fastestGroundedSpeed } = this.ceperCtrl.syncVisuals(
          dt,
          this.pulseTime,
          this.arena.surface
        );
        this.audio.updateScrape(fastestGroundedSpeed, this.arena.surface.acoustic);

        if ((allSettled && this.simElapsed > 0.45) || this.simElapsed > 3.0) {
          this.audio.updateScrape(0, this.arena.surface.acoustic);
          // Guarantee the jumped caps no longer overlap if they happened to land close
          for (let i = 0; i + 1 < this.overlappingTwoCaps.length; i += 2) {
            const a = this.overlappingTwoCaps[i];
            const b = this.overlappingTwoCaps[i + 1];
            const pa = a.body.translation();
            const pb = b.body.translation();
            const d = Math.hypot(pb.x - pa.x, pb.z - pa.z);
            if (d < CAP_RADIUS * 2.15 || pb.y > CAP_HEIGHT * 0.9 || pa.y > CAP_HEIGHT * 0.9) {
              const ang = d > 0.04 ? Math.atan2(pb.z - pa.z, pb.x - pa.x) : 0.4;
              const minSep = CAP_RADIUS * 2.3;
              this.ceperCtrl.resetCapTransform(a, [pa.x, CAP_HEIGHT * 0.5 + 0.005, pa.z]);
              this.ceperCtrl.resetCapTransform(b, [
                pa.x + Math.cos(ang) * minSep,
                CAP_HEIGHT * 0.5 + 0.005,
                pa.z + Math.sin(ang) * minSep,
              ]);
            }
          }
          this.twoOverlapJumping = false;
          this.overlappingTwoCaps = [];
          if (this.isWaitingRemoteOpponent()) {
            return;
          }
          if (this.isLiveRemoteOnline() && this.isPlayerTurn && this.onlineSession) {
            this.sendOnline({
              kind: 'jump_settled',
              poses: this.exportCapPoses(),
            });
          }
          this.enterCapSelection();
        }
      } else {
        this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
        if (this.isHumanControl()) {
          this.emitHud();
        } else if (!this.isWaitingRemoteOpponent()) {
          this.stateTimer -= dt;
          if (this.stateTimer <= 0) {
            this.jumpTwoOverlapNow();
          }
        }
      }
      return;
    }

    if (this.state === 'JAMBAN_ARRANGE') {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      if (this.jambanArranged) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.shootCtrl.suppressLeftClick = false;
          this.enterTargetSelection();
        }
      } else if (this.isHumanControl()) {
        this.emitHud();
      } else if (!this.isWaitingRemoteOpponent()) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.arrangeJambanNow();
        }
      }
      return;
    }

    if (this.state === 'CAP_SELECTION') {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      if (!this.isHumanControl() && !this.isWaitingRemoteOpponent()) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.chooseInitialCap(this.pickBestCapForComputerDiscard());
        }
      }
      return;
    }

    if (this.state === 'TARGET_SELECTION') {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) {
        this.enterShootingPhase();
      }
      return;
    }

    if ((this.state === 'SHOOTING' || this.state === 'MENIMPANG') && !this.isHumanControl()) {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      if (!this.isWaitingRemoteOpponent()) {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.executeAIShot();
        }
      }
      return;
    }

    if (this.state === 'COLLISION_CHECK') {
      this.simElapsed += dt * this.physics.timeScale;
      this.physics.step(dt, (ev) => this.handleCollision(ev));
      const { allSettled, fastestGroundedSpeed, fastestMovingCap } = this.ceperCtrl.syncVisuals(
        dt * this.physics.timeScale,
        this.pulseTime,
        this.arena.surface
      );
      const toxicRes = this.toxicCtrl.stepCaps(
        this.ceperCtrl.caps,
        dt * this.physics.timeScale,
        this.particles
      );
      if (toxicRes.enteredCaps.length > 0) {
        this.audio.playGroundImpact('sand', 0.85);
        this.setBanner('☣ CEPER TERKENA LENDIR TOKSIK! (LAMBAT & HILANG KAWALAN)', 2.1);
      }
      this.audio.updateScrape(fastestGroundedSpeed, this.arena.surface.acoustic);

      if (fastestMovingCap) {
        const p = fastestMovingCap.body.translation();
        this.cameraCtrl.setFocus(new THREE.Vector3(p.x * 0.7, p.y, p.z * 0.7));
      }

      this.recordReplayFrame(this.simElapsed);

      if (this.physics.timeScale < 1.0) {
        this.physics.timeScale = Math.min(1.0, this.physics.timeScale + dt * 0.9);
      }

      // Live Menimpang physical evaluation on active shooter only (waiting peer receives authoritative turn_result)
      if (
        this.inMenimpangPhase &&
        this.targetMgr.menimpangTarget &&
        !this.isGarip &&
        !this.isWaitingRemoteOpponent()
      ) {
        const shooter = this.getActiveShooterCap();
        if (shooter) {
          this.lastMenimpangEval = this.menimpangDetector.evaluate(
            shooter,
            this.targetMgr.menimpangTarget,
            this.physics,
            dt
          );
          if (this.lastMenimpangEval.confirmed) {
            this.physics.timeScale = 1.0;
            this.audio.updateScrape(0, this.arena.surface.acoustic);
            this.lastShotFrames = this.recordedFrames;
            const tp = this.targetMgr.menimpangTarget.body.translation();
            this.replayFocal.set(tp.x, tp.y, tp.z);
            this.enterScoringPhase(true);
            return;
          }
        }
      }

      if (allSettled || this.simElapsed > 7.5) {
        this.physics.timeScale = 1.0;
        this.audio.updateScrape(0, this.arena.surface.acoustic);
        this.lastShotFrames = this.recordedFrames;

        if (this.isWaitingRemoteOpponent()) {
          if (this.pendingRemoteTurnResult) {
            this.applyRemoteTurnResult(this.pendingRemoteTurnResult);
          } else {
            this.waitingRemoteTurnResult = true;
          }
          return;
        }

        if (this.inMenimpangPhase) {
          if (this.isGarip) {
            this.enterScoringPhase(false, this.getGaripBannerText());
            return;
          }
          // One final check in case it settled right on the last frame
          const shooter = this.getActiveShooterCap();
          const target = this.targetMgr.menimpangTarget;
          if (shooter && target) {
            this.lastMenimpangEval = this.menimpangDetector.evaluate(
              shooter,
              target,
              this.physics,
              0.4
            );
          }
          const success = Boolean(this.lastMenimpangEval?.confirmed);
          if (success && target) {
            const tp = target.body.translation();
            this.replayFocal.set(tp.x, tp.y, tp.z);
          }
          this.enterScoringPhase(success);
        } else {
          this.resolveTargetShotOutcome();
        }
      } else {
        this.emitHud();
      }
      return;
    }

    if (this.state === 'NEXT_TARGET') {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) {
        if (this.targetMgr.getRemainingCount() > 0) {
          this.enterTargetSelection();
        } else {
          this.enterMenimpangPhase();
        }
      }
      return;
    }

    if (this.state === 'MENIMBANG') {
      if (this.remoteHandDirty && !this.isWaitingRemoteOpponent()) {
        this.broadcastMenimbangHandThrottled();
      }
      this.physics.step(dt, (ev) => this.handleCollision(ev));
      const prevStage = this.menimbangCtrl.stage;
      const stepRes = this.menimbangCtrl.update(dt, this.pulseTime);
      if (prevStage === 'metering' && this.menimbangCtrl.stage === 'tossing') {
        this.audio.playFlickSnap(this.menimbangCtrl.lastTossWasGreen ? 0.42 : 0.92);
        this.setBanner(`${this.getOpponentUpper()} MELAMBUNG CEPER!`, 1.8);
      }
      if (prevStage !== 'capture_ready' && this.menimbangCtrl.stage === 'capture_ready') {
        if (this.isLiveRemoteOnline() && !this.isWaitingRemoteOpponent()) {
          const { hostScore, guestScore } = this.getScoresForSync();
          this.sendOnline({
            kind: 'menimbang_capture_ready',
            caughtIndices: this.menimbangCtrl.getCaughtCapIndices(),
            caughtCount: this.menimbangCtrl.caughtCount,
            hostScore,
            guestScore,
          });
        }
        this.setBanner(
          this.isHumanControl() ? 'TEKAN TANGKAP!' : `${this.getOpponentUpper()} TANGKAP CEPER!`,
          2.2
        );
      }
      if (prevStage === 'capture_ready' && this.menimbangCtrl.stage === 'capturing') {
        this.audio.playFlickSnap(0.45);
      }
      if (stepRes.tangkapSnatched) {
        this.audio.playMetalClink(0.9);
        this.audio.playKnockout(true);
        this.particles.emitBurst(
          new THREE.Vector3(this.menimbangCtrl.handX, MENIMBANG_HAND_Y + 0.16, this.menimbangCtrl.handZ),
          16,
          0x38bdf8,
          3.6,
          0.44
        );
      }
      if (!this.isWaitingRemoteOpponent()) {
        for (const hit of stepRes.newlyCaught) {
          const pts = this.scoring.awardMenimbangCap(this.isPlayerTurn);
          this.menimbangEarnedThisRound += pts;
          this.audio.playCoinTick(this.menimbangCtrl.caughtCount * 2);
          this.particles.emitBurst(hit.position, 10, 0xfacc15, 2.9, 0.36);
          if (this.isLiveRemoteOnline()) {
            const { hostScore, guestScore } = this.getScoresForSync();
            this.sendOnline({
              kind: 'menimbang_cap_state',
              capIndex: hit.index,
              outcome: 'caught',
              caughtCount: this.menimbangCtrl.caughtCount,
              caughtStackIdx: hit.caughtStackIdx,
              offsetX: hit.offsetX,
              offsetZ: hit.offsetZ,
              tiltX: hit.tiltX,
              tiltZ: hit.tiltZ,
              hostScore,
              guestScore,
            });
          }
        }
        for (const defl of stepRes.newlyDeflected) {
          this.audio.playMetalClink(0.55);
          this.particles.emitBurst(defl.position, 6, 0xf97316, 2.2, 0.25);
          if (this.isLiveRemoteOnline()) {
            const { hostScore, guestScore } = this.getScoresForSync();
            this.sendOnline({
              kind: 'menimbang_cap_state',
              capIndex: defl.index,
              outcome: 'missed',
              caughtCount: this.menimbangCtrl.caughtCount,
              hostScore,
              guestScore,
            });
          }
        }
        for (const miss of stepRes.newlyMissed) {
          if (this.isLiveRemoteOnline()) {
            const { hostScore, guestScore } = this.getScoresForSync();
            this.sendOnline({
              kind: 'menimbang_cap_state',
              capIndex: miss.index,
              outcome: 'missed',
              caughtCount: this.menimbangCtrl.caughtCount,
              hostScore,
              guestScore,
            });
          }
        }
      }
      if (stepRes.justFinished) {
        if (this.isWaitingRemoteOpponent()) {
          if (this.pendingRemoteMenimbangResult) {
            this.applyRemoteMenimbangResult(this.pendingRemoteMenimbangResult);
          } else {
            this.waitingRemoteMenimbangResult = true;
          }
        } else {
          this.finishMenimbangPhase();
        }
      } else if (
        this.menimbangCtrl.stage === 'metering' ||
        stepRes.newlyCaught.length > 0 ||
        stepRes.newlyDeflected.length > 0 ||
        stepRes.newlyMissed.length > 0 ||
        prevStage !== this.menimbangCtrl.stage
      ) {
        this.emitHud();
      }
      return;
    }

    if (this.state === 'SCORING') {
      if (this.menimbangCtrl.stage !== 'idle') {
        this.physics.step(dt, (ev) => this.handleCollision(ev));
        this.menimbangCtrl.update(dt, this.pulseTime);
      } else {
        this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      }
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) {
        if (this.pendingMenimbang) {
          this.pendingMenimbang = false;
          this.enterMenimbangPhase();
        } else {
          this.enterNextRound();
        }
      }
      return;
    }

    if (this.state === 'NEXT_ROUND') {
      this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) {
        this.setupRound();
      }
      return;
    }

    // Idle in SHOOTING / MENIMPANG
    this.ceperCtrl.syncVisuals(dt, this.pulseTime, this.arena.surface);
  }

  private getGaripBannerText(): string {
    if (this.garipReason === 'jamban_obstacle') {
      return 'GARIP! TERKENA JAMBAN TENGAH!';
    }
    return this.garipReason === 'target_hit_other'
      ? 'GARIP! SASARAN TERKENA CEPER LAIN!'
      : 'GARIP! PANTUL TERKENA CEPER LAIN!';
  }

  private handleCollision(ev: CollisionEventInfo): void {
    const speed = ev.relativeSpeed;
    const isCapCap = ev.a.kind === 'cap' && ev.b.kind === 'cap';
    if (!isCapCap && speed < 0.4) return;
    if (isCapCap && speed < 0.12) return;

    const isCapHand =
      (ev.a.kind === 'cap' && ev.b.kind === 'hand') ||
      (ev.b.kind === 'cap' && ev.a.kind === 'hand');
    const isCapGround =
      (ev.a.kind === 'cap' && ev.b.kind === 'ground') ||
      (ev.b.kind === 'cap' && ev.a.kind === 'ground');

    if (isCapHand) {
      this.shooterBounced = true;
      const intensity = Math.min(0.85, speed / 14);
      this.audio.playGroundImpact('sand', intensity);
      if (speed > 1.2) {
        this.particles.emitBurst(ev.point, 6, 0x22d3ee, 2.5, 0.25);
      }
      return;
    }

    if (isCapCap) {
      if (speed >= 0.4) {
        const intensity = Math.min(1, speed / 16);
        this.audio.playMetalClink(intensity);
        if (speed > 3.5) {
          this.particles.emitBurst(ev.point, Math.min(12, Math.floor(speed)), 0xfde047, 3.6, 0.3);
          this.cameraCtrl.addShake(Math.min(0.6, speed / 26));
        }
      }

      const hitCapA = this.ceperCtrl.getCapById(ev.a.id);
      const hitCapB = this.ceperCtrl.getCapById(ev.b.id);
      if (
        (hitCapA?.skin.rarity === 'lagenda' || hitCapB?.skin.rarity === 'lagenda') &&
        speed > 1.6
      ) {
        this.particles.emitDarkFlameBurst(ev.point, 14, Math.min(5.2, speed * 0.45));
      }

      const shooter = this.getActiveShooterCap();
      const target = this.inMenimpangPhase
        ? this.targetMgr.menimpangTarget
        : this.targetMgr.currentTarget;

      // Evaluate traditional Garip rule (only during active shooting/menimpang, not initial scatter)
      if (this.state === 'COLLISION_CHECK' && shooter && target && !this.isGarip) {
        const jambanObstacleIds = this.jambanArranged
          ? this.targetMgr.allFiveCaps
              .filter((c) => c.label === 'Penghalang Jamban')
              .map((c) => c.id)
          : undefined;
        const garipCheck = evaluateGaripCollision({
          capAId: ev.a.id,
          capBId: ev.b.id,
          shooterId: shooter.id,
          targetId: target.id,
          shooterHadPriorContact: this.hitSelectedTarget || this.shooterBounced,
          inMenimpangPhase: this.inMenimpangPhase,
          jambanObstacleIds,
        });
        if (garipCheck.isGarip) {
          this.isGarip = true;
          this.garipReason = garipCheck.reason;
          this.hadDramaticHit = false;
          this.replayFocal.set(ev.point.x, ev.point.y, ev.point.z);
          this.physics.timeScale = 0.45;
          this.particles.emitBurst(ev.point, 10, 0xf43f5e, 3.2, 0.35);
          this.setBanner('GARIP!', 1.1);
          this.audio.playGarip();
        }
      }

      // Check which cap the active shooter hit FIRST!
      if (shooter && !this.inMenimpangPhase) {
        const otherId =
          ev.a.id === shooter.id ? ev.b.id : ev.b.id === shooter.id ? ev.a.id : null;
        if (otherId) {
          const hitCap = this.ceperCtrl.getCapById(otherId);
          if (hitCap && hitCap.role === 'target') {
            if (!this.firstHitTargetCap) {
              this.firstHitTargetCap = hitCap;
              if (hitCap.id === this.targetMgr.currentTarget?.id) {
                this.hitSelectedTarget = true;
                if (speed > 6.5 && !this.isGarip) {
                  this.hadDramaticHit = true;
                  this.replayFocal.set(ev.point.x, ev.point.y, ev.point.z);
                  this.physics.timeScale = 0.42;
                }
              }
            }
          }
        }
      }
    } else if (isCapGround && speed > 1.2) {
      const intensity = Math.min(1, speed / 15);
      this.audio.playGroundImpact(this.arena.surface.acoustic, intensity);
      const dustColor =
        this.arena.surface.acoustic === 'sand'
          ? 0xd6b07c
          : this.arena.surface.acoustic === 'dirt'
            ? 0xa16207
            : 0x94a3b8;
      if (speed > 3.0) {
        this.particles.emitBurst(ev.point, 5, dustColor, 1.9, 0.34);
      }
      const capObj = this.ceperCtrl.getCapById(ev.a.kind === 'cap' ? ev.a.id : ev.b.id);
      if (capObj?.skin.rarity === 'lagenda' && speed > 2.4) {
        this.particles.emitDarkFlameBurst(ev.point, 8, Math.min(3.5, speed * 0.32));
      }
    }
  }

  private updateLagendaFlames(dt: number): void {
    if (this.state === 'PAUSED' || this.state === 'GAME_OVER' || this.replayActive) return;

    const perfScale =
      this.settings.graphicsQuality === 'low' ? 0.35 : isMobileDevice() ? 0.45 : 1.0;

    for (const cap of this.ceperCtrl.caps) {
      if (cap.stored || cap.discarded || cap.skin.rarity !== 'lagenda') continue;
      const p = cap.body.translation();
      const lv = cap.body.linvel();
      const speed = Math.hypot(lv.x, lv.y, lv.z);

      const rate = (speed > 1.2 ? 56 : 10) * perfScale;
      let expected = dt * rate;
      while (expected >= 1 || (expected > 0 && Math.random() < expected)) {
        expected -= 1;
        this.particles.emitDarkFlameWisp(p, { x: lv.x, z: lv.z }, speed > 1.2 ? 1.2 : 0.9);
      }
    }
  }

  private broadcastTurnResult(
    outcome: 'next_target' | 'retry_shot' | 'switch_turn' | 'menimpang_win' | 'menimpang_fail',
    banner: string
  ): void {
    if (!this.isLiveRemoteOnline() || !this.onlineSession) return;
    const { hostScore, guestScore } = this.getScoresForSync();
    const nextTurnRole: 'host' | 'guest' = this.isPlayerTurn
      ? this.onlineSession.role
      : this.onlineSession.role === 'host'
        ? 'guest'
        : 'host';
    this.sendOnline({
      kind: 'turn_result',
      outcome,
      banner,
      poses: this.exportCapPoses(),
      nextTurnRole,
      retriesLeft: this.retriesLeft,
      currentPairIndex: this.targetMgr.currentPairIndex,
      completedPairs: this.targetMgr.pairs.map((p) => p.completed),
      hostScore,
      guestScore,
      hostMenimpangCount: this.scoring.menimpangSuccessCount,
    });
  }

  private resolveTargetShotOutcome(): void {
    const selectedTarget = this.targetMgr.currentTarget;

    if (this.isGarip) {
      // Garip foul: play slow-motion VAR replay focused on the Garip collision, then switch turn
      this.audio.playKnockout(false);
      const garipBanner = this.getGaripBannerText();
      const proceedGarip = () => {
        this.handleMissedOrFouledShot(garipBanner);
      };
      if (this.lastShotFrames.length > 8) {
        this.startReplay('replay', proceedGarip, 'ULANG TAYANG GARIP! (GERAK PERLAHAN)');
      } else {
        proceedGarip();
      }
      return;
    }

    if (this.hitSelectedTarget && selectedTarget) {
      // Valid hit on the designated pair target!
      const pts = this.scoring.awardTargetHit(this.isPlayerTurn);
      this.targetMgr.markCurrentPairCompleted();
      this.audio.playKnockout(true);
      this.retriesLeft = this.scoring.rules.maxRetriesPerTurn;
      const hitBanner = `BAAM! TEPAT KENA! +${pts} MATA`;

      const proceed = () => {
        this.broadcastTurnResult('next_target', hitBanner);
        this.state = 'NEXT_TARGET';
        this.stateTimer = 0.95;
        this.setBanner(hitBanner, 2.0);
        this.emitHud();
      };

      if (this.settings.autoSlowMoReplay && this.hadDramaticHit && this.lastShotFrames.length > 16) {
        this.startReplay('replay', proceed);
      } else {
        proceed();
      }
      return;
    }

    if (this.firstHitTargetCap && this.firstHitTargetCap.id !== selectedTarget?.id) {
      // Foul: hit an unselected cap first!
      const pen = this.scoring.applyWrongCapPenalty(this.isPlayerTurn);
      this.audio.playKnockout(false);
      this.handleMissedOrFouledShot(`SALAH SASARAN! -${pen} MATA`);
      return;
    }

    // Complete miss
    this.audio.playKnockout(false);
    this.handleMissedOrFouledShot('TIDAK KENA SASARAN!');
  }

  private handleMissedOrFouledShot(bannerMsg: string): void {
    const isTurnBasedMode =
      this.mode === 'vs_komputer' || this.mode === 'vs_tournament' || this.mode === 'vs_online';

    if (isTurnBasedMode && this.scoring.rules.missRule === 'switch_turn') {
      // Switch turn and restart the 5-cap selection from scratch for the new player/computer
      this.isPlayerTurn = !this.isPlayerTurn;
      if (!this.isPlayerTurn) this.toxicCtrl.clear();
      this.retriesLeft = this.scoring.rules.maxRetriesPerTurn;
      this.handCtrl.clearHand();
      this.isPlacingHand = false;
      this.shootCtrl.suppressLeftClick = true;
      this.ceperCtrl.updatePairVisuals(null, null, null, null);
      this.broadcastTurnResult('switch_turn', bannerMsg);
      this.state = 'NEXT_ROUND';
      this.stateTimer = 1.35;
      this.setBanner(bannerMsg, 1.4);
      this.emitHud();
      return;
    }

    if (this.mode === 'latihan') {
      if (this.jambanArranged) {
        this.targetMgr.arrangeJambanFormation(this.ceperCtrl);
      }
      this.enterShootingPhase(bannerMsg);
      return;
    }

    this.retriesLeft--;
    if (this.retriesLeft <= 0) {
      if (isTurnBasedMode) {
        this.isPlayerTurn = !this.isPlayerTurn;
        if (!this.isPlayerTurn) this.toxicCtrl.clear();
        this.retriesLeft = this.scoring.rules.maxRetriesPerTurn;
        this.handCtrl.clearHand();
        this.ceperCtrl.updatePairVisuals(null, null, null, null);
        this.broadcastTurnResult('switch_turn', bannerMsg);
        this.state = 'NEXT_ROUND';
        this.stateTimer = 1.35;
        this.setBanner(bannerMsg, 1.4);
        this.emitHud();
        return;
      } else {
        this.retriesLeft = this.scoring.rules.maxRetriesPerTurn;
      }
    }
    this.broadcastTurnResult('retry_shot', bannerMsg);
    this.enterShootingPhase(bannerMsg);
  }

  private enterScoringPhase(menimpangSuccess: boolean, customFailBanner?: string): void {
    this.state = 'SCORING';
    this.pendingMenimbang = true;
    this.shootCtrl.setState(false, null, this.arena.surface);

    const finalizeScoring = (outcome: 'menimpang_win' | 'menimpang_fail', msg: string) => {
      this.broadcastTurnResult(outcome, msg);
      this.state = 'SCORING';
      this.stateTimer = 1.45;
      this.emitHud();
    };

    if (menimpangSuccess) {
      const { totalAwarded, comboBonus } = this.scoring.awardMenimpang(this.isPlayerTurn);
      if (this.isPlayerTurn) {
        this.progress.menimpangCount++;
        this.saveProgress();
      }
      this.audio.playMenimpangSuccess();
      const msg =
        comboBonus > 0
          ? `BAAM! MENIMPANG BERJAYA! +${totalAwarded} MATA (KOMBO +${comboBonus})`
          : `BAAM! MENIMPANG BERJAYA! +${totalAwarded} MATA`;
      this.setBanner(msg, 2.8);

      if (this.settings.autoSlowMoReplay && this.lastShotFrames.length > 14) {
        this.startReplay('menimpang_closeup', () => finalizeScoring('menimpang_win', msg));
      } else {
        this.cameraCtrl.setFocus(this.replayFocal);
        this.cameraCtrl.setMode('menimpang_closeup');
        finalizeScoring('menimpang_win', msg);
      }
    } else {
      this.scoring.failMenimpang(this.isPlayerTurn);
      this.audio.playKnockout(false);
      const failText = customFailBanner ?? 'MENIMPANG GAGAL — 0 Mata';
      if (this.isGarip && this.lastShotFrames.length > 8) {
        this.startReplay(
          'menimpang_closeup',
          () => {
            this.setBanner(failText, 2.2);
            finalizeScoring('menimpang_fail', failText);
          },
          'ULANG TAYANG GARIP! (GERAK PERLAHAN)'
        );
      } else {
        this.setBanner(failText, 2.2);
        finalizeScoring('menimpang_fail', failText);
      }
    }
  }

  private enterMenimbangPhase(): void {
    this.state = 'MENIMBANG';
    this.inMenimpangPhase = false;
    this.menimbangEarnedThisRound = 0;
    this.handCtrl.clearHand();
    this.isPlacingHand = false;
    this.isEditingHand = false;
    this.ceperCtrl.updatePairVisuals(null, null, null, null);
    this.ceperCtrl.setSelectedTarget(null);
    this.ceperCtrl.setActiveShooter(null);
    this.shootCtrl.setState(false, null, this.arena.surface);
    this.shootCtrl.suppressLeftClick = this.isHumanControl();

    this.remoteHandDirty = false;
    const isStage2WeakMenimbang =
      this.mode === 'vs_tournament' &&
      this.activeTournamentStage === 2 &&
      !this.isHumanControl();
    this.menimbangCtrl.start(
      this.targetMgr.allFiveCaps,
      this.arena.surface,
      this.scoring.difficultyLevel,
      !this.isHumanControl() && !this.isWaitingRemoteOpponent(),
      this.isWaitingRemoteOpponent(),
      isStage2WeakMenimbang
    );

    this.cameraCtrl.clearTargetFocus();
    this.cameraCtrl.setFocus(new THREE.Vector3(0, MENIMBANG_HAND_Y, 0));
    this.cameraCtrl.setMode('menimbang');
    this.audio.setBattleIntensity(0.88);

    if (this.isHumanControl()) {
      this.setBanner('FASA MENIMBANG!', 2.4);
    } else {
      this.setBanner(`${this.getOpponentUpper()} MENIMBANG!`, 1.8);
    }
    this.emitHud();
  }

  private finishMenimbangPhase(): void {
    this.shootCtrl.suppressLeftClick = false;
    const caught = this.menimbangCtrl.caughtCount;
    const total = this.menimbangCtrl.totalCaps;
    const earned = this.menimbangEarnedThisRound;

    if (this.isLiveRemoteOnline() && this.isPlayerTurn) {
      const { hostScore, guestScore } = this.getScoresForSync();
      this.sendOnline({
        kind: 'menimbang_result',
        caughtCount: caught,
        caughtIndices: this.menimbangCtrl.getCaughtCapIndices(),
        earned,
        hostScore,
        guestScore,
      });
    }

    if (caught === total) {
      this.audio.playMenimpangSuccess();
      this.setBanner(`PENUH ${caught}/${total}! +${earned} MATA`, 2.4);
    } else if (caught > 0) {
      this.audio.playKnockout(true);
      this.setBanner(`SAMBUT ${caught}/${total}! +${earned} MATA`, 2.2);
    } else {
      this.audio.playKnockout(false);
      this.setBanner('TERLEPAS! 0 MATA', 2.0);
    }

    this.state = 'SCORING';
    this.pendingMenimbang = false;
    this.stateTimer = 1.85;
    this.emitHud();
  }

  private enterNextRound(): void {
    this.menimbangCtrl.reset();
    this.toxicCtrl.clear();
    const stageCfg =
      this.mode === 'vs_tournament' ? getTournamentStage(this.activeTournamentStage) : null;
    const maxRounds =
      this.mode === 'latihan'
        ? 999
        : stageCfg
          ? stageCfg.rounds
          : this.mode === 'vs_online' && this.onlineSession
            ? this.onlineSession.rounds
            : 3;
    if (this.scoring.round >= maxRounds) {
      this.finishMatchEnd(false);
      return;
    }

    this.scoring.round++;
    this.scoring.difficultyLevel++;
    this.state = 'NEXT_ROUND';
    this.stateTimer = 1.2;
    const stageBanner = stageCfg
      ? `TAHAP ${stageCfg.stage} • PUSINGAN ${this.scoring.round}/${stageCfg.rounds}`
      : `PUSINGAN ${this.scoring.round} — Tahap Kesukaran Meningkat!`;
    this.setBanner(stageBanner, 2.2);
    this.emitHud();
  }

  private finishMatchEnd(fromRemoteMatchEnd = false): void {
    if (this.state === 'GAME_OVER') return;
    this.menimbangCtrl.reset();
    this.toxicCtrl.clear();
    const stageCfg =
      this.mode === 'vs_tournament' ? getTournamentStage(this.activeTournamentStage) : null;
    const isCompetitive =
      this.mode === 'vs_komputer' || this.mode === 'vs_tournament' || this.mode === 'vs_online';
    const won = isCompetitive ? this.scoring.score >= this.scoring.aiScore : true;

    if (!fromRemoteMatchEnd && this.mode === 'vs_online' && this.isLiveRemoteOnline()) {
      const { hostScore, guestScore } = this.getScoresForSync();
      this.sendOnline({
        kind: 'match_end',
        hostScore,
        guestScore,
        hostMenimpangCount: this.scoring.menimpangSuccessCount,
      });
    }

    let starsEarned: number | undefined;
    let nextStageUnlocked: boolean | undefined;
    const baseCoins = Math.max(8, Math.round(this.scoring.score / 15));
    const effectiveTournamentReward: RewardType | null = stageCfg
      ? getEffectiveTournamentRewardType(stageCfg, this.progress)
      : null;

    if (stageCfg) {
      starsEarned = calculateTournamentStars(
        won,
        this.scoring.score,
        this.scoring.aiScore,
        this.scoring.menimpangSuccessCount
      );
      if (won) {
        nextStageUnlocked = applyTournamentResult(
          this.progress,
          stageCfg.stage,
          starsEarned
        );
      }
    }

    const coinsBefore = this.progress.coins;
    let rewardType: RewardType = 'coins';
    let secretOutcome: 'coins' | 'skin' | undefined;
    let unlockedSkin = undefined;
    let coinsEarned = won ? baseCoins : 5;

    if (won && isCompetitive) {
      const bonusBase = stageCfg ? stageCfg.rewardCoins : this.mode === 'vs_online' ? 22 : 15;
      const totalBaseCoins = baseCoins + bonusBase;
      const preferredType: RewardType = effectiveTournamentReward
        ? effectiveTournamentReward
        : this.mode === 'vs_online'
          ? 'coins'
          : (() => {
              const r = Math.random();
              return r < 0.45 ? 'coins' : r < 0.8 ? 'secret' : 'skin';
            })();
      const rolled = resolveWinReward(
        this.progress,
        preferredType,
        totalBaseCoins,
        Math.random,
        stageCfg ? getTournamentStageRewardOptions(stageCfg) : undefined
      );
      rewardType = rolled.rewardType;
      secretOutcome = rolled.secretOutcome;
      coinsEarned = rolled.coinsEarned;
      unlockedSkin = rolled.unlockedSkin;
    }

    this.progress.coins += coinsEarned;
    if (won) this.progress.wins++;
    if (this.scoring.score > this.progress.bestScore) {
      this.progress.bestScore = this.scoring.score;
    }
    this.saveProgress();

    this.state = 'GAME_OVER';
    this.emitHud();
    this.onMatchEnd({
      won,
      title:
        stageCfg
          ? won
            ? `Tahap ${stageCfg.stage} Berjaya!`
            : `Terkandas di Tahap ${stageCfg.stage}`
          : this.mode === 'vs_online'
            ? won
              ? 'Menang!'
              : 'Kalah!'
            : this.mode === 'vs_komputer'
              ? won
                ? 'Tahniah!'
                : 'Bot Mendahului'
              : 'Pusingan Latihan Tamat!',
      subtitle: stageCfg
        ? `${stageCfg.name} • Lawan: ${stageCfg.opponentName}`
        : this.mode === 'vs_online'
          ? `${this.onlineSession?.subMode === 'vs_friends' ? 'VS Friends' : 'Online 1v1'} • Menimpang Berjaya: ${this.scoring.menimpangSuccessCount} kali`
          : `Menimpang Berjaya: ${this.scoring.menimpangSuccessCount} kali`,
      rewardType,
      secretOutcome,
      coinsBefore,
      coinsEarned,
      unlockedSkin,
      score: this.scoring.score,
      aiScore: this.scoring.aiScore,
      menimpangCount: this.scoring.menimpangSuccessCount,
      tournamentStage: stageCfg?.stage,
      onlineSubMode: this.onlineSession?.subMode,
      opponentName: stageCfg?.opponentName,
      starsEarned,
      nextStageUnlocked,
    });
    trackGameEvent('match_end', {
      mode: this.mode,
      arena_id: this.arena.id,
      won,
      player_score: this.scoring.score,
      opponent_score: this.scoring.aiScore,
      tournament_stage: stageCfg?.stage,
    });
  }

  private recordReplayFrame(time: number): void {
    if (this.recordedFrames.length > 360) return;
    this.recordedFrames.push({
      time,
      caps: this.ceperCtrl.caps.map((c) => {
        const p = c.body.translation();
        const r = c.body.rotation();
        return {
          id: c.id,
          position: [p.x, p.y, p.z],
          quaternion: [r.x, r.y, r.z, r.w],
        };
      }),
    });
  }

  private findCapNearPoint(x: number, z: number): CeperCap | null {
    const activeCaps = this.ceperCtrl.caps.filter((c) => !c.stored && !c.discarded);
    // Prefer exact 3D mesh raycast hit so upper stacked caps are selected cleanly
    const meshes = activeCaps.map((c) => c.shellMesh);
    const hits = this.handRaycaster.intersectObjects(meshes, false);
    if (hits.length > 0) {
      const hitMesh = hits[0].object;
      const matched = activeCaps.find((c) => c.shellMesh === hitMesh);
      if (matched) return matched;
    }

    let best: CeperCap | null = null;
    let bestScore = Infinity;
    for (const cap of activeCaps) {
      const p = cap.body.translation();
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < CAP_RADIUS * 2.1) {
        // Favor higher Y when two caps overlap horizontally
        const score = d - p.y * 1.8;
        if (score < bestScore) {
          bestScore = score;
          best = cap;
        }
      }
    }
    return best;
  }

  private getActiveShooterCap(): CeperCap | null {
    return this.playerCap;
  }

  private setBanner(msg: string, duration = 2.0): void {
    this.bannerBM = msg;
    this.bannerTimer = duration;
  }

  private getOverlapButtonScreenPos(): { xPct: number; yPct: number } | null {
    const activeCluster =
      this.state === 'TWO_OVERLAP_JUMP' && !this.twoOverlapJumping
        ? this.overlappingTwoCaps
        : this.state === 'JAMBAN_ARRANGE' && !this.jambanArranged
          ? this.jambanOverlapCaps
          : null;

    if (!activeCluster || activeCluster.length === 0) {
      return null;
    }

    let sumX = 0;
    let sumZ = 0;
    let maxY = 0;
    for (const c of activeCluster) {
      const p = c.body.translation();
      sumX += p.x;
      sumZ += p.z;
      if (p.y > maxY) maxY = p.y;
    }
    const worldPt = new THREE.Vector3(
      sumX / activeCluster.length,
      maxY + 0.34,
      sumZ / activeCluster.length
    );
    worldPt.project(this.cameraCtrl.camera);
    const rawXPct = (worldPt.x * 0.5 + 0.5) * 100 + 4.5;
    const rawYPct = (-worldPt.y * 0.5 + 0.5) * 100 - 3.5;
    return {
      xPct: Math.min(86, Math.max(14, rawXPct)),
      yPct: Math.min(76, Math.max(18, rawYPct)),
    };
  }

  private getPhaseTitleBM(): string {
    if (this.state === 'CAP_SCATTER') return 'TABUR';
    if (this.state === 'TWO_OVERLAP_JUMP') return 'TINDIH';
    if (this.state === 'JAMBAN_ARRANGE') return 'JAMBAN';
    if (this.state === 'CAP_SELECTION') return 'BUANG';
    if (this.state === 'TARGET_SELECTION') return 'SASARAN';
    if (this.state === 'MENIMBANG') return 'MENIMBANG';
    if (this.inMenimpangPhase) return 'MENIMPANG';
    if (this.state === 'SHOOTING' || this.state === 'COLLISION_CHECK') return 'MENEMBAK';
    if (this.state === 'NEXT_TARGET') return 'SETERUSNYA';
    if (this.state === 'SCORING') return 'MARKAH';
    if (this.state === 'NEXT_ROUND') return 'SETERUSNYA';
    return 'CEPER';
  }

  public emitHud(): void {
    const aimDeg = this.currentAim
      ? Math.round((Math.atan2(this.currentAim.directionX, -this.currentAim.directionZ) * 180) / Math.PI)
      : 0;

    const currentTarget = this.inMenimpangPhase
      ? this.targetMgr.menimpangTarget
      : this.targetMgr.currentTarget;

    const totalRounds =
      this.mode === 'latihan'
        ? undefined
        : this.mode === 'vs_tournament'
          ? getTournamentStage(this.activeTournamentStage).rounds
          : 3;

    this.onHudUpdate({
      state: this.state,
      mode: this.mode,
      arenaId: this.arena.id,
      phaseTitleBM: this.getPhaseTitleBM(),
      turnLabelBM: this.getCurrentTurnNameBM(),
      opponentName: this.getOpponentName(),
      isPlayerTurn: this.isPlayerTurn,
      round: this.scoring.round,
      totalRounds,
      difficultyLevel: this.scoring.difficultyLevel,
      score: this.scoring.score,
      aiScore: this.scoring.aiScore,
      targetsCompleted: this.targetMgr.getCompletedCount(),
      targetsRemaining: this.targetMgr.getRemainingCount(),
      totalTargets: this.targetMgr.pairs.length || 2,
      currentTargetLabel: currentTarget?.label ?? '-',
      menimpangSuccessCount: this.scoring.menimpangSuccessCount,
      menimpangCombo: this.scoring.menimpangCombo,
      retriesLeft: this.retriesLeft,
      powerPercent: this.currentAim ? Math.round(this.currentAim.power * 100) : 0,
      elevationDegrees: Math.round((this.shootCtrl.elevation * 180) / Math.PI),
      aimAngleDegrees: aimDeg,
      isDraggingAim: this.isDraggingAim,
      isAimCancelHovered: this.isAimCancelHovered,
      bannerBM: this.bannerBM,
      peakSpeed: Math.round(this.ceperCtrl.peakLinearSpeed * 10) / 10,
      peakSpinRpm: Math.round(this.ceperCtrl.peakSpinRpm),
      canReplay: this.lastShotFrames.length > 10 && (this.state === 'SHOOTING' || this.state === 'MENIMPANG'),
      menimpangEval: this.lastMenimpangEval,
      isPlacingHand: this.isPlacingHand,
      isEditingHand: this.isEditingHand,
      jambanArranged: this.jambanArranged,
      twoOverlapJumping: this.twoOverlapJumping,
      overlapButtonPos: this.getOverlapButtonScreenPos(),
      handPlaced: this.handCtrl.isPlaced,
      handValid: this.handValid,
      handTwoMode: this.handCtrl.twoHandsMode,
      handWarningBM: this.handWarningBM,
      storedCapName: this.targetMgr.discardedCap ? this.targetMgr.discardedCap.skin.name : null,
      menimbangStage: this.menimbangCtrl.stage,
      menimbangCaughtCount: this.menimbangCtrl.caughtCount,
      menimbangTotalCaps: this.menimbangCtrl.totalCaps,
      menimbangPointsPerCap: this.scoring.rules.menimbangPointsPerCap,
      menimbangEarnedPoints: this.menimbangEarnedThisRound,
      menimbangMeterValue: this.menimbangCtrl.meterValue,
      menimbangMeterInGreen: this.menimbangCtrl.isMeterInGreen(),
      toxicActive: this.toxicCtrl.isActiveForTurn(),
    });
  }
}

