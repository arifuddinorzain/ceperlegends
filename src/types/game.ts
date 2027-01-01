export type GameState =
  | 'IDLE'
  | 'CAP_SCATTER'
  | 'TWO_OVERLAP_JUMP'
  | 'JAMBAN_ARRANGE'
  | 'CAP_SELECTION'
  | 'TARGET_SELECTION'
  | 'SHOOTING'
  | 'COLLISION_CHECK'
  | 'NEXT_TARGET'
  | 'MENIMPANG'
  | 'MENIMBANG'
  | 'SCORING'
  | 'NEXT_ROUND'
  | 'PAUSED'
  | 'GAME_OVER';

export type PlayMode = 'vs_komputer' | 'vs_tournament' | 'vs_online' | 'latihan';

export type OnlineSubMode = 'quick_1v1' | 'vs_friends';

export interface OnlineMatchSession {
  subMode: OnlineSubMode;
  isLiveRemote: boolean;
  role: 'host' | 'guest';
  roomCode?: string;
  playerName: string;
  playerSkinId?: string;
  opponentName: string;
  opponentSkinId?: string;
  arenaId: ArenaId;
  rounds: number;
}

export interface CapPoseSnapshot {
  index: number;
  pos: [number, number, number];
  quat: [number, number, number, number];
  completed: boolean;
  discarded: boolean;
}

export interface ScatterLaunchCapParams {
  pos: [number, number, number];
  quat: [number, number, number, number];
  vel: [number, number, number];
  torque: [number, number, number];
}

export interface MenimbangTossCapVelocity {
  vel: [number, number, number];
  driftX: number;
  driftZ: number;
  spin: [number, number, number];
}

export type OnlineStickerId = 'noob' | 'good_job' | 'power' | 'nice_try' | 'cry' | 'love';

export type OnlineGamePacket =
  | {
      kind: 'round_scatter';
      round: number;
      skinId: string;
      activeTurnRole: 'host' | 'guest';
      caps: ScatterLaunchCapParams[];
    }
  | {
      kind: 'round_init';
      round: number;
      skinId: string;
      poses: CapPoseSnapshot[];
      activeTurnRole: 'host' | 'guest';
    }
  | { kind: 'jump_overlap' }
  | { kind: 'jump_settled'; poses: CapPoseSnapshot[] }
  | { kind: 'arrange_jamban' }
  | { kind: 'discard_cap'; capIndex: number }
  | { kind: 'hand_commit'; posX: number; posZ: number; rotY: number; twoHands: boolean }
  | { kind: 'hand_remove' }
  | { kind: 'shoot'; capIndex: number; params: FlickParameters; fromPos: [number, number, number] }
  | {
      kind: 'turn_result';
      outcome: 'next_target' | 'retry_shot' | 'switch_turn' | 'menimpang_win' | 'menimpang_fail';
      banner: string;
      poses: CapPoseSnapshot[];
      nextTurnRole: 'host' | 'guest';
      retriesLeft: number;
      currentPairIndex: number;
      completedPairs: boolean[];
      hostScore: number;
      guestScore: number;
      hostMenimpangCount: number;
    }
  | { kind: 'menimbang_begin' }
  | { kind: 'menimbang_toss'; isGreen: boolean; caps: MenimbangTossCapVelocity[] }
  | { kind: 'menimbang_hand'; x: number; z: number }
  | {
      kind: 'menimbang_cap_state';
      capIndex: number;
      outcome: 'caught' | 'missed';
      caughtCount: number;
      caughtStackIdx?: number;
      offsetX?: number;
      offsetZ?: number;
      tiltX?: number;
      tiltZ?: number;
      hostScore: number;
      guestScore: number;
    }
  | {
      kind: 'menimbang_capture_ready';
      caughtIndices: number[];
      caughtCount: number;
      hostScore: number;
      guestScore: number;
    }
  | { kind: 'menimbang_tangkap'; caughtIndices?: number[] }
  | {
      kind: 'menimbang_result';
      caughtCount: number;
      caughtIndices?: number[];
      earned: number;
      hostScore: number;
      guestScore: number;
    }
  | { kind: 'rematch_request'; arenaId?: ArenaId }
  | { kind: 'rematch_accept'; arenaId?: ArenaId }
  | { kind: 'rematch_decline' }
  | { kind: 'chat_sticker'; stickerId: OnlineStickerId; senderName: string }
  | {
      kind: 'match_end';
      hostScore: number;
      guestScore: number;
      hostMenimpangCount: number;
    }
  | { kind: 'opponent_left' };

export type PracticeVariant = 'biasa' | 'jamban' | 'dekat' | 'jauh' | 'menimbang';

export type ArenaId = 'kampung' | 'sekolah' | 'tanah_lapang' | 'simen' | 'kelas';

export type AcousticSurface = 'sand' | 'concrete' | 'dirt' | 'cement';

export type CapRole = 'player' | 'target' | 'ai';

