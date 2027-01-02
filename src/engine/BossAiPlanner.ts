import {
  FlickParameters,
  OnlineMatchSession,
  PlayMode,
  SurfacePhysicsConfig,
} from '../types/game';
import { CAP_RADIUS } from './BottleCapGeometry';

export interface SmartAiPlanConfig {
  missOrGaripChance: number;
  songketOnly?: boolean;
  avoidGarip?: boolean;
  useHandGuard?: boolean;
  useHandBankWhenPinpoint?: boolean;
}

/**
 * Returns the smart AI tactic configuration for Tournament Stages 2 & 5-8 and Online random
 * matchmaking bots, or null for standard bot / lower tournament stages.
 */
export function getSmartAiPlanConfig(ctx: {
  mode: PlayMode;
  activeTournamentStage: number;
  onlineSession: Pick<OnlineMatchSession, 'subMode' | 'isLiveRemote'> | null;
}): SmartAiPlanConfig | null {
  if (ctx.mode === 'vs_tournament') {
    if (ctx.activeTournamentStage === 7 || ctx.activeTournamentStage === 8) {
      return { missOrGaripChance: 0, avoidGarip: true, useHandGuard: true };
    }
    if (ctx.activeTournamentStage === 6) {
      return { missOrGaripChance: 0.6 };
    }
    if (ctx.activeTournamentStage === 5) {
      return { missOrGaripChance: 0.1, avoidGarip: true };
    }
    if (ctx.activeTournamentStage === 2) {
      return {
        missOrGaripChance: 0,
        avoidGarip: true,
        useHandGuard: true,
        useHandBankWhenPinpoint: true,
      };
    }
    return null;
  }
  if (
    ctx.mode === 'vs_online' &&
    !ctx.onlineSession?.isLiveRemote &&
    ctx.onlineSession?.subMode !== 'vs_friends'
  ) {
    return { missOrGaripChance: 0.1, avoidGarip: true, useHandGuard: true };
  }
  return null;
}

/**
 * Returns the miss/Garip probability for AI opponents that use smart Songket / Hand Barrier
 * tactics, or null for standard AI.
 */
export function getSmartAiMissChance(ctx: {
  mode: PlayMode;
  activeTournamentStage: number;
  onlineSession: Pick<OnlineMatchSession, 'subMode' | 'isLiveRemote'> | null;
}): number | null {
  return getSmartAiPlanConfig(ctx)?.missOrGaripChance ?? null;
}

export interface PointXZ {
  x: number;
  z: number;
}

export interface BossHandPlacement {
  x: number;
  z: number;
  rotY: number;
  twoHands: boolean;
}

export interface BossTurnPlan {
  kind: 'hand_bank' | 'hand_guard' | 'songket' | 'direct';
  willMissOrGarip: boolean;
  handPlacement?: BossHandPlacement;
  shotParams: FlickParameters;
}

export interface BossPlanInput {
  shooterPos: PointXZ;
  targetPos: PointXZ;
  otherCaps: PointXZ[];
  surface: SurfacePhysicsConfig;
  arenaRadius: number;
  handWallThick: number;
  inMenimpangPhase: boolean;
  isJambanShot: boolean;
  validateHandPlacement: (x: number, z: number, rotY: number) => boolean;
  rng?: () => number;
  missOrGaripChance?: number;
  songketOnly?: boolean;
  avoidGarip?: boolean;
  useHandGuard?: boolean;
  useHandBankWhenPinpoint?: boolean;
}

function pointToSegmentDist(p: PointXZ, a: PointXZ, b: PointXZ): { dist: number; t: number } {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(p.x - a.x, p.z - a.z), t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / lenSq));
  const px = a.x + vx * t;
  const pz = a.z + vz * t;
  return { dist: Math.hypot(p.x - px, p.z - pz), t };
}

function minSegmentClearance(a: PointXZ, b: PointXZ, obstacles: PointXZ[]): number {
  let minD = Infinity;
  for (const obs of obstacles) {
    const { dist, t } = pointToSegmentDist(obs, a, b);
    if (t > 0.04 && t < 0.96 && dist < minD) {
      minD = dist;
    }
  }
  return minD;
}

