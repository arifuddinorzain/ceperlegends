import { ArenaDefinition, CapSkinDefinition, ScatterLaunchCapParams } from '../types/game';
import { getCollectionSetSkins } from '../data/caps';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap, CeperController } from './CeperController';

export interface CapPair {
  pairNumber: 1 | 2;
  shooter: CeperCap;
  target: CeperCap;
  completed: boolean;
}

export class TargetSelectionManager {
  public allFiveCaps: CeperCap[] = [];
  public targetCaps: CeperCap[] = [];
  public pairs: CapPair[] = [];
  public currentPairIndex = 0;
  public lastScatterLaunch: ScatterLaunchCapParams[] = [];

  public discardedCap: CeperCap | null = null;
  public currentTarget: CeperCap | null = null;
  public menimpangTarget: CeperCap | null = null;

  /**
   * Traditional 5-cap Ceper: 5 caps are placed in the arena.
   * Active player discards 1 outside; the 4 remaining caps form 2 shooting pairs.
   */
  public arrangeFiveCapsForRound(
    ceperCtrl: CeperController,
    arena: ArenaDefinition,
    playerSkinId: string,
    difficultyLevel: number
  ): CeperCap[] {
    this.allFiveCaps = [];
    this.targetCaps = [];
    this.pairs = [];
    this.currentPairIndex = 0;
    this.discardedCap = null;
    this.currentTarget = null;
    this.menimpangTarget = null;

    const totalCaps = 5;
    const roundSkins: CapSkinDefinition[] = getCollectionSetSkins(playerSkinId);

    const minSpacing =
      difficultyLevel >= 4 ? CAP_RADIUS * 2.6 : CAP_RADIUS * 3.15;
    const maxSpreadR = Math.min(arena.arenaRadius * 0.62, 2.3 + difficultyLevel * 0.32);

    const placed: Array<{ x: number; z: number }> = [];

    for (let i = 0; i < totalCaps; i++) {
      let px = 0;
      let pz = -0.8;
      let valid = false;

      for (let attempt = 0; attempt < 70; attempt++) {
        const angle = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * maxSpreadR;
        const candX = Math.cos(angle) * r;
        const candZ = Math.sin(angle) * r - 0.55;

        if (Math.hypot(candX, candZ) > arena.arenaRadius * 0.72) continue;

        const overlaps = placed.some(
          (p) => Math.hypot(p.x - candX, p.z - candZ) < minSpacing
        );
        if (!overlaps) {
          px = candX;
          pz = candZ;
          valid = true;
          break;
        }
      }

      if (!valid) {
        const fallbackAngle = (i / totalCaps) * Math.PI * 2;
        px = Math.cos(fallbackAngle) * 1.7;
        pz = Math.sin(fallbackAngle) * 1.7 - 0.6;
      }

      placed.push({ x: px, z: pz });
      const cap = ceperCtrl.spawnCap({
        role: 'target',
        label: `Ceper #${i + 1}`,
        skin: roundSkins[i % roundSkins.length],
        position: [px, CAP_HEIGHT * 0.5 + 0.005, pz],
        surface: arena.surface,
      });
      this.allFiveCaps.push(cap);
    }

    return this.allFiveCaps;
  }

