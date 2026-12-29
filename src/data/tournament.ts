import { ArenaId, CapSkinDefinition, PlayerProgress, RewardType } from '../types/game';
import { CAP_SKINS } from './caps';

export interface TournamentStage {
  stage: number;
  name: string;
  opponentName: string;
  arenaId: ArenaId;
  rounds: number;
  difficultyLevel: number;
  aiJitter: number;
  rewardCoins: number;
  rewardType: RewardType;
  rewardSkinId?: string;
  rewardSkinRarities?: Array<CapSkinDefinition['rarity']>;
  secretSkinChance?: number;
  /** Position percentages along the winding bottom-to-top story map */
  xPct: number;
  yPct: number;
}

export const TOURNAMENT_STAGES: TournamentStage[] = [
  {
    stage: 1,
    name: 'Kampung Sungai Jernih',
    opponentName: 'Adik Iman',
    arenaId: 'kampung',
    rounds: 2,
    difficultyLevel: 1,
    aiJitter: 0.16,
    rewardCoins: 20,
    rewardType: 'coins',
    xPct: 68,
    yPct: 90,
  },
  {
    stage: 2,
    name: 'Kampung Parit Dalam',
    opponentName: 'Along Dani',
    arenaId: 'kampung',
    rounds: 2,
    difficultyLevel: 2,
    aiJitter: 0.135,
    rewardCoins: 30,
    rewardType: 'secret',
    xPct: 31,
    yPct: 75,
  },
  {
    stage: 3,
    name: 'Kampung Padang Lalang',
    opponentName: 'Pak Long Ali',
    arenaId: 'tanah_lapang',
    rounds: 3,
    difficultyLevel: 2,
    aiJitter: 0.115,
    rewardCoins: 40,
    rewardType: 'skin',
    rewardSkinRarities: ['biasa'],
    xPct: 48,
    yPct: 61,
  },
  {
    stage: 4,
    name: 'Kampung Seberang Takir',
    opponentName: 'Kak Mira',
    arenaId: 'tanah_lapang',
    rounds: 2,
    difficultyLevel: 3,
    aiJitter: 0.095,
    rewardCoins: 50,
    rewardType: 'coins',
    xPct: 53,
    yPct: 50,
  },
  {
    stage: 5,
    name: 'Kampung Bukit Chempaka',
    opponentName: 'Ketua Aiman',
    arenaId: 'sekolah',
    rounds: 3,
    difficultyLevel: 3,
    aiJitter: 0.075,
    rewardCoins: 65,
    rewardType: 'secret',
    rewardSkinRarities: ['jarang'],
    secretSkinChance: 0.3,
    xPct: 65,
    yPct: 41,
  },
  {
    stage: 6,
    name: 'Kampung Batu Berendam',
    opponentName: 'Abang Zam',
    arenaId: 'simen',
    rounds: 3,
    difficultyLevel: 4,
    aiJitter: 0.058,
    rewardCoins: 80,
    rewardType: 'skin',
    rewardSkinId: 'merdeka_batik',
    xPct: 59,
    yPct: 30,
  },
  {
    stage: 7,
    name: 'Kampung Tanjung Keramat',
    opponentName: 'Sifu Haris',
    arenaId: 'simen',
    rounds: 3,
    difficultyLevel: 4,
    aiJitter: 0.04,
    rewardCoins: 100,
    rewardType: 'secret',
    rewardSkinRarities: ['jarang'],
    secretSkinChance: 0.3,
    xPct: 48,
    yPct: 21,
  },
  {
    stage: 8,
    name: 'Kampung Indera Sakti',
    opponentName: 'Raja Ceper Nusantara',
    arenaId: 'sekolah',
    rounds: 3,
    difficultyLevel: 5,
    aiJitter: 0.025,
    rewardCoins: 150,
    rewardType: 'skin',
    rewardSkinId: 'championship_gold',
    xPct: 40,
    yPct: 14.5,
  },
];

export function getTournamentStage(stageNum: number): TournamentStage {
  const clamped = Math.max(1, Math.min(TOURNAMENT_STAGES.length, Math.round(stageNum)));
  return TOURNAMENT_STAGES[clamped - 1];
}

export function calculateTournamentStars(
  won: boolean,
  playerScore: number,
  aiScore: number,
  menimpangCount: number
): number {
  if (!won) return 0;
  const lead = playerScore - aiScore;
  if (lead >= 50 || menimpangCount >= 2) return 3;
  if (lead >= 20 || menimpangCount >= 1) return 2;
  return 1;
}

