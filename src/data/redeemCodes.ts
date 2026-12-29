import { PlayerProgress } from '../types/game';

/** One-time redeemable promo codes and their coin rewards. */
export const REDEEM_CODES: Record<string, number> = {
  CEPERHEBAT26: 1000,
  HANDAL26: 500,
  CEPERSTB27: 1000,
};

export interface RedeemCodeResult {
  status: 'empty' | 'invalid' | 'already_used' | 'success';
  code: string;
  coinsEarned: number;
  coinsBefore: number;
  coinsAfter: number;
}

/**
 * Validates and redeems a one-time promo code against `progress.redeemedCodes`.
 * Mutates `progress` on success; caller is responsible for persisting via `saveProgress()`.
 */
export function redeemPromoCode(progress: PlayerProgress, rawCode: string): RedeemCodeResult {
  const code = rawCode.trim().toUpperCase();
  const coinsBefore = progress.coins;

  if (!code) {
    return {
      status: 'empty',
      code: '',
      coinsEarned: 0,
      coinsBefore,
      coinsAfter: coinsBefore,
    };
  }

  const reward = Object.prototype.hasOwnProperty.call(REDEEM_CODES, code)
    ? REDEEM_CODES[code]
    : undefined;

  if (typeof reward !== 'number') {
    return {
      status: 'invalid',
      code,
      coinsEarned: 0,
      coinsBefore,
      coinsAfter: coinsBefore,
    };
  }

  const used = progress.redeemedCodes ?? [];
  if (used.includes(code)) {
    return {
      status: 'already_used',
      code,
      coinsEarned: 0,
      coinsBefore,
      coinsAfter: coinsBefore,
    };
  }

  progress.redeemedCodes = [...used, code];
  progress.coins += reward;

  return {
    status: 'success',
    code,
    coinsEarned: reward,
    coinsBefore,
    coinsAfter: progress.coins,
  };
}