  /**
   * Traditional start: spawns 5 caps above the arena center and tosses/scatters them
   * with varied close, far, and overlapping trajectories so rounds naturally produce
   * tight clusters, distant caps, 2-cap overlaps, and 3-cap overlaps (Jamban).
   */
  public scatterFiveCapsForRound(
    ceperCtrl: CeperController,
    arena: ArenaDefinition,
    playerSkinId: string,
    difficultyLevel: number,
    scatterMode: 'auto' | 'dekat' | 'jauh' = 'auto'
  ): CeperCap[] {
    this.allFiveCaps = [];
    this.targetCaps = [];
    this.pairs = [];
    this.currentPairIndex = 0;
    this.discardedCap = null;
    this.currentTarget = null;
    this.menimpangTarget = null;

    const totalCaps = 5;
    const roundSkins: CapSkinDefinition[] = getCollectionSetSkins(playerSkinId);

    // Choose a natural scatter profile (or follow explicit practice drill mode):
    // - 'dekat': all 5 caps land close to one another near center
    // - 'jauh': all 5 caps scatter far across the arena
    // - 'tight_cluster' / 'mixed' / 'wide': randomized natural scatter
    const roll = Math.random();
    const profile: 'tight_cluster' | 'mixed' | 'wide' | 'dekat' | 'jauh' =
      scatterMode === 'dekat'
        ? 'dekat'
        : scatterMode === 'jauh'
          ? 'jauh'
          : roll < 0.28
            ? 'tight_cluster'
            : roll < 0.7
              ? 'mixed'
              : 'wide';

    const baseAngle = Math.random() * Math.PI * 2;
    const spreadBoost = Math.min(1.38, 0.86 + difficultyLevel * 0.1);
    const clusterCenterAngle = Math.random() * Math.PI * 2;
    const launchParams: ScatterLaunchCapParams[] = [];

    for (let i = 0; i < totalCaps; i++) {
      let angle = Math.random() * Math.PI * 2;
      let startR = 0.08 + Math.random() * 0.28;
      let startY = 1.35 + i * 0.22 + Math.random() * 0.18;
      let horizSpeed = (0.35 + Math.random() * 3.6) * spreadBoost;
      let upSpeed = 3.8 + Math.random() * 3.4;

      if (profile === 'dekat') {
        angle = baseAngle + (i / totalCaps) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
        startR = 0.24 + Math.random() * 0.14;
        startY = 0.46 + i * 0.14;
        horizSpeed = 0.18 + Math.random() * 0.36;
        upSpeed = 1.0 + Math.random() * 0.75;
      } else if (profile === 'jauh') {
        angle = baseAngle + (i / totalCaps) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
        startR = 0.28 + Math.random() * 0.22;
        startY = 1.4 + i * 0.2;
        horizSpeed = (2.7 + Math.random() * 1.4) * spreadBoost;
        upSpeed = 4.2 + Math.random() * 2.0;
      } else if (profile === 'tight_cluster') {
        if (i < 3) {
          // Drop 3 caps closely near a shared spot so they can bounce close or overlap
          angle = clusterCenterAngle + (Math.random() - 0.5) * 1.1;
          startR = 0.04 + Math.random() * 0.18;
          startY = 1.15 + i * 0.24;
          horizSpeed = 0.08 + Math.random() * 0.52;
          upSpeed = 2.6 + Math.random() * 1.8;
        } else {
          // Remaining 2 caps bounce farther out
          angle = clusterCenterAngle + Math.PI * (0.65 + (i - 3) * 0.7) + (Math.random() - 0.5) * 0.6;
          horizSpeed = (1.6 + Math.random() * 2.5) * spreadBoost;
        }
      } else if (profile === 'mixed') {
        if (i < 2) {
          // Close pair near center
          angle = baseAngle + (Math.random() - 0.5) * 0.9;
          startR = 0.08 + Math.random() * 0.2;
          horizSpeed = (0.2 + Math.random() * 0.9) * spreadBoost;
        } else {
          // Other 3 caps spread to varied medium & far distances
          angle = Math.random() * Math.PI * 2;
          horizSpeed = (1.4 + Math.random() * 2.9) * spreadBoost;
        }
      } else {
        angle = baseAngle + Math.random() * Math.PI * 2;
        horizSpeed = (0.35 + Math.random() * 3.8) * spreadBoost;
      }

      const startX = Math.cos(angle) * startR;
      const startZ = Math.sin(angle) * startR - 0.35;
      const rx = (Math.random() - 0.5) * 0.5;
      const ry = Math.random() * Math.PI;
      const rz = (Math.random() - 0.5) * 0.5;
      const qLen = Math.hypot(rx, ry, rz, 1) || 1;

      launchParams.push({
        pos: [startX, startY, startZ],
        quat: [rx / qLen, ry / qLen, rz / qLen, 1 / qLen],
        vel: [Math.cos(angle) * horizSpeed, upSpeed, Math.sin(angle) * horizSpeed],
        torque: [
          (Math.random() - 0.5) * 0.24,
          (Math.random() - 0.5) * 0.48,
          (Math.random() - 0.5) * 0.24,
        ],
      });
    }

    return this.scatterFiveCapsFromParams(ceperCtrl, arena, playerSkinId, launchParams, roundSkins);
  }