export interface CapSkinDefinition {
  id: string;
  name: string;
  subtitle: string;
  rarity: 'biasa' | 'jarang' | 'epik' | 'lagenda';
  unlockCost: number;
  baseColor: string;
  accentColor: string;
  secondaryColor: string;
  textLabel: string;
  pattern:
    | 'cola'
    | 'wave'
    | 'star'
    | 'stripes'
    | 'silver'
    | 'gold'
    | 'batik'
    | 'dragon'
    | 'neon'
    | 'spider'
    | 'avengers'
    | 'graffiti';
  metalness: number;
  roughness: number;
  wearLevel: number;
  linerColor: string;
}

export interface SurfacePhysicsConfig {
  friction: number;
  restitution: number;
  linearDamping: number;
  angularDamping: number;
  acoustic: AcousticSurface;
  rollingResistance: number;
}

export interface ArenaDefinition {
  id: ArenaId;
  name: string;
  subtitle: string;
  description: string;
  arenaRadius: number;
  surface: SurfacePhysicsConfig;
  skyTopColor: string;
  skyBottomColor: string;
  fogColor: string;
  sunColor: string;
  sunIntensity: number;
  sunPosition: [number, number, number];
  ambientColor: string;
  ambientIntensity: number;
  previewGradient: string;
}

export interface FlickParameters {
  directionX: number;
  directionZ: number;
  power: number; // 0..1
  elevation: number; // radians loft
  spin: number; // -1..1 sidespin
}

export interface ScoringRulesConfig {
  targetHitPoints: number;
  wrongCapPenalty: number;
  menimpangBasePoints: number;
  menimpangComboBonus: number;
  menimbangPointsPerCap: number;
  missRule: 'retry' | 'switch_turn';
  maxRetriesPerTurn: number;
}

export interface MenimpangEvaluation {
  isOverlapping: boolean;
  isAbove: boolean;
  hasPhysicalContact: boolean;
  tiltAngleDeg: number;
  horizontalDistance: number;
  verticalGap: number;
  stabilityProgress: number; // 0..1
  confirmed: boolean;
}

export interface ReplayFrame {
  time: number;
  caps: Array<{
    id: string;
    position: [number, number, number];
    quaternion: [number, number, number, number];
  }>;
}

export interface GameSettings {
  masterVolume: number;
  sfxVolume: number;
  graphicsQuality: 'high' | 'medium' | 'low';
  showTrajectory: boolean;
  cameraSensitivity: number;
  autoSlowMoReplay: boolean;
}

export interface PlayerProgress {
  coins: number;
  unlockedSkins: string[];
  selectedSkinId: string;
  wins: number;
  menimpangCount: number;
  bestScore: number;
  tournamentUnlockedStage: number;
  tournamentStars: Record<number, number>;
  dailyRewardStreak?: number;
  dailyRewardLastClaimDate?: string;
  redeemedCodes?: string[];
}

export type RewardType = 'coins' | 'secret' | 'skin';

export interface MatchEndSummary {
  won: boolean;
  title: string;
  subtitle: string;
  rewardType: RewardType;
  secretOutcome?: 'coins' | 'skin';
  coinsBefore: number;
  coinsEarned: number;
  unlockedSkin?: CapSkinDefinition;
  score: number;
  aiScore: number;
  menimpangCount: number;
  tournamentStage?: number;
  onlineSubMode?: OnlineSubMode;
  opponentName?: string;
  opponentLeft?: boolean;
  starsEarned?: number;
  nextStageUnlocked?: boolean;
}

export interface CeperHUDState {
  state: GameState;
  mode: PlayMode;
  arenaId: ArenaId;
  phaseTitleBM: string;
  turnLabelBM: string;
  opponentName: string;
  isPlayerTurn: boolean;
  round: number;
  totalRounds?: number;
  difficultyLevel: number;
  score: number;
  aiScore: number;
  targetsCompleted: number;
  targetsRemaining: number;
  totalTargets: number;
  currentTargetLabel: string;
  menimpangSuccessCount: number;
  menimpangCombo: number;
  retriesLeft: number;
  powerPercent: number;
  elevationDegrees: number;
  aimAngleDegrees: number;
  isDraggingAim: boolean;
  isAimCancelHovered: boolean;
  bannerBM: string | null;
  peakSpeed: number;
  peakSpinRpm: number;
  canReplay: boolean;
  menimpangEval: MenimpangEvaluation | null;
  isPlacingHand: boolean;
  isEditingHand: boolean;
  jambanArranged: boolean;
  twoOverlapJumping: boolean;
  overlapButtonPos: { xPct: number; yPct: number } | null;
  handPlaced: boolean;
  handValid: boolean;
  handTwoMode: boolean;
  handWarningBM: string | null;
  storedCapName: string | null;
  menimbangStage:
    | 'idle'
    | 'ready'
    | 'metering'
    | 'tossing'
    | 'catching'
    | 'capture_ready'
    | 'capturing'
    | 'finished';
  menimbangCaughtCount: number;
  menimbangTotalCaps: number;
  menimbangPointsPerCap: number;
  menimbangEarnedPoints: number;
  menimbangMeterValue: number;
  menimbangMeterInGreen: boolean;
  toxicActive?: boolean;
}
