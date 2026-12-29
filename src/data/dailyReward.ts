import { PlayerProgress } from '../types/game';

export interface DailyRewardConfig {
  day: number;
  coins: number;
  tier: 'single' | 'pair' | 'stack' | 'rich' | 'pile' | 'pouch' | 'jackpot';
}

export type DailyRewardStatus = 'claimed' | 'claimable' | 'locked';

export interface DailyRewardDayEntry extends DailyRewardConfig {
  status: DailyRewardStatus;
}

export interface DailyRewardState {
  todayKey: string;
  canClaimToday: boolean;
  claimedToday: boolean;
  claimableDay: number | null;
  claimedCount: number;
  days: DailyRewardDayEntry[];
}

export interface DailyRewardClaimResult {
  claimed: boolean;
  day: number | null;
  coinsEarned: number;
  coinsBefore: number;
  coinsAfter: number;
}

/** Coin-only 7-day daily reward schedule tailored to controlled Ceper Legends economy. */
export const DAILY_REWARDS: DailyRewardConfig[] = [
  { day: 1, coins: 30, tier: 'single' },
  { day: 2, coins: 50, tier: 'pair' },
  { day: 3, coins: 75, tier: 'stack' },
  { day: 4, coins: 100, tier: 'rich' },
  { day: 5, coins: 130, tier: 'pile' },
  { day: 6, coins: 175, tier: 'pouch' },
  { day: 7, coins: 350, tier: 'jackpot' },
];

/** Formats a local calendar date key as YYYY-MM-DD. */
export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateKeyUtcMs(key: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!Number.isFinite(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return Date.UTC(y, m - 1, d);
}

/** Evaluates each of the 7 daily reward cards for the given player progress and calendar date. */
export function getDailyRewardState(
  progress: PlayerProgress,
  todayKey: string = getLocalDateKey()
): DailyRewardState {
  const rawStreak = Math.max(0, Math.min(7, Math.floor(progress.dailyRewardStreak ?? 0)));
  const lastClaim = progress.dailyRewardLastClaimDate ?? '';
  const claimedToday = lastClaim === todayKey && rawStreak > 0;

  let claimedCount = 0;
  let claimableDay: number | null = null;
  let canClaimToday = false;

  if (claimedToday) {
    claimedCount = rawStreak;
    claimableDay = null;
    canClaimToday = false;
  } else {
    const todayMs = parseDateKeyUtcMs(todayKey);
    const lastMs = parseDateKeyUtcMs(lastClaim);
    const dayDiff =
      todayMs !== null && lastMs !== null ? Math.round((todayMs - lastMs) / 86_400_000) : null;

    if (dayDiff === 1 && rawStreak >= 1 && rawStreak < 7) {
      claimedCount = rawStreak;
      claimableDay = rawStreak + 1;
    } else {
      // Missed a day, fresh player, or finished Day 7 yesterday -> start new 7-day cycle
      claimedCount = 0;
      claimableDay = 1;
    }
    canClaimToday = true;
  }

  const days: DailyRewardDayEntry[] = DAILY_REWARDS.map((cfg) => {
    let status: DailyRewardStatus = 'locked';
    if (cfg.day <= claimedCount) {
      status = 'claimed';
    } else if (claimableDay === cfg.day) {
      status = 'claimable';
    }
    return { ...cfg, status };
  });

  return {
    todayKey,
    canClaimToday,
    claimedToday,
    claimableDay,
    claimedCount,
    days,
  };
}

/** Claims today's active daily coin reward and mutates player progress in-place. */
export function claimDailyReward(
  progress: PlayerProgress,
  todayKey: string = getLocalDateKey()
): DailyRewardClaimResult {
  const state = getDailyRewardState(progress, todayKey);
  if (!state.canClaimToday || state.claimableDay === null) {
    return {
      claimed: false,
      day: null,
      coinsEarned: 0,
      coinsBefore: progress.coins,
      coinsAfter: progress.coins,
    };
  }

  const reward = DAILY_REWARDS[state.claimableDay - 1];
  const coinsBefore = progress.coins;
  progress.coins += reward.coins;
  progress.dailyRewardStreak = state.claimableDay;
  progress.dailyRewardLastClaimDate = todayKey;

  return {
    claimed: true,
    day: state.claimableDay,
    coinsEarned: reward.coins,
    coinsBefore,
    coinsAfter: progress.coins,
  };
}

