export type GaripReason = 'none' | 'shooter_bounce' | 'target_hit_other' | 'jamban_obstacle';

export interface GaripEvaluation {
  isGarip: boolean;
  reason: GaripReason;
}

/**
 * Evaluates the traditional Malaysian Ceper "Garip" (Garib) rule during a shot:
 * 1) In Jamban, if the shooter or target cap touches any of the 3 middle Jamban caps -> Garip.
 * 2) If the flicked shooter cap bounces/ricochets and hits another cap besides its target -> Garip.
 * 3) If the target cap hits or bumps into any other cap besides the shooter cap -> Garip.
 */
export function evaluateGaripCollision(params: {
  capAId: string;
  capBId: string;
  shooterId: string;
  targetId: string;
  shooterHadPriorContact: boolean;
  inMenimpangPhase: boolean;
  jambanObstacleIds?: string[];
}): GaripEvaluation {
  const {
    capAId,
    capBId,
    shooterId,
    targetId,
    shooterHadPriorContact,
    inMenimpangPhase,
    jambanObstacleIds,
  } = params;

  const involvesShooter = capAId === shooterId || capBId === shooterId;
  const involvesTarget = capAId === targetId || capBId === targetId;

  // Intended pair collision (shooter <-> target) is valid and never Garip
  if (involvesShooter && involvesTarget) {
    return { isGarip: false, reason: 'none' };
  }

  // In Jamban, touching any of the 3 middle barrier caps with either shooter or target -> Garip!
  if (jambanObstacleIds && jambanObstacleIds.length > 0 && (involvesShooter || involvesTarget)) {
    const otherId =
      involvesShooter
        ? capAId === shooterId
          ? capBId
          : capAId
        : capAId === targetId
          ? capBId
          : capAId;
    if (jambanObstacleIds.includes(otherId)) {
      return { isGarip: true, reason: 'jamban_obstacle' };
    }
  }

  // Target cap struck/pushed into any other cap on the arena -> Garip
  if (involvesTarget && !involvesShooter) {
    return { isGarip: true, reason: 'target_hit_other' };
  }

  // Shooter cap bounced (after hitting target/hand, or during Menimpang) onto another cap -> Garip
  if (involvesShooter && !involvesTarget && (shooterHadPriorContact || inMenimpangPhase)) {
    return { isGarip: true, reason: 'shooter_bounce' };
  }

  return { isGarip: false, reason: 'none' };
}