  /**
   * Spawns and launches the 5 round caps using explicit deterministic initial transforms & impulses,
   * so Host and remote Guest simulate the exact same opening scatter trajectory frame-for-frame.
   */
  public scatterFiveCapsFromParams(
    ceperCtrl: CeperController,
    arena: ArenaDefinition,
    playerSkinId: string,
    launchParams: ScatterLaunchCapParams[],
    preloadedSkins?: CapSkinDefinition[]
  ): CeperCap[] {
    this.allFiveCaps = [];
    this.targetCaps = [];
    this.pairs = [];
    this.currentPairIndex = 0;
    this.discardedCap = null;
    this.currentTarget = null;
    this.menimpangTarget = null;
    this.lastScatterLaunch = launchParams.map((p) => ({
      pos: [...p.pos],
      quat: [...p.quat],
      vel: [...p.vel],
      torque: [...p.torque],
    }));

    const roundSkins: CapSkinDefinition[] = preloadedSkins ?? getCollectionSetSkins(playerSkinId);

    for (let i = 0; i < launchParams.length; i++) {
      const param = launchParams[i];
      const cap = ceperCtrl.spawnCap({
        role: 'target',
        label: `Ceper #${i + 1}`,
        skin: roundSkins[i % roundSkins.length],
        position: param.pos,
        surface: arena.surface,
      });

      cap.body.setRotation(
        {
          x: param.quat[0],
          y: param.quat[1],
          z: param.quat[2],
          w: param.quat[3],
        },
        true
      );
      cap.body.wakeUp();

      const mass = cap.body.mass();
      cap.body.applyImpulse(
        {
          x: param.vel[0] * mass,
          y: param.vel[1] * mass,
          z: param.vel[2] * mass,
        },
        true
      );
      cap.body.applyTorqueImpulse(
        {
          x: param.torque[0] * mass,
          y: param.torque[1] * mass,
          z: param.torque[2] * mass,
        },
        true
      );

      this.allFiveCaps.push(cap);
    }

    return this.allFiveCaps;
  }

  /**
   * Detects whether at least 3 caps form an overlapping/stacked cluster ("bertindih tiga")
   * after the initial toss, requiring the traditional Jamban formation.
   */
  public detectThreeCapOverlap(caps: CeperCap[] = this.allFiveCaps): CeperCap[] | null {
    const active = caps.filter((c) => !c.discarded && !c.stored);
    if (active.length < 3) return null;

    const visited = new Set<number>();
    const overlapDist = CAP_RADIUS * 1.96;

    for (let i = 0; i < active.length; i++) {
      if (visited.has(i)) continue;
      const queue = [i];
      const component: CeperCap[] = [];
      visited.add(i);

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const cA = active[idx];
        component.push(cA);
        const pA = cA.body.translation();

        for (let j = 0; j < active.length; j++) {
          if (visited.has(j)) continue;
          const pB = active[j].body.translation();
          const horiz = Math.hypot(pA.x - pB.x, pA.z - pB.z);
          const vert = Math.abs(pA.y - pB.y);
          if (horiz <= overlapDist && vert <= CAP_HEIGHT * 2.6) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (component.length >= 3) {
        const ys = component.map((c) => c.body.translation().y);
        const verticalSpan = Math.max(...ys) - Math.min(...ys);
        if (verticalSpan >= CAP_HEIGHT * 0.18) {
          return component;
        }
      }
    }

    return null;
  }

  /**
   * Detects 2-cap overlapping pairs ("bertindih dua") after the initial scatter.
   */
  public detectTwoCapOverlap(caps: CeperCap[] = this.allFiveCaps): CeperCap[] | null {
    const active = caps.filter((c) => !c.discarded && !c.stored);
    if (active.length < 2) return null;

    const visited = new Set<number>();
    const overlapDist = CAP_RADIUS * 1.96;
    const found: CeperCap[] = [];

    for (let i = 0; i < active.length; i++) {
      if (visited.has(i)) continue;
      const queue = [i];
      const component: CeperCap[] = [];
      visited.add(i);

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const cA = active[idx];
        component.push(cA);
        const pA = cA.body.translation();

        for (let j = 0; j < active.length; j++) {
          if (visited.has(j)) continue;
          const pB = active[j].body.translation();
          const horiz = Math.hypot(pA.x - pB.x, pA.z - pB.z);
          const vert = Math.abs(pA.y - pB.y);
          if (horiz <= overlapDist && vert <= CAP_HEIGHT * 2.6) {
            visited.add(j);
            queue.push(j);
          }
        }
      }

      if (component.length === 2) {
        const ys = component.map((c) => c.body.translation().y);
        const verticalSpan = Math.max(...ys) - Math.min(...ys);
        if (verticalSpan >= CAP_HEIGHT * 0.16) {
          found.push(...component);
        }
      }
    }

    return found.length >= 2 ? found : null;
  }