function computeShotPower(
  dist: number,
  surface: SurfacePhysicsConfig,
  inMenimpangPhase: boolean,
  overshootBias = 0.9
): number {
  const dragFactor =
    0.55 + surface.linearDamping * 0.72 + surface.rollingResistance * 0.45;
  return Math.min(
    0.96,
    Math.max(0.16, ((dist + (inMenimpangPhase ? 0.05 : overshootBias)) * dragFactor) / 14.5)
  );
}

/**
 * Plans Stage 8 Boss ("Raja Ceper Nusantara") tactical shots:
 * skillfully uses Hand Barrier bank shots & Songket lob shots to strike the target,
 * while retaining a ~50% realistic chance of Garip or missing/hitting the wrong cap.
 */
export function planBossStage8Turn(input: BossPlanInput): BossTurnPlan {
  const rng = input.rng ?? Math.random;
  const {
    shooterPos: s,
    targetPos: t,
    otherCaps,
    surface,
    arenaRadius,
    handWallThick,
    inMenimpangPhase,
    isJambanShot,
    validateHandPlacement,
  } = input;

  const dx = t.x - s.x;
  const dz = t.z - s.z;
  const directDist = Math.hypot(dx, dz) || 0.1;
  const ux = dx / directDist;
  const uz = dz / directDist;
  // Perpendicular unit vector to S -> T
  const nx = -uz;
  const nz = ux;

  const failChance = Math.min(1, Math.max(0, input.missOrGaripChance ?? 0.5));
  const isPinpoint = failChance <= 0;
  const willMissOrGarip = !isPinpoint && rng() < failChance;
  const directClearance = minSegmentClearance(s, t, otherCaps);
  const corridorBlocked = directClearance < CAP_RADIUS * 2.7;

  // Evaluate best single-hand specular bank placement beside the S -> T corridor
  let bestBank: {
    placement: BossHandPlacement;
    hitPt: PointXZ;
    clearance: number;
    bankDist: number;
  } | null = null;

  if ((!isPinpoint || input.useHandBankWhenPinpoint) && !input.songketOnly && !inMenimpangPhase && !isJambanShot && directDist >= 0.9) {
    const rotY = Math.atan2(ux, uz);
    // Slightly ahead of midpoint (~0.48) compensates for 0.88 hand restitution vs tangential speed
    const midPt: PointXZ = {
      x: s.x + dx * 0.48,
      z: s.z + dz * 0.48,
    };
    const backOffset = CAP_RADIUS + handWallThick * 0.5;

    for (const side of [-1, 1] as const) {
      for (const lateral of [0.92, 1.22, 1.52]) {
        const hitPt: PointXZ = {
          x: midPt.x + nx * side * lateral,
          z: midPt.z + nz * side * lateral,
        };
        if (Math.hypot(hitPt.x, hitPt.z) > arenaRadius * 0.9) continue;

        const wallX = hitPt.x + nx * side * backOffset;
        const wallZ = hitPt.z + nz * side * backOffset;
        if (!validateHandPlacement(wallX, wallZ, rotY)) continue;

        const c1 = minSegmentClearance(s, hitPt, otherCaps);
        const c2 = minSegmentClearance(hitPt, t, otherCaps);
        const minC = Math.min(c1, c2);
        const bankDist =
          Math.hypot(hitPt.x - s.x, hitPt.z - s.z) +
          Math.hypot(t.x - hitPt.x, t.z - hitPt.z);

        if (!bestBank || minC > bestBank.clearance) {
          bestBank = {
            placement: { x: wallX, z: wallZ, rotY, twoHands: false },
            hitPt,
            clearance: minC,
            bankDist,
          };
        }
      }
    }
  }

  // Evaluate optional perpendicular backstop/shield ("hadang") hand placement behind Target
  // so overshooting caps bounce safely back onto the target instead of hitting bystanders.
  let bestGuard: BossHandPlacement | null = null;
  if (
    input.useHandGuard &&
    !input.songketOnly &&
    !inMenimpangPhase &&
    !isJambanShot &&
    !corridorBlocked
  ) {
    const guardRotY = Math.atan2(nx, nz);
    const baseOffset = CAP_RADIUS + handWallThick * 0.5 + 0.16;
    for (const extraDist of [0, 0.14, 0.28]) {
      const gx = t.x + ux * (baseOffset + extraDist);
      const gz = t.z + uz * (baseOffset + extraDist);
      if (Math.hypot(gx, gz) > arenaRadius * 0.94) continue;
      if (validateHandPlacement(gx, gz, guardRotY)) {
        bestGuard = { x: gx, z: gz, rotY: guardRotY, twoHands: false };
        break;
      }
    }
  }

  // Decide tactic: Boss/Genius/Online Bot favors Hand Bank, Hand Guard & Songket skills
  let kind: BossTurnPlan['kind'] = 'direct';
  const minSafeClearance = input.avoidGarip ? CAP_RADIUS * 2.45 : CAP_RADIUS * 2.15;
  const bankHasClearLane = Boolean(bestBank && bestBank.clearance >= minSafeClearance);

  if (input.songketOnly || inMenimpangPhase || isJambanShot) {
    kind = 'songket';
  } else if (isPinpoint && input.avoidGarip) {
    if (corridorBlocked) {
      kind =
        bestBank && bankHasClearLane && input.useHandBankWhenPinpoint && rng() < 0.5
          ? 'hand_bank'
          : 'songket';
    } else if (bestBank && bankHasClearLane && input.useHandBankWhenPinpoint && rng() < 0.42) {
      kind = 'hand_bank';
    } else if (rng() < 0.52) {
      kind = 'songket';
    } else if (bestGuard && rng() < 0.55) {
      kind = 'hand_guard';
    } else {
      kind = 'direct';
    }
  } else if (input.avoidGarip) {
    if (corridorBlocked) {
      // Obstructed/hard shot: strictly use Hand Bank around obstacles or Songket lob over them
      kind = bestBank && bankHasClearLane && rng() < 0.52 ? 'hand_bank' : 'songket';
    } else if (bestGuard && rng() < 0.34) {
      kind = 'hand_guard';
    } else if (bestBank && bankHasClearLane && rng() < 0.5) {
      kind = 'hand_bank';
    } else {
      kind = 'songket';
    }
  } else if (bestBank && (bankHasClearLane ? rng() < 0.52 : rng() < 0.25)) {
    kind = 'hand_bank';
  } else if (corridorBlocked || rng() < 0.68) {
    kind = 'songket';
  }

  if (kind === 'hand_guard' && bestGuard) {
    const baseAngle = Math.atan2(dz, dx);
    const finalAngle = willMissOrGarip
      ? pickSafeMissAngle(s, baseAngle, directDist + 0.4, otherCaps, 0.14 + rng() * 0.1)
      : isPinpoint
        ? baseAngle
        : baseAngle + (rng() - 0.5) * 0.015;
    const power = computeShotPower(directDist, surface, false, 0.92);

    return {
      kind: 'hand_guard',
      willMissOrGarip,
      handPlacement: bestGuard,
      shotParams: {
        directionX: Math.cos(finalAngle),
        directionZ: Math.sin(finalAngle),
        power,
        elevation: 0.05,
        spin: 0,
      },
    };
  }

  if (kind === 'hand_bank' && bestBank) {
    const aimDx = bestBank.hitPt.x - s.x;
    const aimDz = bestBank.hitPt.z - s.z;
    const baseAngle = Math.atan2(aimDz, aimDx);
    let finalAngle = isPinpoint ? baseAngle : baseAngle + (rng() - 0.5) * 0.016;
    if (willMissOrGarip) {
      if (input.avoidGarip) {
        finalAngle = pickSafeMissAngle(
          s,
          baseAngle,
          Math.hypot(aimDx, aimDz) + 0.35,
          otherCaps,
          0.14 + rng() * 0.1
        );
      } else {
        finalAngle = baseAngle + (rng() < 0.5 ? -1 : 1) * (0.12 + rng() * 0.14);
      }
    }
    const power = computeShotPower(
      bestBank.bankDist * 1.12,
      surface,
      false,
      willMissOrGarip ? (input.avoidGarip ? 0.92 : 1.25) : 0.95
    );

    return {
      kind: 'hand_bank',
      willMissOrGarip,
      handPlacement: bestBank.placement,
      shotParams: {
        directionX: Math.cos(finalAngle),
        directionZ: Math.sin(finalAngle),
        power,
        elevation: 0.045,
        spin: 0,
      },
    };
  }

  if (kind === 'songket') {
    const baseAngle = Math.atan2(dz, dx);
    let finalAngle = isPinpoint ? baseAngle : baseAngle + (rng() - 0.5) * 0.018;
    let elevation = inMenimpangPhase
      ? (22 * Math.PI) / 180
      : isJambanShot
        ? (23 * Math.PI) / 180
        : 0.39; // ~22.3° Songket lob matching player Songket (~0.40 rad)
    let power = computeShotPower(directDist, surface, inMenimpangPhase, 0.85);

    if (willMissOrGarip) {
      if (input.avoidGarip) {
        finalAngle = pickSafeMissAngle(
          s,
          baseAngle,
          directDist + 0.5,
          otherCaps,
          0.15 + rng() * 0.1
        );
        power = Math.min(0.96, power * (rng() < 0.5 ? 0.84 : 1.12));
      } else {
        const nearestBystander = findClosestBystanderNearLine(s, t, otherCaps);
        if (nearestBystander && rng() < 0.55) {
          // Shoot toward/across a bystander cap (or lob too low over blocker) to risk Garip/wrong hit
          finalAngle = Math.atan2(nearestBystander.z - s.z, nearestBystander.x - s.x) + (rng() - 0.5) * 0.04;
          if (corridorBlocked && !inMenimpangPhase && !input.songketOnly) {
            elevation = 0.08;
          }
        } else {
          finalAngle = baseAngle + (rng() < 0.5 ? -1 : 1) * (0.12 + rng() * 0.13);
          power = Math.min(0.96, power * (rng() < 0.5 ? 0.82 : 1.18));
        }
      }
    }

    return {
      kind: 'songket',
      willMissOrGarip,
      shotParams: {
        directionX: Math.cos(finalAngle),
        directionZ: Math.sin(finalAngle),
        power,
        elevation,
        spin: 0,
      },
    };
  }

  // Direct shot
  const baseAngle = Math.atan2(dz, dx);
  let finalAngle = isPinpoint ? baseAngle : baseAngle + (rng() - 0.5) * 0.02;
  let power = computeShotPower(directDist, surface, false, 0.9);

  if (willMissOrGarip) {
    const nearestBystander = findClosestBystanderNearLine(s, t, otherCaps);
    if (nearestBystander && rng() < 0.55) {
      finalAngle = Math.atan2(nearestBystander.z - s.z, nearestBystander.x - s.x) + (rng() - 0.5) * 0.035;
    } else {
      finalAngle = baseAngle + (rng() < 0.5 ? -1 : 1) * (0.11 + rng() * 0.12);
      power = Math.min(0.96, power * (rng() < 0.5 ? 0.8 : 1.18));
    }
  }

  return {
    kind: 'direct',
    willMissOrGarip,
    shotParams: {
      directionX: Math.cos(finalAngle),
      directionZ: Math.sin(finalAngle),
      power,
      elevation: 0.05,
      spin: 0,
    },
  };
}

function pickSafeMissAngle(
  origin: PointXZ,
  baseAngle: number,
  rayDist: number,
  otherCaps: PointXZ[],
  mag: number
): number {
  const candidates = [baseAngle + mag, baseAngle - mag];
  let bestAngle = candidates[0];
  let bestClearance = -1;
  for (const ang of candidates) {
    const endPt: PointXZ = {
      x: origin.x + Math.cos(ang) * rayDist,
      z: origin.z + Math.sin(ang) * rayDist,
    };
    const clearance = minSegmentClearance(origin, endPt, otherCaps);
    if (clearance > bestClearance) {
      bestClearance = clearance;
      bestAngle = ang;
    }
  }
  return bestAngle;
}

function findClosestBystanderNearLine(
  s: PointXZ,
  t: PointXZ,
  otherCaps: PointXZ[]
): PointXZ | null {
  let best: PointXZ | null = null;
  let bestDist = Infinity;
  for (const cap of otherCaps) {
    const { dist, t: segT } = pointToSegmentDist(cap, s, t);
    if (segT > 0.08 && segT < 1.05 && dist < bestDist) {
      bestDist = dist;
      best = cap;
    }
  }
  return bestDist < 2.2 ? best : null;
}