/**
 * Records stage completion stars and unlocks the next sequential tournament stage.
 * Returns true if a brand-new stage was unlocked.
 */
export function applyTournamentResult(
  progress: PlayerProgress,
  stageNum: number,
  stars: number
): boolean {
  if (stars <= 0) return false;
  const prevStars = progress.tournamentStars[stageNum] ?? 0;
  progress.tournamentStars[stageNum] = Math.max(prevStars, stars);

  const nextStage = Math.min(TOURNAMENT_STAGES.length, stageNum + 1);
  if (nextStage > progress.tournamentUnlockedStage) {
    progress.tournamentUnlockedStage = nextStage;
    return true;
  }
  return false;
}

export interface WinRewardResult {
  rewardType: RewardType;
  secretOutcome?: 'coins' | 'skin';
  coinsEarned: number;
  unlockedSkin?: CapSkinDefinition;
}

/**
 * Secret gift box and cap skin rewards on tournament stages can only be earned on the first win.
 * Replaying a previously cleared 'secret' or 'skin' stage awards coins only.
 */
export function getEffectiveTournamentRewardType(
  stageCfg: TournamentStage,
  progress: PlayerProgress
): RewardType {
  const alreadyCleared = (progress.tournamentStars[stageCfg.stage] ?? 0) > 0;
  if (alreadyCleared && (stageCfg.rewardType === 'secret' || stageCfg.rewardType === 'skin')) {
    return 'coins';
  }
  return stageCfg.rewardType;
}

export interface WinRewardOptions {
  specificSkinId?: string;
  allowedRarities?: Array<CapSkinDefinition['rarity']>;
  secretSkinChance?: number;
}

export function getTournamentStageRewardOptions(stageCfg: TournamentStage): WinRewardOptions {
  return {
    specificSkinId: stageCfg.rewardSkinId,
    allowedRarities: stageCfg.rewardSkinRarities,
    secretSkinChance: stageCfg.secretSkinChance,
  };
}

/**
 * Resolves a win reward across the 3 reward types ('coins', 'secret' mystery gift box, or 'skin').
 * Mutates progress.unlockedSkins immediately if a new skin is granted (coins should be added by caller).
 */
export function resolveWinReward(
  progress: PlayerProgress,
  preferredType: RewardType,
  baseCoins: number,
  rng: () => number = Math.random,
  options?: WinRewardOptions
): WinRewardResult {
  let candidateSkins = CAP_SKINS.filter((s) => !progress.unlockedSkins.includes(s.id));

  if (options?.specificSkinId) {
    candidateSkins = candidateSkins.filter((s) => s.id === options.specificSkinId);
  } else if (options?.allowedRarities && options.allowedRarities.length > 0) {
    candidateSkins = candidateSkins.filter((s) => options.allowedRarities!.includes(s.rarity));
  }

  const pickCandidateSkin = (): CapSkinDefinition | null => {
    if (candidateSkins.length === 0) return null;
    const idx = Math.min(candidateSkins.length - 1, Math.floor(rng() * candidateSkins.length));
    const chosen = candidateSkins[idx];
    progress.unlockedSkins.push(chosen.id);
    return chosen;
  };

  if (preferredType === 'secret') {
    const skinProb = options?.secretSkinChance ?? 0.5;
    const rollSkin = candidateSkins.length > 0 && rng() < skinProb;
    if (rollSkin) {
      const skin = pickCandidateSkin()!;
      return {
        rewardType: 'secret',
        secretOutcome: 'skin',
        coinsEarned: 0,
        unlockedSkin: skin,
      };
    }
    const bonusCoins = Math.round(baseCoins + 25 + rng() * 30);
    return {
      rewardType: 'secret',
      secretOutcome: 'coins',
      coinsEarned: bonusCoins,
    };
  }

  if (preferredType === 'skin') {
    const skin = pickCandidateSkin();
    if (skin) {
      return {
        rewardType: 'skin',
        coinsEarned: 0,
        unlockedSkin: skin,
      };
    }
    // Eligible skin(s) already owned -> convert cleanly into moderate coin stash
    return {
      rewardType: 'coins',
      coinsEarned: baseCoins + 50,
    };
  }

  return {
    rewardType: 'coins',
    coinsEarned: baseCoins,
  };
}