  /**
   * Launches overlapping 2-cap pair(s) into a lively separating jump so they land apart.
   */
  public jumpOverlappingCaps(pairCaps: CeperCap[]): void {
    for (let i = 0; i + 1 < pairCaps.length; i += 2) {
      const a = pairCaps[i];
      const b = pairCaps[i + 1];
      const pa = a.body.translation();
      const pb = b.body.translation();

      const [lower, upper] = pa.y <= pb.y ? [a, b] : [b, a];
      const pl = lower.body.translation();
      const pu = upper.body.translation();

      const dx = pu.x - pl.x;
      const dz = pu.z - pl.z;
      const d = Math.hypot(dx, dz);
      const angle = d > 0.04 ? Math.atan2(dz, dx) : Math.random() * Math.PI * 2;
      const nx = Math.cos(angle);
      const nz = Math.sin(angle);

      upper.body.wakeUp();
      lower.body.wakeUp();

      const um = upper.body.mass();
      upper.body.applyImpulse({ x: nx * 2.3 * um, y: 5.6 * um, z: nz * 2.3 * um }, true);
      upper.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * 0.25 * um,
          y: (Math.random() - 0.5) * 0.5 * um,
          z: (Math.random() - 0.5) * 0.25 * um,
        },
        true
      );

      const lm = lower.body.mass();
      lower.body.applyImpulse({ x: -nx * 1.4 * lm, y: 3.1 * lm, z: -nz * 1.4 * lm }, true);
      lower.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * 0.18 * lm,
          y: (Math.random() - 0.5) * 0.35 * lm,
          z: (Math.random() - 0.5) * 0.18 * lm,
        },
        true
      );
    }
  }

  /**
   * Arranges all 5 caps into the traditional Malaysian Ceper "JAMBAN" formation:
   * 1 front cap, 2 side-by-side base caps in the middle with 1 bridge cap stacked on top,
   * and 1 back cap behind.
   */
  public arrangeJambanFormation(
    ceperCtrl: CeperController,
    caps: CeperCap[] = this.allFiveCaps
  ): void {
    const active = caps.filter((c) => !c.discarded && !c.stored);
    if (active.length < 5) return;

    const baseY = CAP_HEIGHT * 0.5 + 0.005;
    const bridgeY = baseY + CAP_HEIGHT + 0.01;
    const baseOffset = CAP_RADIUS * 1.08;

    const jambanPositions: Array<[number, number, number]> = [
      [0, baseY, 1.82],           // Front cap
      [-baseOffset, baseY, 0],    // Middle left base
      [baseOffset, baseY, 0],     // Middle right base
      [0, bridgeY, 0],            // Top bridge cap resting across both middle base caps
      [0, baseY, -1.62],          // Back cap
    ];

    for (let i = 0; i < 5; i++) {
      ceperCtrl.resetCapTransform(active[i], jambanPositions[i]);
    }

    // In Jamban: NO cap is discarded.
    // Middle 3 caps become obstacles ("Penghalang Jamban"), and the two ends form the target pair.
    const frontShooter = active[0];
    const backTarget = active[4];
    const middleObstacles = [active[1], active[2], active[3]];

    frontShooter.role = 'target';
    frontShooter.label = 'Penembak Jamban';
    frontShooter.completed = false;

    backTarget.role = 'target';
    backTarget.label = 'Sasaran Jamban';
    backTarget.completed = false;

    for (const obs of middleObstacles) {
      obs.role = 'target';
      obs.label = 'Penghalang Jamban';
      obs.completed = true;
    }

    this.discardedCap = null;
    this.targetCaps = [...active];
    this.pairs = [{ pairNumber: 1, shooter: frontShooter, target: backTarget, completed: false }];
    this.currentPairIndex = 0;
    this.currentTarget = backTarget;
    this.menimpangTarget = backTarget;
  }

  /**
   * Discards 1 of the 5 caps outside the arena and pairs the remaining 4 caps
   * into 2 disjoint pairs: Pair 1 (shooter1 -> target1) & Pair 2 (shooter2 -> target2).
   * At Tahap 3 and above (difficultyLevel >= 3), selects the hardest tactical pairs:
   * distant cross-arena shots, shots obstructed by another cap, or high Garip collision-risk pairs.
   */
  public discardOneAndPairFour(chosenCap: CeperCap, difficultyLevel = 1): CapPair[] {
    chosenCap.role = 'target';
    chosenCap.label = 'Ceper Dibuang';
    chosenCap.completed = true;
    this.discardedCap = chosenCap;

    this.targetCaps = this.allFiveCaps.filter((c) => c.id !== chosenCap.id);
    this.targetCaps.forEach((c, idx) => {
      c.role = 'target';
      c.label = `Ceper #${idx + 1}`;
      c.completed = false;
    });

    if (this.targetCaps.length >= 4) {
      let pair1Shooter: CeperCap;
      let pair1Target: CeperCap;
      let pair2Shooter: CeperCap;
      let pair2Target: CeperCap;

      if (difficultyLevel >= 3) {
        const scoreShotHardness = (
          shooter: CeperCap,
          target: CeperCap,
          others: CeperCap[]
        ): number => {
          const a = shooter.body.translation();
          const b = target.body.translation();
          const abx = b.x - a.x;
          const abz = b.z - a.z;
          const abLen = Math.hypot(abx, abz);
          if (abLen < 0.001) return 0;

          let hardness = abLen * 1.45; // Reward long-distance / cross-arena pairs

          for (const other of others) {
            const o = other.body.translation();
            const aox = o.x - a.x;
            const aoz = o.z - a.z;
            const t = (aox * abx + aoz * abz) / (abLen * abLen);
            const perp = Math.abs(aox * abz - aoz * abx) / abLen;

            // 1. Direct obstruction between shooter and target (forces Songket or bank shot)
            if (t > 0.04 && t < 0.96 && perp < CAP_RADIUS * 2.35) {
              hardness += 6.0 * (1 - perp / (CAP_RADIUS * 2.5));
              if (perp < CAP_RADIUS * 1.25) {
                hardness += 4.5;
              }
            }

            // 2. High Garip collision risk behind/past target along shot line
            if (t >= 0.85 && t <= 1.65 && perp < CAP_RADIUS * 3.0) {
              hardness += 4.2 * (1 - Math.min(1, perp / (CAP_RADIUS * 3.1)));
            }

            // 3. Tight cluster around target (impact likely ricochets into other cap -> Garip)
            const distOB = Math.hypot(o.x - b.x, o.z - b.z);
            if (distOB < CAP_RADIUS * 3.6) {
              hardness += 3.6 * (1 - distOB / (CAP_RADIUS * 3.8));
            }

            // 4. Close neighbor near shooter launch corridor
            const distOA = Math.hypot(aox, aoz);
            if (distOA < CAP_RADIUS * 3.2 && t > -0.1) {
              hardness += 2.2 * (1 - distOA / (CAP_RADIUS * 3.4));
            }
          }

          return hardness;
        };

        const caps = this.targetCaps.slice(0, 4);
        const partitions: Array<[[CeperCap, CeperCap], [CeperCap, CeperCap]]> = [
          [
            [caps[0], caps[1]],
            [caps[2], caps[3]],
          ],
          [
            [caps[0], caps[2]],
            [caps[1], caps[3]],
          ],
          [
            [caps[0], caps[3]],
            [caps[1], caps[2]],
          ],
        ];

        let bestTotal = -Infinity;
        pair1Shooter = caps[0];
        pair1Target = caps[1];
        pair2Shooter = caps[2];
        pair2Target = caps[3];

        for (const [[u1, v1], [u2, v2]] of partitions) {
          const dir1Opts: Array<[CeperCap, CeperCap]> = [
            [u1, v1],
            [v1, u1],
          ];
          const dir2Opts: Array<[CeperCap, CeperCap]> = [
            [u2, v2],
            [v2, u2],
          ];
          for (const [s1, t1] of dir1Opts) {
            for (const [s2, t2] of dir2Opts) {
              const h1 = scoreShotHardness(s1, t1, [s2, t2]);
              const h2 = scoreShotHardness(s2, t2, [s1, t1]);
              const total = h1 + h2 + Math.min(h1, h2) * 0.35;
              if (total > bestTotal) {
                bestTotal = total;
                if (h1 >= h2) {
                  pair1Shooter = s1;
                  pair1Target = t1;
                  pair2Shooter = s2;
                  pair2Target = t2;
                } else {
                  pair1Shooter = s2;
                  pair1Target = t2;
                  pair2Shooter = s1;
                  pair2Target = t1;
                }
              }
            }
          }
        }
      } else {
        // Order the 4 caps cleanly by X position so pairs sit naturally side-by-side
        const sorted = [...this.targetCaps].sort(
          (a, b) => a.body.translation().x - b.body.translation().x
        );

        // For each pair, put the farther-front (+Z) cap as shooter and farther-back (-Z) as target
        [pair1Shooter, pair1Target] =
          sorted[0].body.translation().z >= sorted[1].body.translation().z
            ? [sorted[0], sorted[1]]
            : [sorted[1], sorted[0]];
        [pair2Shooter, pair2Target] =
          sorted[2].body.translation().z >= sorted[3].body.translation().z
            ? [sorted[2], sorted[3]]
            : [sorted[3], sorted[2]];
      }

      pair1Target.label = 'Sasaran 1';
      pair2Target.label = 'Sasaran 2';

      this.pairs = [
        { pairNumber: 1, shooter: pair1Shooter, target: pair1Target, completed: false },
        { pairNumber: 2, shooter: pair2Shooter, target: pair2Target, completed: false },
      ];
    } else {
      this.pairs = [];
    }

    this.currentPairIndex = 0;
    this.currentTarget = this.pairs[0]?.target ?? null;
    return this.pairs;
  }

  public getCurrentPair(): CapPair | null {
    return this.pairs[this.currentPairIndex] ?? null;
  }

  public selectNextPair(): CapPair | null {
    const idx = this.pairs.findIndex((p) => !p.completed);
    if (idx === -1) {
      this.currentTarget = null;
      return null;
    }
    this.currentPairIndex = idx;
    const pair = this.pairs[idx];
    this.currentTarget = pair.target;
    this.menimpangTarget = pair.target;
    return pair;
  }

  public markCurrentPairCompleted(): void {
    const pair = this.getCurrentPair();
    if (!pair) return;
    pair.completed = true;
    pair.target.completed = true;
    pair.shooter.completed = true;
    this.menimpangTarget = pair.target;
  }

  public selectMenimpangTarget(): CeperCap | null {
    if (this.menimpangTarget) return this.menimpangTarget;
    return this.pairs[this.pairs.length - 1]?.target ?? null;
  }

  public getCompletedCount(): number {
    return this.pairs.filter((p) => p.completed).length;
  }

  public getRemainingCount(): number {
    return this.pairs.filter((p) => !p.completed).length;
  }
}
