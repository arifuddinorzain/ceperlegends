import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('../engine/ProceduralTextures', () => ({
  getCapTextures: () => ({
    map: new THREE.Texture(),
    roughnessMap: new THREE.Texture(),
    metalnessMap: new THREE.Texture(),
    bumpMap: new THREE.Texture(),
  }),
  getGroundTextures: () => ({
    map: new THREE.Texture(),
    roughnessMap: new THREE.Texture(),
    bumpMap: new THREE.Texture(),
  }),
}));
import RAPIER from '@dimforge/rapier3d-compat';
import { createBottleCapGeometry, CAP_HEIGHT, CAP_RADIUS } from '../engine/BottleCapGeometry';
import { CeperPhysics } from '../engine/CeperPhysics';
import { MenimpangDetector } from '../engine/MenimpangDetector';
import { ScoringManager } from '../engine/ScoringManager';
import { TargetSelectionManager } from '../engine/TargetSelectionManager';
import { HandBarrierController } from '../engine/HandBarrierController';
import { MENIMBANG_HAND_Y, MenimbangController } from '../engine/MenimbangController';
import { CeperCap, CeperController } from '../engine/CeperController';
import { evaluateGaripCollision } from '../engine/GaripRule';
import { getSmartAiMissChance, getSmartAiPlanConfig, planBossStage8Turn } from '../engine/BossAiPlanner';
import {
  DUMMY_ONLINE_PLAYERS,
  ONLINE_CHALLENGERS,
  OnlineMatchController,
  pickRandomOnlineChallenger,
} from '../engine/OnlineMatchController';
import { GA_MEASUREMENT_ID, trackGameEvent } from '../utils/analytics';
import { ToxicSlimeController } from '../engine/ToxicSlimeController';
import { MenuShowcaseManager } from '../engine/MenuShowcaseManager';
import { CameraController } from '../engine/CameraController';
import { ParticleSystem } from '../engine/ParticleSystem';
import { AudioManager } from '../engine/AudioManager';
import {
  applyTournamentResult,
  calculateTournamentStars,
  getEffectiveTournamentRewardType,
  getTournamentStage,
  getTournamentStageRewardOptions,
  resolveWinReward,
  TOURNAMENT_STAGES,
} from '../data/tournament';
import { ARENAS, getArena, pickRandomOnlineArenaId } from '../data/environments';
import {
  CAP_SKINS,
  getCapSkin,
  getCollectionSetSkins,
  getHighestValueOwnedSkinId,
  ONLINE_EXCLUSIVE_SKIN,
  ONLINE_EXCLUSIVE_SKIN_ID,
  pickMostExpensiveOnlineSkinId,
} from '../data/caps';
import {
  claimDailyReward,
  DAILY_REWARDS,
  getDailyRewardState,
} from '../data/dailyReward';
import { REDEEM_CODES, redeemPromoCode } from '../data/redeemCodes';
import {
  generateFriendRoomCode,
  normalizeRoomCode,
} from '../engine/OnlineMatchController';
import {
  computeUiScale,
  mapClientDeltaToViewport,
  mapClientPointToHost,
  mapClientPointToViewportNdc,
} from '../utils/device';

function createPhysicsCap(
  physics: CeperPhysics,
  id: string,
  x: number,
  y: number,
  z: number,
  damping = 0.6
): CeperCap {
  const border = 0.024;
  const body = physics.world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setLinearDamping(damping)
      .setAngularDamping(damping)
      .setCcdEnabled(true)
  );
  const collider = physics.world.createCollider(
    RAPIER.ColliderDesc.roundCylinder(CAP_HEIGHT * 0.5 - border, CAP_RADIUS - border, border)
      .setDensity(8.5)
      .setFriction(0.32)
      .setRestitution(0.38)
      .setContactSkin(0.004)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    body
  );
  physics.registerCapCollider(collider.handle, id, body);

  return {
    id,
    label: id,
    role: id === 'player' ? 'player' : 'target',
    skin: CAP_SKINS[0],
    body,
    collider,
    completed: false,
    settledTimer: 0,
  } as unknown as CeperCap;
}

describe('Traditional Malaysian Ceper — Geometry, Physics & Arenas', () => {
  it('builds realistic 21-crimp bottle cap geometry without NaNs', () => {
    const { shell, liner } = createBottleCapGeometry();
    const pos = shell.getAttribute('position');
    const norm = shell.getAttribute('normal');
    expect(pos.count).toBeGreaterThan(1000);
    for (let i = 0; i < pos.array.length; i++) {
      expect(Number.isFinite(pos.array[i])).toBe(true);
      expect(Number.isFinite(norm.array[i])).toBe(true);
    }
    expect(liner.getAttribute('position').count).toBeGreaterThan(20);
  });

  it('defines 4 Malaysian arenas with distinct physical surface properties plus kelas', () => {
    expect(ARENAS.map((a) => a.id)).toEqual(['kampung', 'sekolah', 'tanah_lapang', 'simen', 'kelas']);
    expect(new Set(ARENAS.slice(0, 4).map((a) => a.surface.friction)).size).toBe(4);
  });

  it('slides farther on Lantai Simen than Halaman Rumah Kampung sand', async () => {
    const slideDist = async (arenaId: 'kampung' | 'simen') => {
      const arena = getArena(arenaId);
      const physics = new CeperPhysics();
      await physics.init(arena.surface);
      const cap = createPhysicsCap(
        physics,
        'player',
        0,
        CAP_HEIGHT * 0.5 + 0.005,
        0,
        arena.surface.linearDamping
      );
      const m = cap.body.mass();
      cap.body.applyImpulse({ x: 0, y: 0, z: -18 * m }, true);
      for (let i = 0; i < 300; i++) physics.step(1 / 60, () => {});
      const dist = Math.abs(cap.body.translation().z);
      physics.dispose();
      return dist;
    };

    const sand = await slideDist('kampung');
    const cement = await slideDist('simen');
    expect(cement).toBeGreaterThan(sand * 1.4);
  });
});

describe('Genuine 3D Physics MenimpangDetector', () => {
  it('confirms Menimpang when player cap physically drops and stabilizes on top of target cap', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const detector = new MenimpangDetector();

    const target = createPhysicsCap(physics, 'target', 0, CAP_HEIGHT * 0.5 + 0.005, 0, 0.9);
    // Drop player cap slightly offset onto target cap from above
    const player = createPhysicsCap(physics, 'player', 0.1, CAP_HEIGHT * 2.4, 0.05, 0.9);

    let confirmed = false;
    for (let i = 0; i < 180; i++) {
      physics.step(1 / 60, () => {});
      const res = detector.evaluate(player, target, physics, 1 / 60);
      if (res.confirmed) {
        confirmed = true;
        expect(res.isOverlapping).toBe(true);
        expect(res.isAbove).toBe(true);
        expect(res.hasPhysicalContact).toBe(true);
        break;
      }
    }

    expect(confirmed).toBe(true);
    physics.dispose();
  });

  it('never pushes the bottom cap into the ground even under heavy downward Menimpang impact', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);

    const target = createPhysicsCap(physics, 'target', 0, CAP_HEIGHT * 0.5 + 0.004, 0, 0.9);
    target.body.sleep();
    const player = createPhysicsCap(physics, 'player', 0.05, 1.0, 0, 0.9);
    const m = player.body.mass();
    player.body.applyImpulse({ x: 0, y: -24 * m, z: 0 }, true);

    let minTargetY = Infinity;
    let minPlayerY = Infinity;
    for (let i = 0; i < 240; i++) {
      physics.step(1 / 60, () => {});
      minTargetY = Math.min(minTargetY, target.body.translation().y);
      minPlayerY = Math.min(minPlayerY, player.body.translation().y);
    }

    expect(minTargetY).toBeGreaterThanOrEqual(CAP_HEIGHT * 0.49);
    expect(minPlayerY).toBeGreaterThanOrEqual(CAP_HEIGHT * 0.49);
    expect(target.body.translation().y).toBeGreaterThanOrEqual(CAP_HEIGHT * 0.49);
    physics.dispose();
  });

  it('topples a cap placed upright on its edge so it settles flat without sinking', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);

    // Spawn cap and force it upright at 85 degrees on its edge
    const cap = ctrl.spawnCap({
      role: 'target',
      label: 'Test',
      skin: CAP_SKINS[0],
      position: [0, CAP_RADIUS + 0.02, 0],
      surface: arena.surface,
    });
    const angle = (85 * Math.PI) / 180;
    cap.body.setRotation({ x: Math.sin(angle * 0.5), y: 0, z: 0, w: Math.cos(angle * 0.5) }, true);

    for (let i = 0; i < 180; i++) {
      physics.step(1 / 60, () => {});
      ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
    }

    const r = cap.body.rotation();
    const absUpY = Math.abs(1 - 2 * (r.x * r.x + r.z * r.z));
    expect(absUpY).toBeGreaterThan(0.95);
    expect(cap.body.translation().y).toBeGreaterThanOrEqual(CAP_HEIGHT * 0.49);

    ctrl.clearAll();
    physics.dispose();
  });

  it('never sleeps an unsupported tilted cap at 35 deg even near another cap without contact', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);

    // Nearby flat cap (close horizontally, 1.7 * CAP_RADIUS away, NOT touching)
    ctrl.spawnCap({
      role: 'target',
      label: 'Flat',
      skin: CAP_SKINS[1],
      position: [CAP_RADIUS * 1.7, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });

    // Unsupported cap tilted at 35 deg with center elevated above ground
    const angle = (35 * Math.PI) / 180;
    const tilted = ctrl.spawnCap({
      role: 'target',
      label: 'Tilted',
      skin: CAP_SKINS[0],
      position: [0, 0.25, 0],
      surface: arena.surface,
    });
    tilted.body.setRotation({ x: Math.sin(angle * 0.5), y: 0, z: 0, w: Math.cos(angle * 0.5) }, true);

    for (let i = 0; i < 180; i++) {
      physics.step(1 / 60, () => {});
      ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
    }

    const r = tilted.body.rotation();
    const absUpY = Math.abs(1 - 2 * (r.x * r.x + r.z * r.z));
    expect(absUpY).toBeGreaterThan(0.96);

    ctrl.clearAll();
    physics.dispose();
  });

  it('damps ground spin cleanly so a flicked cap settles instead of spinning in place', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);

    const cap = ctrl.spawnCap({
      role: 'player',
      label: 'Player',
      skin: CAP_SKINS[0],
      position: [0, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });

    // Flick with strong spin on the lowest-friction surface (simen)
    ctrl.flickCap(cap, {
      directionX: 0,
      directionZ: -1,
      power: 0.5,
      elevation: 0.06,
      spin: 0.8,
    });

    let settledStep = -1;
    for (let i = 0; i < 240; i++) {
      physics.step(1 / 60, () => {});
      const { allSettled } = ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      if (allSettled) {
        settledStep = i;
        break;
      }
    }

    // Should settle well within 4 seconds (240 frames) even on slippery cement!
    expect(settledStep).toBeGreaterThan(10);
    expect(settledStep).toBeLessThan(220);

    ctrl.clearAll();
    physics.dispose();
  });

  it('stops spinning promptly after an off-center cap-to-cap collision', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);

    const striker = ctrl.spawnCap({
      role: 'player',
      label: 'Player',
      skin: CAP_SKINS[0],
      position: [0.18, CAP_HEIGHT * 0.5 + 0.005, 2.0],
      surface: arena.surface,
    });
    const target = ctrl.spawnCap({
      role: 'target',
      label: 'Sasaran',
      skin: CAP_SKINS[1],
      position: [0, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });

    ctrl.flickCap(striker, {
      directionX: 0,
      directionZ: -1,
      power: 0.65,
      elevation: 0.05,
      spin: 0,
    });

    let settledStep = -1;
    for (let i = 0; i < 200; i++) {
      physics.step(1 / 60, () => {});
      const { allSettled } = ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      if (allSettled) {
        settledStep = i;
        break;
      }
    }

    expect(settledStep).toBeGreaterThan(10);
    expect(settledStep).toBeLessThan(160);
    expect(Math.abs(target.body.angvel().y)).toBeLessThan(0.6);

    ctrl.clearAll();
    physics.dispose();
  });

  it('rejects Menimpang when caps rest side-by-side on the floor without stacking', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const detector = new MenimpangDetector();

    const target = createPhysicsCap(physics, 'target', 0, CAP_HEIGHT * 0.5 + 0.005, 0);
    const player = createPhysicsCap(physics, 'player', CAP_RADIUS * 2.4, CAP_HEIGHT * 0.5 + 0.005, 0);

    for (let i = 0; i < 60; i++) {
      physics.step(1 / 60, () => {});
      const res = detector.evaluate(player, target, physics, 1 / 60);
      expect(res.confirmed).toBe(false);
    }
    physics.dispose();
  });

  it('confirms Menimpang for partial rim-propped overlap (one edge on target, other on floor)', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const detector = new MenimpangDetector();

    const target = ctrl.spawnCap({
      role: 'target',
      label: 'Sasaran',
      skin: CAP_SKINS[1],
      position: [0, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });
    // Offset ~1.6x radius so the shooter's rim rests on top of the target cap while tilted to the floor
    const player = ctrl.spawnCap({
      role: 'player',
      label: 'Penembak',
      skin: CAP_SKINS[0],
      position: [CAP_RADIUS * 1.56, CAP_HEIGHT * 1.85, 0],
      surface: arena.surface,
    });

    let settledEval = null;
    for (let i = 0; i < 240; i++) {
      physics.step(1 / 60, () => {});
      const { allSettled } = ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      const res = detector.evaluate(player, target, physics, 1 / 60);
      settledEval = res;
      if (res.confirmed) break;
      if (allSettled) {
        settledEval = detector.evaluate(player, target, physics, 0.4);
        break;
      }
    }

    expect(settledEval?.isOverlapping).toBe(true);
    expect(settledEval?.isAbove).toBe(true);
    expect(settledEval?.confirmed).toBe(true);

    ctrl.clearAll();
    physics.dispose();
  });

  it('confirms Menimpang when stacked cap settles and sleeps via CeperController', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const detector = new MenimpangDetector();

    const target = ctrl.spawnCap({
      role: 'target',
      label: 'Sasaran',
      skin: CAP_SKINS[1],
      position: [0, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });
    const player = ctrl.spawnCap({
      role: 'player',
      label: 'Penembak',
      skin: CAP_SKINS[0],
      position: [CAP_RADIUS * 1.32, CAP_HEIGHT * 1.9, 0],
      surface: arena.surface,
    });

    let finalConfirmed = false;
    for (let i = 0; i < 240; i++) {
      physics.step(1 / 60, () => {});
      const { allSettled } = ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      if (allSettled) {
        const res = detector.evaluate(player, target, physics, 0.4);
        finalConfirmed = res.confirmed;
        break;
      }
    }

    expect(finalConfirmed).toBe(true);

    ctrl.clearAll();
    physics.dispose();
  });
});

describe('TargetSelectionManager & ScoringManager', () => {
  it('progresses target completion and computes configurable Menimpang combo bonuses', () => {
    const scoring = new ScoringManager({
      targetHitPoints: 100,
      wrongCapPenalty: 25,
      menimpangBasePoints: 250,
      menimpangComboBonus: 100,
    });
    expect(scoring.rules.missRule).toBe('switch_turn');

    expect(scoring.awardTargetHit(true)).toBe(100);
    expect(scoring.applyWrongCapPenalty(true)).toBe(25);
    expect(scoring.score).toBe(75);

    const first = scoring.awardMenimpang(true);
    expect(first.totalAwarded).toBe(250);
    expect(first.comboBonus).toBe(0);

    const second = scoring.awardMenimpang(true);
    expect(second.totalAwarded).toBe(350);
    expect(second.comboBonus).toBe(100);

    scoring.failMenimpang(true);
    expect(scoring.menimpangCombo).toBe(0);
  });

  it('tracks pair selection and completion counts cleanly', () => {
    const mgr = new TargetSelectionManager();
    const fakeCap = (id: string, x: number, z: number) =>
      ({
        id,
        completed: false,
        discarded: false,
        body: { translation: () => ({ x, y: 0.07, z }) },
      }) as unknown as CeperCap;

    mgr.allFiveCaps = [
      fakeCap('c1', -2, 1),
      fakeCap('c2', -1.8, -1),
      fakeCap('c3', 1.8, 1),
      fakeCap('c4', 2, -1),
      fakeCap('c5', 0, 2),
    ];
    const pairs = mgr.discardOneAndPairFour(mgr.allFiveCaps[4]);
    expect(pairs.length).toBe(2);
    expect(mgr.getRemainingCount()).toBe(2);

    const p1 = mgr.selectNextPair();
    expect(p1?.pairNumber).toBe(1);
    mgr.markCurrentPairCompleted();
    expect(mgr.getCompletedCount()).toBe(1);
    expect(mgr.getRemainingCount()).toBe(1);

    const p2 = mgr.selectNextPair();
    expect(p2?.pairNumber).toBe(2);
    mgr.markCurrentPairCompleted();
    expect(mgr.getRemainingCount()).toBe(0);
  });

  it('spawns 5 caps, excludes the 1 discarded cap outside, and pairs the 4 playing caps into 2 pairs', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    const fiveCaps = mgr.arrangeFiveCapsForRound(ctrl, arena, 'vintage_cola', 1);
    expect(fiveCaps.length).toBe(5);
    expect(new Set(fiveCaps.map((c) => c.skin.id)).size).toBe(1);
    for (const baseSkin of CAP_SKINS) {
      const set = getCollectionSetSkins(baseSkin.id);
      expect(set.length).toBe(5);
      if (baseSkin.rarity === 'biasa') {
        expect(new Set(set.map((s) => s.id)).size).toBe(1);
        expect(set[0].id).toBe(baseSkin.id);
      } else {
        expect(new Set(set.map((s) => s.id)).size).toBe(5);
      }
    }
    expect(ctrl.caps.length).toBe(5);

    // Discard cap #2 outside -> 4 remaining caps form 2 disjoint pairs
    const pairs = mgr.discardOneAndPairFour(fiveCaps[2]);
    ctrl.setCapDiscarded(fiveCaps[2], [-arena.arenaRadius - 1.5, CAP_HEIGHT * 0.5 + 0.005, -2.0]);

    expect(fiveCaps[2].discarded).toBe(true);
    expect(fiveCaps[2].body.isEnabled()).toBe(false);
    expect(pairs.length).toBe(2);

    const playingIds = new Set([
      pairs[0].shooter.id,
      pairs[0].target.id,
      pairs[1].shooter.id,
      pairs[1].target.id,
    ]);
    expect(playingIds.size).toBe(4);
    expect(playingIds.has(fiveCaps[2].id)).toBe(false);

    ctrl.clearAll();
    physics.dispose();
  });

  it('tosses and scatters 5 caps onto the ground cleanly before cap selection', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    const caps = mgr.scatterFiveCapsForRound(ctrl, arena, 'vintage_cola', 1);
    expect(caps.length).toBe(5);
    // Caps start airborne above the ground
    expect(caps.every((c) => c.body.translation().y > 1.0)).toBe(true);

    // Step physics until caps land and settle across the ground
    for (let i = 0; i < 240; i++) {
      physics.step(1 / 60, () => {});
      const { allSettled } = ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      if (allSettled && i > 40) break;
    }

    // All 5 caps should have settled onto the floor in distinct scattered positions
    for (const cap of caps) {
      const p = cap.body.translation();
      expect(p.y).toBeGreaterThanOrEqual(CAP_HEIGHT * 0.45);
      expect(p.y).toBeLessThan(CAP_HEIGHT * 2.5);
    }

    const xs = caps.map((c) => c.body.translation().x);
    const zs = caps.map((c) => c.body.translation().z);
    const spreadX = Math.max(...xs) - Math.min(...xs);
    const spreadZ = Math.max(...zs) - Math.min(...zs);
    expect(Math.hypot(spreadX, spreadZ)).toBeGreaterThan(0.3);

    ctrl.clearAll();
    physics.dispose();
  });

  it('detects 3-cap overlap (bertindih tiga) and arranges the 5-cap Jamban formation stably', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    // Case 1: 3 caps stacked/overlapping -> detectThreeCapOverlap returns them
    const c1 = createPhysicsCap(physics, 'c1', -CAP_RADIUS * 0.9, CAP_HEIGHT * 0.5 + 0.005, 0);
    const c2 = createPhysicsCap(physics, 'c2', CAP_RADIUS * 0.9, CAP_HEIGHT * 0.5 + 0.005, 0);
    const c3 = createPhysicsCap(physics, 'c3', 0, CAP_HEIGHT * 1.5 + 0.005, 0);
    const c4 = createPhysicsCap(physics, 'c4', 2.0, CAP_HEIGHT * 0.5 + 0.005, 2.0);
    const c5 = createPhysicsCap(physics, 'c5', -2.0, CAP_HEIGHT * 0.5 + 0.005, -2.0);
    expect(mgr.detectThreeCapOverlap([c1, c2, c3, c4, c5])?.length).toBe(3);

    // Case 2: Only 2 caps overlapping -> returns null (no Jamban needed)
    expect(mgr.detectThreeCapOverlap([c1, c3, c4, c5])).toBeNull();

    for (const c of [c1, c2, c3, c4, c5]) {
      physics.unregisterCollider(c.collider.handle);
      physics.world.removeRigidBody(c.body);
    }

    // Case 3: arrangeJambanFormation creates the 5-cap Jamban (front, 2 base + 1 bridge, back)
    const spawned = [0, 1, 2, 3, 4].map((i) =>
      ctrl.spawnCap({
        role: 'target',
        label: `Cap ${i}`,
        skin: CAP_SKINS[i],
        position: [i * 0.9 - 1.8, CAP_HEIGHT * 0.5 + 0.005, 0],
        surface: arena.surface,
      })
    );
    mgr.allFiveCaps = spawned;
    mgr.arrangeJambanFormation(ctrl, spawned);

    for (let i = 0; i < 60; i++) {
      physics.step(1 / 60, () => {});
    }

    const ys = spawned.map((c) => c.body.translation().y).sort((a, b) => a - b);
    // 4 caps sit on the ground (front, back, 2 middle bases) and 1 bridge cap sits on top!
    expect(ys[3]).toBeLessThan(CAP_HEIGHT * 0.8);
    expect(ys[4]).toBeGreaterThan(CAP_HEIGHT * 1.2);

    // Jamban skips discarding 1 cap: middle 3 act as barriers and the 2 ends form 1 target pair
    expect(mgr.discardedCap).toBeNull();
    expect(mgr.pairs.length).toBe(1);
    expect(mgr.getRemainingCount()).toBe(1);
    expect(mgr.pairs[0].shooter.id).toBe(spawned[0].id);
    expect(mgr.pairs[0].target.id).toBe(spawned[4].id);
    expect(spawned[1].label).toBe('Penghalang Jamban');
    expect(spawned[2].label).toBe('Penghalang Jamban');
    expect(spawned[3].label).toBe('Penghalang Jamban');

    ctrl.clearAll();
    physics.dispose();
  });

  it('detects 2-cap overlap (bertindih dua) and separates them via physics jump', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    const lower = ctrl.spawnCap({
      role: 'target',
      label: 'C1',
      skin: CAP_SKINS[0],
      position: [0, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });
    const upper = ctrl.spawnCap({
      role: 'target',
      label: 'C2',
      skin: CAP_SKINS[1],
      position: [0.06, CAP_HEIGHT * 1.5 + 0.006, 0.04],
      surface: arena.surface,
    });
    const far1 = ctrl.spawnCap({
      role: 'target',
      label: 'C3',
      skin: CAP_SKINS[2],
      position: [2.0, CAP_HEIGHT * 0.5 + 0.005, 1.5],
      surface: arena.surface,
    });
    const far2 = ctrl.spawnCap({
      role: 'target',
      label: 'C4',
      skin: CAP_SKINS[3],
      position: [-2.0, CAP_HEIGHT * 0.5 + 0.005, -1.5],
      surface: arena.surface,
    });
    const far3 = ctrl.spawnCap({
      role: 'target',
      label: 'C5',
      skin: CAP_SKINS[4],
      position: [1.5, CAP_HEIGHT * 0.5 + 0.005, -2.0],
      surface: arena.surface,
    });

    mgr.allFiveCaps = [lower, upper, far1, far2, far3];
    const twoOverlap = mgr.detectTwoCapOverlap();
    expect(twoOverlap?.length).toBe(2);

    mgr.jumpOverlappingCaps(twoOverlap!);

    // Cap should launch into the air then land separated on the floor
    let maxUpperY = 0;
    for (let i = 0; i < 180; i++) {
      physics.step(1 / 60, () => {});
      ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      maxUpperY = Math.max(maxUpperY, upper.body.translation().y);
    }

    expect(maxUpperY).toBeGreaterThan(CAP_HEIGHT * 2.5);
    const pl = lower.body.translation();
    const pu = upper.body.translation();
    expect(Math.hypot(pu.x - pl.x, pu.z - pl.z)).toBeGreaterThan(CAP_RADIUS * 2.0);
    expect(mgr.detectTwoCapOverlap()).toBeNull();

    ctrl.clearAll();
    physics.dispose();
  });

  it('scatters caps noticeably farther in jauh practice mode than dekat practice mode', async () => {
    const measureSpread = async (mode: 'dekat' | 'jauh') => {
      const arena = getArena('simen');
      const physics = new CeperPhysics();
      await physics.init(arena.surface);
      const scene = new THREE.Scene();
      const ctrl = new CeperController(scene, physics);
      const mgr = new TargetSelectionManager();

      const caps = mgr.scatterFiveCapsForRound(ctrl, arena, 'vintage_cola', 1, mode);
      for (let i = 0; i < 200; i++) {
        physics.step(1 / 60, () => {});
        ctrl.syncVisuals(1 / 60, i / 60, arena.surface);
      }

      const avgRadius =
        caps.reduce((acc, c) => acc + Math.hypot(c.body.translation().x, c.body.translation().z + 0.35), 0) /
        caps.length;

      ctrl.clearAll();
      physics.dispose();
      return avgRadius;
    };

    const nearRadius = await measureSpread('dekat');
    const farRadius = await measureSpread('jauh');
    expect(farRadius).toBeGreaterThan(nearRadius * 1.4);
  });
});

describe('HandBarrierController (Penghadang / Laluan Tangan)', () => {
  it('forbids placing the hand where it touches or overlaps any cap, and allows clear spots', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const handCtrl = new HandBarrierController(scene, physics);

    const playerCap = createPhysicsCap(physics, 'player', 0, CAP_HEIGHT * 0.5 + 0.005, 3.6);
    const targetCap = createPhysicsCap(physics, 'target1', 0.2, CAP_HEIGHT * 0.5 + 0.005, -1.2);
    const caps = [playerCap, targetCap];

    // Overlapping targetCap -> MUST reject!
    const badHitTarget = handCtrl.validatePlacement(0.2, -1.2, 0, false, caps, arena.arenaRadius);
    expect(badHitTarget.valid).toBe(false);

    // 2-hand corridor wall overlapping playerCap -> MUST reject!
    const badHitPlayer = handCtrl.validatePlacement(0.65, 3.6, 0, true, caps, arena.arenaRadius);
    expect(badHitPlayer.valid).toBe(false);

    // Clear spot beside the lane -> MUST succeed!
    const clearSpot = handCtrl.validatePlacement(-0.75, 1.2, 0, false, caps, arena.arenaRadius);
    expect(clearSpot.valid).toBe(true);

    physics.dispose();
  });

  it('guides a flicked cap along the placed hand wall collider toward target', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const handCtrl = new HandBarrierController(scene, physics);

    const playerCap = createPhysicsCap(
      physics,
      'player',
      0,
      CAP_HEIGHT * 0.5 + 0.005,
      3.0,
      arena.surface.linearDamping
    );

    // Place a 1-hand barrier along x = -0.55, z = 1.0 (parallel to Z axis)
    handCtrl.commitPlacement(-0.55, 1.0, 0, false);

    // Flick cap slightly leftward toward the hand wall (-X, -Z) so it banks/glides along the hand
    const m = playerCap.body.mass();
    playerCap.body.applyImpulse({ x: -3.2 * m, y: 0, z: -14 * m }, true);

    for (let i = 0; i < 160; i++) {
      physics.step(1 / 60, () => {});
    }

    // Cap should bounce cleanly back into +X (> -0.48) instead of drifting beyond -1.0,
    // and travel forward along -Z!
    const finalPos = playerCap.body.translation();
    expect(finalPos.x).toBeGreaterThan(-0.48);
    expect(finalPos.z).toBeLessThan(0.5);

    handCtrl.clearHand();
    physics.dispose();
  });

  it('rebounds a cap elastically with high bounce when striking the hand barrier', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const handCtrl = new HandBarrierController(scene, physics);

    const cap = createPhysicsCap(
      physics,
      'player',
      0.5,
      CAP_HEIGHT * 0.5 + 0.005,
      0,
      arena.surface.linearDamping
    );

    // Place vertical hand wall along x = -0.25
    handCtrl.commitPlacement(-0.25, 0, 0, false);

    // Shoot nearly straight into the hand wall (-X)
    const m = cap.body.mass();
    cap.body.applyImpulse({ x: -12 * m, y: 0, z: 0 }, true);

    let peakReboundVx = 0;
    for (let i = 0; i < 60; i++) {
      physics.step(1 / 60, () => {});
      peakReboundVx = Math.max(peakReboundVx, cap.body.linvel().x);
    }

    // With restitution 0.88 (Max rule), cap rebounds strongly back into +X!
    expect(peakReboundVx).toBeGreaterThan(7.5);
    expect(cap.body.translation().x).toBeGreaterThan(0.35);

    handCtrl.clearHand();
    physics.dispose();
  });
});

describe('GaripRule (Pantul & Sasaran Terkena Ceper Lain)', () => {
  it('flags Garip when shooter bounces onto another cap or target hits another cap', () => {
    // Normal hit between shooter and target -> NOT Garip
    expect(
      evaluateGaripCollision({
        capAId: 'shooter',
        capBId: 'target',
        shooterId: 'shooter',
        targetId: 'target',
        shooterHadPriorContact: false,
        inMenimpangPhase: false,
      })
    ).toEqual({ isGarip: false, reason: 'none' });

    // Shooter hit target (or hand), then bounced into a 3rd cap -> Garip!
    expect(
      evaluateGaripCollision({
        capAId: 'shooter',
        capBId: 'other_cap',
        shooterId: 'shooter',
        targetId: 'target',
        shooterHadPriorContact: true,
        inMenimpangPhase: false,
      })
    ).toEqual({ isGarip: true, reason: 'shooter_bounce' });

    // Target cap hits/slides into another cap -> Garip!
    expect(
      evaluateGaripCollision({
        capAId: 'target',
        capBId: 'other_cap',
        shooterId: 'shooter',
        targetId: 'target',
        shooterHadPriorContact: false,
        inMenimpangPhase: false,
      })
    ).toEqual({ isGarip: true, reason: 'target_hit_other' });
  });

  it('detects Garip in 3D physics when a struck target cap knocks into a nearby cap', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);

    const shooter = createPhysicsCap(physics, 'shooter', 0, CAP_HEIGHT * 0.5 + 0.005, 1.5, 0.2);
    const target = createPhysicsCap(physics, 'target', 0, CAP_HEIGHT * 0.5 + 0.005, 0, 0.2);
    const bystander = createPhysicsCap(physics, 'other', 0, CAP_HEIGHT * 0.5 + 0.005, -0.9, 0.2);
    expect(target.id).toBe('target');
    expect(bystander.id).toBe('other');

    const m = shooter.body.mass();
    shooter.body.applyImpulse({ x: 0, y: 0, z: -20 * m }, true);

    let hitTarget = false;
    let detectedGarip = false;
    let reason = 'none';

    for (let i = 0; i < 120; i++) {
      physics.step(1 / 60, (ev) => {
        if (ev.a.kind !== 'cap' || ev.b.kind !== 'cap' || ev.relativeSpeed < 0.12) return;
        const g = evaluateGaripCollision({
          capAId: ev.a.id,
          capBId: ev.b.id,
          shooterId: 'shooter',
          targetId: 'target',
          shooterHadPriorContact: hitTarget,
          inMenimpangPhase: false,
        });
        if (g.isGarip) {
          detectedGarip = true;
          reason = g.reason;
        }
        if (
          (ev.a.id === 'shooter' && ev.b.id === 'target') ||
          (ev.a.id === 'target' && ev.b.id === 'shooter')
        ) {
          hitTarget = true;
        }
      });
    }

    expect(hitTarget).toBe(true);
    expect(detectedGarip).toBe(true);
    expect(reason).toBe('target_hit_other');
    physics.dispose();
  });

  it('orchestrates MenuShowcaseManager 5-cap cycling scenes (Jamban, shoot, hand bank, Menimpang, scatter) with dynamic camera angles', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const handCtrl = new HandBarrierController(scene, physics);
    const cameraCtrl = new CameraController(16 / 9);
    cameraCtrl.setMode('menu');
    const showcase = new MenuShowcaseManager(ctrl, handCtrl, cameraCtrl);

    showcase.setup(arena.surface, arena.arenaRadius);
    // Strictly 5 caps at a time!
    expect(ctrl.caps.length).toBe(5);
    expect(showcase.getCurrentScene()).toBe('jamban');

    // Bridge cap in Jamban should sit elevated above the base pair initially
    const jambanHeights = ctrl.caps.map((c) => c.body.translation().y).sort((a, b) => a - b);
    expect(jambanHeights[4]).toBeGreaterThan(CAP_HEIGHT * 1.2);

    let capHits = 0;
    const seenScenes = new Set<string>();
    const camPositions: THREE.Vector3[] = [];

    // Step across ~26 seconds covering all 5 showcase animations
    const dt = 1 / 30;
    for (let step = 0; step < 780; step++) {
      seenScenes.add(showcase.getCurrentScene());
      showcase.update(dt, arena.surface);
      physics.step(dt, (ev) => {
        if (ev.a.kind === 'cap' && ev.b.kind === 'cap' && ev.relativeSpeed > 0.4) {
          capHits++;
        }
      });
      ctrl.syncVisuals(dt, step * dt, arena.surface);
      cameraCtrl.update(dt);

      if (step % 90 === 0) {
        camPositions.push(cameraCtrl.camera.position.clone());
      }

      // Always strictly 5 active caps inside the arena circle
      expect(ctrl.caps.length).toBe(5);
      for (const c of ctrl.caps) {
        const p = c.body.translation();
        expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(arena.arenaRadius * 0.82);
      }
    }

    expect(seenScenes).toEqual(
      new Set(['jamban', 'shoot_pair', 'hand_bank', 'menimpang', 'scatter'])
    );
    expect(capHits).toBeGreaterThan(0);
    // Verify camera actively changes position/angles across animations
    const firstCam = camPositions[0];
    expect(camPositions.some((pos) => pos.distanceTo(firstCam) > 1.5)).toBe(true);

    showcase.reset();
    ctrl.clearAll();
    handCtrl.clearHand();
    physics.dispose();
  });

  it('preloads and caches lightweight 120px cap collection thumbnails in chunks without re-encoding', async () => {
    const actual = await vi.importActual<typeof import('../engine/ProceduralTextures')>(
      '../engine/ProceduralTextures'
    );

    let toDataUrlCalls = 0;
    const noopCtx = new Proxy(
      {
        createRadialGradient: () => ({ addColorStop: () => {} }),
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          return () => {};
        },
        set() {
          return true;
        },
      }
    );

    const origDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => ({
        width: 120,
        height: 120,
        getContext: () => noopCtx,
        toDataURL: () => {
          toDataUrlCalls++;
          return `data:image/webp;base64,thumb_${toDataUrlCalls}`;
        },
      }),
    };

    try {
      const sampleSet = getCollectionSetSkins('retro_oren');
      const progressUpdates: Array<[number, number]> = [];
      await actual.preloadCapThumbnails(
        sampleSet,
        (done, total) => progressUpdates.push([done, total]),
        2
      );

      expect(progressUpdates).toEqual([
        [2, 5],
        [4, 5],
        [5, 5],
      ]);
      expect(toDataUrlCalls).toBe(5);
      for (const s of sampleSet) {
        expect(actual.hasCapThumbnail(s.id)).toBe(true);
      }

      // Calling getCapThumbnailUrl again serves straight from cache with zero re-encoding
      const url1 = actual.getCapThumbnailUrl(sampleSet[0]);
      const url2 = actual.getCapThumbnailUrl(sampleSet[0]);
      expect(url1).toBe(url2);
      expect(toDataUrlCalls).toBe(5);
    } finally {
      if (origDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document: unknown }).document = origDocument;
      }
    }
  });

  it('attaches fierce dark flame aura and rising dark ember particles exclusively to Lagenda caps', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const particles = new ParticleSystem(scene);

    const commonCap = ctrl.spawnCap({
      role: 'target',
      label: 'Biasa',
      skin: getCollectionSetSkins('vintage_cola')[0],
      position: [-1, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });
    const lagendaCap = ctrl.spawnCap({
      role: 'player',
      label: 'Lagenda',
      skin: getCollectionSetSkins('jade_dragon')[0],
      position: [1, CAP_HEIGHT * 0.5 + 0.005, 0],
      surface: arena.surface,
    });

    expect(commonCap.darkFlameAura).toBeUndefined();
    expect(lagendaCap.darkFlameAura).toBeDefined();
    expect(lagendaCap.darkFlameAura!.group.visible).toBe(true);

    // Syncing visuals keeps aura positioned with cap; storing/discarding hides it cleanly
    ctrl.syncVisuals(1 / 60, 1.5, arena.surface);
    expect(lagendaCap.darkFlameAura!.group.position.x).toBeCloseTo(1, 2);

    particles.emitDarkFlameWisp(lagendaCap.body.translation(), { x: 2, z: -1 }, 1.1);
    particles.emitDarkFlameBurst(lagendaCap.body.translation(), 8, 4.0);
    particles.update(1 / 60);

    ctrl.setCapStored(lagendaCap, true);
    expect(lagendaCap.darkFlameAura!.group.visible).toBe(false);

    ctrl.setCapStored(lagendaCap, false);
    ctrl.setCapDiscarded(lagendaCap, [-8, CAP_HEIGHT * 0.5, 0]);
    expect(lagendaCap.darkFlameAura!.group.visible).toBe(false);

    ctrl.clearAll();
    physics.dispose();
  });

  it('keeps CameraController smooth and immune to aim-direction wobble during aim_closeup', () => {
    const cam = new CameraController(16 / 9);
    const shooter = new THREE.Vector3(0, 0.1, 1.5);
    const target = new THREE.Vector3(0, 0.1, -1.5);
    cam.focusShooterToTarget(shooter, target);
    cam.setMode('tactical');
    for (let i = 0; i < 120; i++) cam.update(1 / 60);

    // Transition smoothly into aim_closeup
    cam.setMode('aim_closeup');
    cam.setFocus(shooter, new THREE.Vector3(0, 0, -1));
    cam.update(1 / 60);
    const afterOneFrame = cam.camera.position.clone();
    for (let i = 0; i < 90; i++) cam.update(1 / 60);
    const settledPos = cam.camera.position.clone();

    // First frame shouldn't slam all the way to settled pose
    expect(afterOneFrame.distanceTo(settledPos)).toBeGreaterThan(0.1);

    // Sweeping aim direction left and right while dragging keeps camera rock-steady
    cam.setFocus(shooter, new THREE.Vector3(-0.7, 0, -0.7));
    cam.update(1 / 60);
    const leftAimPos = cam.camera.position.clone();

    cam.setFocus(shooter, new THREE.Vector3(0.7, 0, -0.7));
    cam.update(1 / 60);
    const rightAimPos = cam.camera.position.clone();

    expect(leftAimPos.distanceTo(settledPos)).toBeLessThan(0.01);
    expect(rightAimPos.distanceTo(settledPos)).toBeLessThan(0.01);
  });

  it('wires AudioManager background music to the war-anthem MP3 track and clamps intensity controls', () => {
    const audio = new AudioManager();
    expect(audio.getBgmTrackUrl()).toBe('./audio/war-anthem.mp3');
    expect(audio.getGaripVoiceUrl()).toBe('./audio/garip.mp3');
    expect(audio.getMaghribVoiceUrl()).toBe('./audio/maghrib.wav');
    expect(audio.getKelasVoiceUrl()).toBe('./audio/kelas.wav');
    expect(() => audio.playGarip()).not.toThrow();
    expect(() => audio.playMaghribVoice()).not.toThrow();
    expect(() => audio.playKelasVoice()).not.toThrow();

    audio.setBattleIntensity(0.8);
    expect(audio.getBattleIntensity()).toBe(0.8);
    audio.setBattleIntensity(1.8);
    expect(audio.getBattleIntensity()).toBe(1.0);
    audio.setBattleIntensity(-0.5);
    expect(audio.getBattleIntensity()).toBe(0.0);

    audio.setAimTension(true, 0.75);
    audio.setAimTension(false, 0);
  });

  it('progresses Tournament Story Map stages sequentially with star ratings', () => {
    expect(TOURNAMENT_STAGES.length).toBe(8);
    expect(getTournamentStage(1).name).toBe('Kampung Sungai Jernih');
    expect(getTournamentStage(8).opponentName).toBe('Raja Ceper Nusantara');

    const prog = {
      coins: 120,
      unlockedSkins: ['vintage_cola'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 1,
      tournamentStars: {} as Record<number, number>,
    };

    // Losing a stage awards 0 stars and does not unlock next stage
    const lostStars = calculateTournamentStars(false, 100, 250, 0);
    expect(lostStars).toBe(0);
    expect(applyTournamentResult(prog, 1, lostStars)).toBe(false);
    expect(prog.tournamentUnlockedStage).toBe(1);

    // Winning Stage 1 strongly awards 3 stars and unlocks Stage 2
    const wonStars = calculateTournamentStars(true, 550, 120, 2);
    expect(wonStars).toBe(3);
    expect(applyTournamentResult(prog, 1, wonStars)).toBe(true);
    expect(prog.tournamentUnlockedStage).toBe(2);
    expect(prog.tournamentStars[1]).toBe(3);

    // Replaying Stage 1 with 1 star keeps existing 3-star record and stays at Stage 2
    expect(applyTournamentResult(prog, 1, 1)).toBe(false);
    expect(prog.tournamentStars[1]).toBe(3);
    expect(prog.tournamentUnlockedStage).toBe(2);
  });

  it('flags Garip when Jamban shooter or target cap hits any of the 3 middle Jamban caps', async () => {
    const obstacles = ['mid_left', 'mid_right', 'mid_bridge'];

    // Shooter hitting any middle Jamban cap (even before hitting target!) -> Garip
    expect(
      evaluateGaripCollision({
        capAId: 'front_shooter',
        capBId: 'mid_bridge',
        shooterId: 'front_shooter',
        targetId: 'back_target',
        shooterHadPriorContact: false,
        inMenimpangPhase: false,
        jambanObstacleIds: obstacles,
      })
    ).toEqual({ isGarip: true, reason: 'jamban_obstacle' });

    // Target hitting any middle Jamban cap -> Garip
    expect(
      evaluateGaripCollision({
        capAId: 'back_target',
        capBId: 'mid_left',
        shooterId: 'front_shooter',
        targetId: 'back_target',
        shooterHadPriorContact: true,
        inMenimpangPhase: false,
        jambanObstacleIds: obstacles,
      })
    ).toEqual({ isGarip: true, reason: 'jamban_obstacle' });

    // Middle caps touching each other at rest -> NOT Garip
    expect(
      evaluateGaripCollision({
        capAId: 'mid_left',
        capBId: 'mid_bridge',
        shooterId: 'front_shooter',
        targetId: 'back_target',
        shooterHadPriorContact: false,
        inMenimpangPhase: false,
        jambanObstacleIds: obstacles,
      })
    ).toEqual({ isGarip: false, reason: 'none' });

    // Verify in full 3D Rapier physics with arrangeJambanFormation
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    const caps = [0, 1, 2, 3, 4].map((i) =>
      ctrl.spawnCap({
        role: 'target',
        label: `Cap ${i}`,
        skin: CAP_SKINS[i],
        position: [i * 0.9, CAP_HEIGHT * 0.5 + 0.005, 0],
        surface: arena.surface,
      })
    );
    mgr.arrangeJambanFormation(ctrl, caps);

    const shooter = mgr.pairs[0].shooter;
    const target = mgr.pairs[0].target;
    const obsIds = caps.filter((c) => c.label === 'Penghalang Jamban').map((c) => c.id);
    expect(obsIds.length).toBe(3);

    // Fire flat ground shot straight into the 3 middle Jamban caps
    ctrl.flickCap(shooter, {
      directionX: 0,
      directionZ: -1,
      power: 0.45,
      elevation: 0.03,
      spin: 0,
    });

    let detectedReason = 'none';
    for (let i = 0; i < 60; i++) {
      physics.step(1 / 60, (ev) => {
        if (ev.a.kind !== 'cap' || ev.b.kind !== 'cap' || ev.relativeSpeed < 0.12) return;
        const res = evaluateGaripCollision({
          capAId: ev.a.id,
          capBId: ev.b.id,
          shooterId: shooter.id,
          targetId: target.id,
          shooterHadPriorContact: false,
          inMenimpangPhase: false,
          jambanObstacleIds: obsIds,
        });
        if (res.isGarip) detectedReason = res.reason;
      });
    }

    expect(detectedReason).toBe('jamban_obstacle');
    ctrl.clearAll();
    physics.dispose();
  });

  it('resolves all 3 match win reward types (coins, secret gift box, and random cap skin)', () => {
    const rewardTypes = new Set(TOURNAMENT_STAGES.map((s) => s.rewardType));
    expect(rewardTypes.has('coins')).toBe(true);
    expect(rewardTypes.has('secret')).toBe(true);
    expect(rewardTypes.has('skin')).toBe(true);

    const prog = {
      coins: 50,
      unlockedSkins: ['vintage_cola'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 1,
      tournamentStars: {},
    };

    // 1. Coin reward grants coins cleanly
    const coinRes = resolveWinReward(prog, 'coins', 80, () => 0.5);
    expect(coinRes.rewardType).toBe('coins');
    expect(coinRes.coinsEarned).toBe(80);
    expect(coinRes.unlockedSkin).toBeUndefined();

    // 2. Skin reward unlocks a random locked skin from CAP_SKINS with 0 coins
    const skinRes = resolveWinReward(prog, 'skin', 80, () => 0.35);
    expect(skinRes.rewardType).toBe('skin');
    expect(skinRes.coinsEarned).toBe(0);
    expect(skinRes.unlockedSkin).toBeDefined();
    expect(skinRes.unlockedSkin!.id).not.toBe('vintage_cola');
    expect(prog.unlockedSkins).toContain(skinRes.unlockedSkin!.id);

    // 3. Secret gift box resolves either to coins (when rng >= 0.5) or random skin (when rng < 0.5)
    const secretCoinRes = resolveWinReward(prog, 'secret', 60, () => 0.75);
    expect(secretCoinRes.rewardType).toBe('secret');
    expect(secretCoinRes.secretOutcome).toBe('coins');
    expect(secretCoinRes.coinsEarned).toBeGreaterThan(60);

    const countBefore = prog.unlockedSkins.length;
    const secretSkinRes = resolveWinReward(prog, 'secret', 60, () => 0.25);
    expect(secretSkinRes.rewardType).toBe('secret');
    expect(secretSkinRes.secretOutcome).toBe('skin');
    expect(secretSkinRes.unlockedSkin).toBeDefined();
    expect(prog.unlockedSkins.length).toBe(countBefore + 1);
  });

  it('stacks 5 caps on the palm in MenimbangController, tosses & disperses them, and scores per caught cap', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const menimbang = new MenimbangController(scene, ctrl);
    const scoring = new ScoringManager();

    const caps = Array.from({ length: 5 }, (_, i) =>
      ctrl.spawnCap({
        role: 'target',
        label: `Ceper #${i + 1}`,
        skin: CAP_SKINS[i],
        position: [0, CAP_HEIGHT * 0.5, 0],
        surface: arena.surface,
      })
    );

    // 1. Human stationary hand test: dispersed toss should NOT allow effortless 5/5 catches without moving
    menimbang.start(caps, arena.surface, 2, false);
    expect(menimbang.stage).toBe('ready');
    expect(menimbang.totalCaps).toBe(5);
    expect(caps[0].group.position.y).toBeGreaterThan(MENIMBANG_HAND_Y);

    let seed = 0.2;
    const detRng = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    expect(menimbang.toss(detRng, 0.9)).toBe(true);
    expect(menimbang.stage).toBe('tossing');

    let snatchedCalled = false;
    for (let step = 0; step < 360 && menimbang.stage !== 'finished'; step++) {
      physics.step(1 / 60, () => {});
      const ev = menimbang.update(1 / 60, step / 60);
      if (menimbang.stage === 'capture_ready') {
        expect(menimbang.triggerTangkap()).toBe(true);
      }
      if (ev.tangkapSnatched) snatchedCalled = true;
    }
    expect(menimbang.stage).toBe('finished');
    expect(menimbang.caughtCount).toBeLessThan(5);
    if (menimbang.caughtCount > 0) {
      expect(snatchedCalled).toBe(true);
    }

    // 2. Active hand tracking (AI/bot mode): catches caps, performs Tangkap, and scores per caught cap
    menimbang.start(caps, arena.surface, 6, true);
    let caughtPoints = 0;
    let botSnatched = false;
    for (let step = 0; step < 520 && menimbang.stage !== 'finished'; step++) {
      physics.step(1 / 60, () => {});
      const res = menimbang.update(1 / 60, step / 60);
      for (let k = 0; k < res.newlyCaught.length; k++) {
        caughtPoints += scoring.awardMenimbangCap(true);
      }
      if (res.tangkapSnatched) botSnatched = true;
    }
    expect(menimbang.stage).toBe('finished');
    expect(menimbang.caughtCount).toBeGreaterThanOrEqual(1);
    expect(botSnatched).toBe(true);
    expect(caughtPoints).toBe(menimbang.caughtCount * scoring.rules.menimbangPointsPerCap);

    // Ensure caps stay underneath the closed fist throughout post-finish SCORING updates (never pop back on top of hand)
    const caughtCapGroupYs = caps.map((c) => c.group.position.y);
    for (let post = 0; post < 90; post++) {
      physics.step(1 / 60, () => {});
      menimbang.update(1 / 60, 10 + post / 60);
    }
    const maxAfterScoring = Math.max(...caps.map((c) => c.group.position.y));
    expect(maxAfterScoring).toBeLessThan(MENIMBANG_HAND_Y);
    expect(Math.max(...caughtCapGroupYs)).toBeLessThan(MENIMBANG_HAND_Y);
    expect(scoring.score).toBe(caughtPoints);

    menimbang.dispose();
    ctrl.clearAll();
    physics.dispose();
  });

  it('oscillates hand during Menimbang meter and tosses low on green zone vs high outside green zone', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const menimbang = new MenimbangController(scene, ctrl);

    const caps = Array.from({ length: 5 }, (_, i) =>
      ctrl.spawnCap({
        role: 'target',
        label: `Meter #${i + 1}`,
        skin: CAP_SKINS[i],
        position: [0, CAP_HEIGHT * 0.5, 0],
        surface: arena.surface,
      })
    );

    const makeDetRng = () => {
      let s = 17;
      return () => {
        s = (s * 9301 + 49297) % 233280;
        return s / 233280;
      };
    };

    // 1. Meter oscillates & bobs the hand up/down before stopping
    menimbang.start(caps, arena.surface, 2, false);
    expect(menimbang.beginMeter()).toBe(true);
    expect(menimbang.stage).toBe('metering');
    const minY = new Set<number>();
    for (let i = 0; i < 20; i++) {
      menimbang.update(1 / 30, i / 30);
      minY.add(Math.round(caps[0].group.position.y * 100));
    }
    expect(minY.size).toBeGreaterThan(2); // Hand & stacked caps visibly bob up and down

    // 2. Stopping in GREEN zone (0.5) gives gentle low arc
    expect(menimbang.toss(makeDetRng(), 0.5)).toBe(true);
    expect(menimbang.lastTossWasGreen).toBe(true);
    let maxLowApex = 0;
    for (let step = 0; step < 200 && menimbang.stage !== 'finished'; step++) {
      physics.step(1 / 60, () => {});
      menimbang.update(1 / 60, step / 60);
      if (caps[4].group.position.y > maxLowApex) {
        maxLowApex = caps[4].group.position.y;
      }
    }

    // 3. Stopping OUTSIDE green zone (0.95) launches significantly higher!
    menimbang.start(caps, arena.surface, 2, false);
    expect(menimbang.beginMeter()).toBe(true);
    expect(menimbang.toss(makeDetRng(), 0.95)).toBe(true);
    expect(menimbang.lastTossWasGreen).toBe(false);
    let maxHighApex = 0;
    for (let step = 0; step < 260 && menimbang.stage !== 'finished'; step++) {
      physics.step(1 / 60, () => {});
      menimbang.update(1 / 60, step / 60);
      if (caps[4].group.position.y > maxHighApex) {
        maxHighApex = caps[4].group.position.y;
      }
    }

    expect(maxHighApex).toBeGreaterThan(maxLowApex + 1.1);

    menimbang.dispose();
    ctrl.clearAll();
    physics.dispose();
  });

  it('chooses harder distant, obstructed, and Garip-risk pairs at Tahap 3+ than at Tahap 1', async () => {
    const arena = getArena('kampung');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);
    const mgr = new TargetSelectionManager();

    // Layout: left pair (-2.2, 0) & (-1.9, 0.2), middle blocker (0, 0), right cap (2.3, 0), far discard (-3, -3)
    const positions: Array<[number, number, number]> = [
      [-2.2, CAP_HEIGHT * 0.5, 0],
      [-1.9, CAP_HEIGHT * 0.5, 0.25],
      [0.0, CAP_HEIGHT * 0.5, 0.0], // straight-line obstacle between (-2.2, 0) and (2.3, 0)
      [2.3, CAP_HEIGHT * 0.5, 0.0],
      [-3.0, CAP_HEIGHT * 0.5, -3.0],
    ];
    mgr.allFiveCaps = positions.map((pos, i) =>
      ctrl.spawnCap({
        role: 'target',
        label: `Ceper #${i + 1}`,
        skin: CAP_SKINS[i],
        position: pos,
        surface: arena.surface,
      })
    );
    const discard = mgr.allFiveCaps[4];

    // Tahap 1 pairs adjacent side-by-side caps: distance between Pair 1 shooter and target is short
    const easyPairs = mgr.discardOneAndPairFour(discard, 1);
    const easyDist = Math.hypot(
      easyPairs[0].target.body.translation().x - easyPairs[0].shooter.body.translation().x,
      easyPairs[0].target.body.translation().z - easyPairs[0].shooter.body.translation().z
    );

    // Tahap 3 picks cross-arena / obstructed / high-Garip-risk pairs!
    const hardPairs = mgr.discardOneAndPairFour(discard, 3);
    const hardDist = Math.hypot(
      hardPairs[0].target.body.translation().x - hardPairs[0].shooter.body.translation().x,
      hardPairs[0].target.body.translation().z - hardPairs[0].shooter.body.translation().z
    );

    expect(hardPairs).toHaveLength(2);
    expect(hardDist).toBeGreaterThan(easyDist + 1.5);

    ctrl.clearAll();
    physics.dispose();
  });

  it('grants secret and skin rewards only on first clear of a tournament stage, then coins only on replays', () => {
    const secretStage = TOURNAMENT_STAGES.find((s) => s.rewardType === 'secret')!;
    const skinStage = TOURNAMENT_STAGES.find((s) => s.rewardType === 'skin')!;
    const prog = {
      coins: 100,
      unlockedSkins: ['vintage_cola'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: Math.max(secretStage.stage, skinStage.stage),
      tournamentStars: {} as Record<number, number>,
    };

    // First clear (0 stars recorded yet) -> eligible for secret & skin rewards
    expect(getEffectiveTournamentRewardType(secretStage, prog)).toBe('secret');
    expect(getEffectiveTournamentRewardType(skinStage, prog)).toBe('skin');
    applyTournamentResult(prog, secretStage.stage, 3);
    applyTournamentResult(prog, skinStage.stage, 2);

    // Subsequent replays (>= 1 star already earned) -> downgraded strictly to coins
    expect(getEffectiveTournamentRewardType(secretStage, prog)).toBe('coins');
    expect(getEffectiveTournamentRewardType(skinStage, prog)).toBe('coins');
    const replaySecretRes = resolveWinReward(
      prog,
      getEffectiveTournamentRewardType(secretStage, prog),
      120
    );
    expect(replaySecretRes.rewardType).toBe('coins');
    expect(replaySecretRes.coinsEarned).toBe(120);
    expect(replaySecretRes.unlockedSkin).toBeUndefined();

    const replaySkinRes = resolveWinReward(
      prog,
      getEffectiveTournamentRewardType(skinStage, prog),
      140
    );
    expect(replaySkinRes.rewardType).toBe('coins');
    expect(replaySkinRes.coinsEarned).toBe(140);
    expect(replaySkinRes.unlockedSkin).toBeUndefined();
  });

  it('enforces stage-specific tournament skin pools & secret 70/30 probabilities (Stage 3 biasa, 5 & 7 jarang 30%, 6 batik, 8 juara 24k)', () => {
    const baseProg = () => ({
      coins: 100,
      unlockedSkins: ['vintage_cola', 'classic_wave'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 8,
      tournamentStars: {} as Record<number, number>,
    });

    // Stage 3 -> only 'biasa' skin
    const st3 = getTournamentStage(3);
    const r3 = resolveWinReward(
      baseProg(),
      'skin',
      100,
      () => 0.5,
      getTournamentStageRewardOptions(st3)
    );
    expect(r3.unlockedSkin).toBeDefined();
    expect(r3.unlockedSkin!.rarity).toBe('biasa');
    expect(['kampung_sarsi', 'ais_krim_soda', 'sirap_ros']).toContain(r3.unlockedSkin!.id);

    // Stage 5 & 7 -> 70% coins (rng >= 0.3), 30% skin (rng < 0.3) restricted strictly to 'jarang'
    for (const stageNum of [5, 7]) {
      const st = getTournamentStage(stageNum);
      const opts = getTournamentStageRewardOptions(st);
      const coinOutcome = resolveWinReward(baseProg(), 'secret', 150, () => 0.35, opts);
      expect(coinOutcome.secretOutcome).toBe('coins');
      expect(coinOutcome.coinsEarned).toBeGreaterThan(150);

      const skinOutcome = resolveWinReward(baseProg(), 'secret', 150, () => 0.25, opts);
      expect(skinOutcome.secretOutcome).toBe('skin');
      expect(skinOutcome.unlockedSkin).toBeDefined();
      expect(skinOutcome.unlockedSkin!.rarity).toBe('jarang');
    }

    // Stage 6 -> guaranteed 'merdeka_batik' (Batik Warisan)
    const st6 = getTournamentStage(6);
    const r6 = resolveWinReward(
      baseProg(),
      'skin',
      200,
      () => 0.9,
      getTournamentStageRewardOptions(st6)
    );
    expect(r6.unlockedSkin?.id).toBe('merdeka_batik');

    // Stage 8 -> guaranteed 'championship_gold' (Emas Juara 24K)
    const st8 = getTournamentStage(8);
    const r8 = resolveWinReward(
      baseProg(),
      'skin',
      300,
      () => 0.1,
      getTournamentStageRewardOptions(st8)
    );
    expect(r8.unlockedSkin?.id).toBe('championship_gold');

    // Spider-Man & Avengers Epik sets each produce 5 distinct themed caps
    for (const heroId of ['spider_labah', 'avengers_wira']) {
      const set = getCollectionSetSkins(heroId);
      expect(set).toHaveLength(5);
      expect(new Set(set.map((s) => s.id)).size).toBe(5);
      expect(new Set(set.map((s) => s.textLabel)).size).toBe(5);
      expect(set[0].rarity).toBe('epik');
    }
  });

  it('keeps bottle caps inside the arenaRadius + 1m play boundary even under strong impulses', async () => {
    for (const arenaId of ['kampung', 'simen'] as const) {
      const arena = getArena(arenaId);
      const limitR = arena.arenaRadius + 1.0;
      const physics = new CeperPhysics();
      await physics.init(arena.surface, limitR);
      const cap = createPhysicsCap(
        physics,
        'player',
        0,
        CAP_HEIGHT * 0.5 + 0.005,
        0,
        arena.surface.linearDamping
      );
      const m = cap.body.mass();
      cap.body.applyImpulse({ x: 18 * m, y: 2 * m, z: -22 * m }, true);

      let maxObservedR = 0;
      for (let i = 0; i < 360; i++) {
        physics.step(1 / 60, () => {});
        const p = cap.body.translation();
        maxObservedR = Math.max(maxObservedR, Math.hypot(p.x, p.z));
      }

      expect(maxObservedR).toBeLessThanOrEqual(limitR - CAP_RADIUS + 1e-2);
      physics.dispose();
    }
  });

  it('grants coin-only 7-day daily rewards, enforces once-per-day claims, and resets missed streaks', () => {
    expect(DAILY_REWARDS).toHaveLength(7);
    expect(DAILY_REWARDS.every((r) => r.coins > 0)).toBe(true);

    const prog = {
      coins: 120,
      unlockedSkins: ['vintage_cola', 'classic_wave'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 1,
      tournamentStars: {} as Record<number, number>,
      dailyRewardStreak: 0,
      dailyRewardLastClaimDate: '',
    };

    // Fresh state -> Day 1 claimable
    const st1 = getDailyRewardState(prog, '2026-12-20');
    expect(st1.canClaimToday).toBe(true);
    expect(st1.claimableDay).toBe(1);
    expect(st1.days[0].status).toBe('claimable');
    expect(st1.days[1].status).toBe('locked');

    const c1 = claimDailyReward(prog, '2026-12-20');
    expect(c1.claimed).toBe(true);
    expect(c1.day).toBe(1);
    expect(c1.coinsEarned).toBe(DAILY_REWARDS[0].coins);
    expect(prog.coins).toBe(120 + DAILY_REWARDS[0].coins);

    // Same calendar day cannot claim twice
    const stSameDay = getDailyRewardState(prog, '2026-12-20');
    expect(stSameDay.canClaimToday).toBe(false);
    expect(stSameDay.days[0].status).toBe('claimed');
    expect(claimDailyReward(prog, '2026-12-20').claimed).toBe(false);

    // Consecutive Days 2..7
    const dates = [
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
    ];
    dates.forEach((dateKey, idx) => {
      const claim = claimDailyReward(prog, dateKey);
      expect(claim.claimed).toBe(true);
      expect(claim.day).toBe(idx + 2);
      expect(claim.coinsEarned).toBe(DAILY_REWARDS[idx + 1].coins);
    });
    expect(prog.dailyRewardStreak).toBe(7);

    // Day after Day 7 starts fresh at Day 1
    const afterCycle = getDailyRewardState(prog, '2026-12-27');
    expect(afterCycle.canClaimToday).toBe(true);
    expect(afterCycle.claimableDay).toBe(1);

    // Claiming Day 1 then skipping a day resets streak back to Day 1
    claimDailyReward(prog, '2026-12-27');
    expect(prog.dailyRewardStreak).toBe(1);
    const missedState = getDailyRewardState(prog, '2026-12-29');
    expect(missedState.claimableDay).toBe(1);
    expect(missedState.claimedCount).toBe(0);
  });

  it('hides cap rings, target beacon, and pair guide lines during replay and restores them afterward', async () => {
    const arena = getArena('simen');
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ctrl = new CeperController(scene, physics);

    const c1 = ctrl.spawnCap({
      role: 'player',
      label: 'P1',
      skin: CAP_SKINS[0],
      position: [-0.8, CAP_HEIGHT * 0.5, 0],
      surface: arena.surface,
    });
    const c2 = ctrl.spawnCap({
      role: 'target',
      label: 'T1',
      skin: CAP_SKINS[1],
      position: [0.8, CAP_HEIGHT * 0.5, 0],
      surface: arena.surface,
    });

    ctrl.setActiveShooter(c1.id);
    ctrl.setSelectedTarget(c2.id);
    ctrl.updatePairVisuals(c1, c2, null, null);
    ctrl.syncVisuals(1 / 60, 0.2, arena.surface);

    expect(c1.ringMesh.visible).toBe(true);
    expect(c2.ringMesh.visible).toBe(true);

    // Entering replay -> hide all cap shooting guides
    ctrl.setGuidesVisible(false);
    ctrl.syncVisuals(1 / 60, 0.4, arena.surface);
    expect(c1.ringMesh.visible).toBe(false);
    expect(c2.ringMesh.visible).toBe(false);

    // Exiting replay -> restore shooting guides
    ctrl.setGuidesVisible(true);
    ctrl.syncVisuals(1 / 60, 0.6, arena.surface);
    expect(c1.ringMesh.visible).toBe(true);
    expect(c2.ringMesh.visible).toBe(true);

    ctrl.clearAll();
    physics.dispose();
  });

  it('normalizes and generates valid 6-character VS Friends room codes', () => {
    expect(normalizeRoomCode(' ab-c 123 ')).toBe('ABC123');
    expect(normalizeRoomCode('kmp9999999')).toBe('KMP99999');

    const code = generateFriendRoomCode();
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
  });

  it('produces identical cap positions, skins, and target pairs on Host and Guest after pose sync + index discard', async () => {
    const arena = getArena('kampung');
    const physHost = new CeperPhysics();
    const physGuest = new CeperPhysics();
    await physHost.init(arena.surface);
    await physGuest.init(arena.surface);

    const ctrlHost = new CeperController(new THREE.Scene(), physHost);
    const ctrlGuest = new CeperController(new THREE.Scene(), physGuest);
    // Offset Guest's internal idCounter to simulate mismatched prior play history
    const dummy = ctrlGuest.spawnCap({
      role: 'target',
      label: 'Dummy',
      skin: CAP_SKINS[0],
      position: [0, 1, 0],
      surface: arena.surface,
    });
    expect(dummy).toBeDefined();
    ctrlGuest.clearAll();

    const tmHost = new TargetSelectionManager();
    const tmGuest = new TargetSelectionManager();

    tmHost.arrangeFiveCapsForRound(ctrlHost, arena, 'vintage_cola', 3);
    tmGuest.arrangeFiveCapsForRound(ctrlGuest, arena, 'vintage_cola', 3);

    // Sync Host cap poses onto Guest by index (0..4)
    tmHost.allFiveCaps.forEach((hCap, idx) => {
      const hp = hCap.body.translation();
      const hq = hCap.body.rotation();
      const gCap = tmGuest.allFiveCaps[idx];
      gCap.body.setTranslation(hp, true);
      gCap.body.setRotation(hq, true);
    });

    // Discard index 2 on both
    tmHost.discardOneAndPairFour(tmHost.allFiveCaps[2], 3);
    tmGuest.discardOneAndPairFour(tmGuest.allFiveCaps[2], 3);

    expect(tmHost.pairs).toHaveLength(2);
    expect(tmGuest.pairs).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      expect(tmGuest.pairs[i].shooter.skin.id).toBe(tmHost.pairs[i].shooter.skin.id);
      expect(tmGuest.pairs[i].target.skin.id).toBe(tmHost.pairs[i].target.skin.id);
      expect(tmGuest.pairs[i].shooter.body.translation().x).toBeCloseTo(
        tmHost.pairs[i].shooter.body.translation().x,
        4
      );
      expect(tmGuest.pairs[i].target.body.translation().z).toBeCloseTo(
        tmHost.pairs[i].target.body.translation().z,
        4
      );
    }

    ctrlHost.clearAll();
    ctrlGuest.clearAll();
    physHost.dispose();
    physGuest.dispose();
  });

  it('keeps remote viewer Menimbang caught count synced to active player (e.g. 5/5) even if remote hand lags behind', async () => {
    const arena = getArena('kampung');
    const physHost = new CeperPhysics();
    const physGuest = new CeperPhysics();
    await physHost.init(arena.surface);
    await physGuest.init(arena.surface);

    const ctrlHost = new CeperController(new THREE.Scene(), physHost);
    const ctrlGuest = new CeperController(new THREE.Scene(), physGuest);
    const mHost = new MenimbangController(new THREE.Scene(), ctrlHost);
    const mGuest = new MenimbangController(new THREE.Scene(), ctrlGuest);

    const hostCaps = Array.from({ length: 5 }, (_, i) =>
      ctrlHost.spawnCap({
        role: 'target',
        label: `H#${i + 1}`,
        skin: CAP_SKINS[i],
        position: [0, CAP_HEIGHT * 0.5, 0],
        surface: arena.surface,
      })
    );
    const guestCaps = Array.from({ length: 5 }, (_, i) =>
      ctrlGuest.spawnCap({
        role: 'target',
        label: `G#${i + 1}`,
        skin: CAP_SKINS[i],
        position: [0, CAP_HEIGHT * 0.5, 0],
        surface: arena.surface,
      })
    );

    mHost.start(hostCaps, arena.surface, 3, true, false);
    mGuest.start(guestCaps, arena.surface, 3, false, true);

    expect(mHost.beginMeter()).toBe(true);
    expect(mGuest.beginMeter()).toBe(true);
    expect(mHost.toss(() => 0.5, 0.5)).toBe(true);
    expect(mGuest.applyRemoteToss(mHost.lastTossWasGreen, mHost.exportTossParams())).toBe(true);

    // Move host hand accurately while intentionally leaving guest hand parked far away
    mGuest.setTargetHandPos(-2.0, -1.2);
    for (let step = 0; step < 300 && mHost.stage !== 'capture_ready'; step++) {
      physHost.step(1 / 60, () => {});
      physGuest.step(1 / 60, () => {});
      const evHost = mHost.update(1 / 60, step / 60);
      mGuest.update(1 / 60, step / 60);

      for (const hit of evHost.newlyCaught) {
        mGuest.applyRemoteCapOutcome(hit.index, 'caught', mHost.caughtCount, {
          caughtStackIdx: hit.caughtStackIdx,
          offsetX: hit.offsetX,
          offsetZ: hit.offsetZ,
          tiltX: hit.tiltX,
          tiltZ: hit.tiltZ,
        });
      }
      for (const miss of [...evHost.newlyDeflected, ...evHost.newlyMissed]) {
        mGuest.applyRemoteCapOutcome(miss.index, 'missed', mHost.caughtCount);
      }
    }

    expect(mHost.caughtCount).toBe(5);
    expect(mHost.stage).toBe('capture_ready');

    // Simulate guest receiving capture_ready + tangkap + finished authoritatively
    mGuest.applyRemoteCaptureReady(mHost.getCaughtCapIndices(), mHost.caughtCount);
    expect(mGuest.caughtCount).toBe(5);
    expect(mGuest.stage).toBe('capture_ready');
    expect(mGuest.triggerTangkap(true)).toBe(true);
    expect(mGuest.stage).toBe('capturing');

    mGuest.applyRemoteFinished(mHost.getCaughtCapIndices(), mHost.caughtCount);
    expect(mGuest.caughtCount).toBe(5);
    expect(mGuest.stage).toBe('finished');

    mHost.dispose();
    mGuest.dispose();
    ctrlHost.clearAll();
    ctrlGuest.clearAll();
    physHost.dispose();
    physGuest.dispose();
  });

  it('replays identical opening CAP_SCATTER cap launch positions and trajectories on Host and Guest via round_scatter params', async () => {
    const arena = getArena('kampung');
    const physHost = new CeperPhysics();
    const physGuest = new CeperPhysics();
    await physHost.init(arena.surface);
    await physGuest.init(arena.surface);

    const ctrlHost = new CeperController(new THREE.Scene(), physHost);
    const ctrlGuest = new CeperController(new THREE.Scene(), physGuest);
    const tmHost = new TargetSelectionManager();
    const tmGuest = new TargetSelectionManager();

    const hostCaps = tmHost.scatterFiveCapsForRound(ctrlHost, arena, 'vintage_cola', 3, 'auto');
    expect(tmHost.lastScatterLaunch).toHaveLength(5);

    const guestCaps = tmGuest.scatterFiveCapsFromParams(
      ctrlGuest,
      arena,
      'vintage_cola',
      tmHost.lastScatterLaunch
    );

    // Step both worlds for 30 frames (0.5s mid-air scatter) and confirm identical trajectories
    for (let f = 0; f < 30; f++) {
      physHost.step(1 / 60, () => {});
      physGuest.step(1 / 60, () => {});
    }

    for (let i = 0; i < 5; i++) {
      const hp = hostCaps[i].body.translation();
      const gp = guestCaps[i].body.translation();
      expect(gp.x).toBeCloseTo(hp.x, 3);
      expect(gp.y).toBeCloseTo(hp.y, 3);
      expect(gp.z).toBeCloseTo(hp.z, 3);
    }

    ctrlHost.clearAll();
    ctrlGuest.clearAll();
    physHost.dispose();
    physGuest.dispose();
  });

  it('gives classroom arena ("kelas") the same floor physics as Halaman Rumah Kampung ("kampung")', async () => {
    expect(ARENAS.some((a) => a.id === 'kelas')).toBe(true);
    const kampungArena = getArena('kampung');
    const kelasArena = getArena('kelas');
    expect(kelasArena.id).toBe('kelas');
    expect(kelasArena.surface.friction).toBe(kampungArena.surface.friction);
    expect(kelasArena.surface.restitution).toBe(kampungArena.surface.restitution);
    expect(kelasArena.surface.linearDamping).toBe(kampungArena.surface.linearDamping);
    expect(kelasArena.surface.angularDamping).toBe(kampungArena.surface.angularDamping);
    expect(kelasArena.surface.rollingResistance).toBe(kampungArena.surface.rollingResistance);

    const measureSlide = async (arenaId: 'kampung' | 'kelas' | 'simen') => {
      const arena = getArena(arenaId);
      const physics = new CeperPhysics();
      await physics.init(arena.surface);
      const cap = createPhysicsCap(
        physics,
        'player',
        0,
        CAP_HEIGHT * 0.5 + 0.005,
        0,
        arena.surface.linearDamping
      );
      const m = cap.body.mass();
      cap.body.applyImpulse({ x: 0, y: 0, z: -18 * m }, true);
      for (let i = 0; i < 300; i++) physics.step(1 / 60, () => {});
      const dist = Math.abs(cap.body.translation().z);
      physics.dispose();
      return dist;
    };

    const sandDist = await measureSlide('kampung');
    const kelasDist = await measureSlide('kelas');
    const simenDist = await measureSlide('simen');

    expect(kelasDist).toBeCloseTo(sandDist, 5);
    expect(simenDist).toBeGreaterThan(kelasDist);
  });

  it('provides an exclusive 5-cap Online Graffiti set not in solo shop CAP_SKINS', () => {
    expect(CAP_SKINS.some((s) => s.id === ONLINE_EXCLUSIVE_SKIN_ID)).toBe(false);
    expect(ONLINE_EXCLUSIVE_SKIN.pattern).toBe('graffiti');

    const set = getCollectionSetSkins(ONLINE_EXCLUSIVE_SKIN_ID);
    expect(set).toHaveLength(5);
    expect(new Set(set.map((s) => s.id)).size).toBe(5);
    expect(new Set(set.map((s) => s.textLabel)).size).toBe(5);
    expect(set.every((s) => s.pattern === 'graffiti')).toBe(true);
  });

  it('picks the most expensive skin between both online players cleanly from owned skins', () => {
    // Player owns cyber_kopi (18000) even if currently equipped with free vintage_cola (0)
    expect(
      getHighestValueOwnedSkinId(['vintage_cola', 'retro_oren', 'cyber_kopi'], 'vintage_cola')
    ).toBe('cyber_kopi');

    // Equal cost ties break cleanly to selectedSkinId
    expect(
      getHighestValueOwnedSkinId(['vintage_cola', 'classic_wave'], 'classic_wave')
    ).toBe('classic_wave');

    // Host has vintage_cola (0), Guest has championship_gold (10500) -> both pick championship_gold
    const hostView = pickMostExpensiveOnlineSkinId({
      role: 'host',
      localSkinId: 'vintage_cola',
      opponentSkinId: 'championship_gold',
    });
    const guestView = pickMostExpensiveOnlineSkinId({
      role: 'guest',
      localSkinId: 'championship_gold',
      opponentSkinId: 'vintage_cola',
    });
    expect(hostView).toBe('championship_gold');
    expect(guestView).toBe('championship_gold');

    // Equal cost tie (vintage_cola 0 vs classic_wave 0) deterministically resolves to Host's skin on both sides
    expect(
      pickMostExpensiveOnlineSkinId({
        role: 'host',
        localSkinId: 'vintage_cola',
        opponentSkinId: 'classic_wave',
      })
    ).toBe('vintage_cola');
    expect(
      pickMostExpensiveOnlineSkinId({
        role: 'guest',
        localSkinId: 'classic_wave',
        opponentSkinId: 'vintage_cola',
      })
    ).toBe('vintage_cola');
  });

  it('maps pointer NDC, drag deltas, and host FX coordinates accurately under auto-landscape rotation', () => {
    const mockDom = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 } as DOMRect),
    };
    // Portrait phone 390x844 rotated 90deg clockwise into 844x390 landscape:
    // Top-left of landscape sits at physical (390, 0) -> NDC (-1, +1)
    expect(mapClientPointToViewportNdc(390, 0, mockDom, true, 390, 844)).toEqual({ x: -1, y: 1 });
    // Bottom-right of landscape sits at physical (0, 844) -> NDC (+1, -1)
    expect(mapClientPointToViewportNdc(0, 844, mockDom, true, 390, 844)).toEqual({ x: 1, y: -1 });
    // Pulling backwards along landscape +Y corresponds to moving left (-X) in physical portrait
    expect(mapClientDeltaToViewport(-20, 0, true)).toEqual({ dx: 0, dy: 20 });
    expect(mapClientPointToHost(100, 300, true, 390, 1)).toEqual({ x: 300, y: 290 });
    expect(mapClientPointToHost(100, 300, true, 390, 0.5)).toEqual({ x: 600, y: 580 });
    expect(computeUiScale(1920, 1080)).toBe(1);
    expect(computeUiScale(844, 390)).toBeCloseTo(390 / 740, 4);
  });

  it('redeems each of the 3 promo codes once only and rejects reuse or invalid codes', () => {
    expect(REDEEM_CODES).toEqual({
      CEPERHEBAT26: 1000,
      HANDAL26: 500,
      CEPERSTB27: 1000,
    });

    const prog = {
      coins: 120,
      unlockedSkins: ['vintage_cola', 'classic_wave'],
      selectedSkinId: 'vintage_cola',
      wins: 0,
      menimpangCount: 0,
      bestScore: 0,
      tournamentUnlockedStage: 1,
      tournamentStars: {},
      redeemedCodes: [] as string[],
    };

    const r1 = redeemPromoCode(prog, ' ceperhebat26 ');
    expect(r1.status).toBe('success');
    expect(r1.coinsEarned).toBe(1000);
    expect(prog.coins).toBe(1120);

    // Reusing the same code must fail without awarding more coins
    const r1Again = redeemPromoCode(prog, 'CEPERHEBAT26');
    expect(r1Again.status).toBe('already_used');
    expect(prog.coins).toBe(1120);

    const r2 = redeemPromoCode(prog, 'HANDAL26');
    expect(r2.status).toBe('success');
    expect(r2.coinsEarned).toBe(500);
    expect(prog.coins).toBe(1620);

    const r3 = redeemPromoCode(prog, 'CEPERSTB27');
    expect(r3.status).toBe('success');
    expect(r3.coinsEarned).toBe(1000);
    expect(prog.coins).toBe(2620);

    const rInvalid = redeemPromoCode(prog, 'KODSALAH');
    expect(rInvalid.status).toBe('invalid');
    expect(prog.coins).toBe(2620);
  });

  it('picks random online arenas across all ARENAS cleanly for synced multiplayer matches', () => {
    const picked = new Set<string>();
    for (let i = 0; i < ARENAS.length; i++) {
      picked.add(pickRandomOnlineArenaId(() => i / ARENAS.length));
    }
    expect(picked.size).toBe(ARENAS.length);
    expect(ARENAS.some((a) => a.id === pickRandomOnlineArenaId(() => 0.9999))).toBe(true);
  });

  it('Stage 8 Boss AI uses Songket and Hand Bank shots with ~50% Garip/miss risk', async () => {
    const arena = getArena('sekolah'); // Stage 8 arena
    const physics = new CeperPhysics();
    await physics.init(arena.surface, arena.arenaRadius + 1.0);
    const scene = new THREE.Scene();
    const ceperCtrl = new CeperController(scene, physics);
    const handCtrl = new HandBarrierController(scene, physics);
    const skin = getCapSkin('championship_gold');

    const shooter = ceperCtrl.spawnCap({
      role: 'ai',
      label: 'Bos Shooter',
      skin,
      position: [-1.4, CAP_HEIGHT * 0.5 + 0.005, 1.5],
      surface: arena.surface,
    });
    const target = ceperCtrl.spawnCap({
      role: 'target',
      label: 'Sasaran',
      skin,
      position: [1.4, CAP_HEIGHT * 0.5 + 0.005, -1.2],
      surface: arena.surface,
    });
    const blocker = ceperCtrl.spawnCap({
      role: 'target',
      label: 'Penghalang',
      skin,
      position: [0.0, CAP_HEIGHT * 0.5 + 0.005, 0.15],
      surface: arena.surface,
    });

    // 1. Verify ~50% accurate vs 50% risky distribution & use of both Songket and Hand Bank
    let accurateCount = 0;
    let handBankCount = 0;
    let songketCount = 0;
    let seed = 42;
    const seededRng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let i = 0; i < 120; i++) {
      const plan = planBossStage8Turn({
        shooterPos: { x: -1.4, z: 1.5 },
        targetPos: { x: 1.4, z: -1.2 },
        otherCaps: [{ x: 0.0, z: 0.15 }],
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: handCtrl.wallThick,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: (x, z, rotY) =>
          handCtrl.validatePlacement(x, z, rotY, false, ceperCtrl.caps, arena.arenaRadius).valid,
        rng: seededRng,
      });
      if (!plan.willMissOrGarip) accurateCount++;
      if (plan.kind === 'hand_bank') handBankCount++;
      if (plan.kind === 'songket') songketCount++;
    }

    expect(accurateCount).toBeGreaterThan(40);
    expect(accurateCount).toBeLessThan(80);
    expect(handBankCount).toBeGreaterThan(15);
    expect(songketCount).toBeGreaterThan(15);

    // 2. Verify a lethal Hand Bank plan physically bounces off the Hand barrier and strikes the Target cap
    const seq = [0.72, 0.15, 0.5]; // !willMissOrGarip (>=0.5), hand_bank (<0.52), zero jitter (0.5)
    let seqIdx = 0;
    const bankPlan = planBossStage8Turn({
      shooterPos: { x: -1.4, z: 1.5 },
      targetPos: { x: 1.4, z: -1.2 },
      otherCaps: [{ x: 0.0, z: 0.15 }],
      surface: arena.surface,
      arenaRadius: arena.arenaRadius,
      handWallThick: handCtrl.wallThick,
      inMenimpangPhase: false,
      isJambanShot: false,
      validateHandPlacement: (x, z, rotY) =>
        handCtrl.validatePlacement(x, z, rotY, false, ceperCtrl.caps, arena.arenaRadius).valid,
      rng: () => seq[seqIdx++ % seq.length],
    });
    expect(bankPlan.kind).toBe('hand_bank');
    expect(bankPlan.handPlacement).toBeDefined();
    handCtrl.commitPlacement(
      bankPlan.handPlacement!.x,
      bankPlan.handPlacement!.z,
      bankPlan.handPlacement!.rotY,
      false
    );
    ceperCtrl.flickCap(shooter, bankPlan.shotParams);

    let hitHand = false;
    let hitTarget = false;
    for (let step = 0; step < 300; step++) {
      physics.step(1 / 60, (ev) => {
        if (
          (ev.a.id === shooter.id && ev.b.kind === 'hand') ||
          (ev.b.id === shooter.id && ev.a.kind === 'hand')
        ) {
          hitHand = true;
        }
        if (
          (ev.a.id === shooter.id && ev.b.id === target.id) ||
          (ev.b.id === shooter.id && ev.a.id === target.id)
        ) {
          hitTarget = true;
        }
      });
      if (hitTarget) break;
    }

    expect(hitHand).toBe(true);
    expect(hitTarget).toBe(true);
    expect(blocker.id).toBeTruthy();
  });

  it('activates Stage 8 Boss Toxic Ceper slime pools on player turn that slow caps, disturb control, and leave persistent green slime trails', async () => {
    const arena = getArena('sekolah');
    const physics = new CeperPhysics();
    await physics.init(arena.surface, arena.arenaRadius + 1.0);
    const scene = new THREE.Scene();
    const ceperCtrl = new CeperController(scene, physics);
    const skin = getCapSkin('classic_wave');

    // Control cap on clean floor vs Toxic cap sliding through green slime
    const cleanCap = ceperCtrl.spawnCap({
      role: 'player',
      label: 'Clean',
      skin,
      position: [-2.0, CAP_HEIGHT * 0.5 + 0.005, -2.5],
      surface: arena.surface,
    });
    const toxicCap = ceperCtrl.spawnCap({
      role: 'player',
      label: 'Toxic',
      skin,
      position: [-2.0, CAP_HEIGHT * 0.5 + 0.005, 0.0],
      surface: arena.surface,
    });

    const toxicCtrl = new ToxicSlimeController(scene);
    toxicCtrl.activateForPlayerTurn(
      { x: -2.0, z: 0.0 },
      { x: 2.0, z: 0.0 },
      [],
      arena.arenaRadius,
      () => 0.5
    );
    expect(toxicCtrl.isActiveForTurn()).toBe(true);
    expect(toxicCtrl.getPools().length).toBe(3);

    // Place a guaranteed direct green pool right in toxicCap's lane at x = -0.8, z = 0
    toxicCtrl.addPool(-0.8, 0.0, 0.7, false);
    const initialPools = toxicCtrl.getPools().length;

    const flick = {
      directionX: 1,
      directionZ: 0,
      power: 0.78,
      elevation: 0.04,
      spin: 0,
    };
    ceperCtrl.flickCap(cleanCap, flick);
    ceperCtrl.flickCap(toxicCap, flick);

    let enteredCount = 0;
    let sawPersistentCoat = false;
    for (let i = 0; i < 150; i++) {
      physics.step(1 / 60, () => {});
      const res = toxicCtrl.stepCaps([toxicCap], 1 / 60);
      enteredCount += res.enteredCaps.length;
      if (toxicCtrl.getCoatedRemaining(toxicCap.id) > 0) {
        sawPersistentCoat = true;
      }
    }

    const cleanDist = cleanCap.body.translation().x - -2.0;
    const toxicDist = toxicCap.body.translation().x - -2.0;
    const toxicLateralDrift = Math.abs(toxicCap.body.translation().z);
    const trailPools = toxicCtrl.getPools().filter((p) => p.isTrail);

    expect(enteredCount).toBe(1);
    expect(sawPersistentCoat).toBe(true);
    expect(toxicDist).toBeLessThan(cleanDist * 0.75); // slowed down significantly
    expect(toxicLateralDrift).toBeGreaterThan(0.01); // lost straight-line control
    expect(toxicCtrl.getPools().length).toBeGreaterThan(initialPools);
    expect(trailPools.length).toBeGreaterThan(0); // left persistent green slime trails

    toxicCtrl.clear();
    expect(toxicCtrl.isActiveForTurn()).toBe(false);
    expect(toxicCtrl.getPools().length).toBe(0);
  });

  it('Tournament Stage 6 & 7 AI uses songket/hand shots with 60% miss or Garip rate', () => {
    const arena = getArena('simen');
    let missCount = 0;
    let sawSongket = false;
    let sawHandBank = false;
    const totalTrials = 200;

    for (let i = 0; i < totalTrials; i++) {
      let rngState = 1000 + i * 97;
      const seededRng = () => {
        rngState = (rngState * 1664525 + 1013904223) >>> 0;
        return rngState / 4294967296;
      };

      const plan = planBossStage8Turn({
        shooterPos: { x: -1.4, z: 1.5 },
        targetPos: { x: 1.4, z: -1.2 },
        otherCaps: [{ x: 0.0, z: 0.15 }],
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: 0.032,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: () => true,
        rng: seededRng,
        missOrGaripChance: 0.6,
      });

      if (plan.willMissOrGarip) missCount++;
      if (plan.kind === 'songket') sawSongket = true;
      if (plan.kind === 'hand_bank') sawHandBank = true;
    }

    const missRate = missCount / totalTrials;
    expect(missRate).toBeGreaterThan(0.5);
    expect(missRate).toBeLessThan(0.72);
    expect(sawSongket).toBe(true);
    expect(sawHandBank).toBe(true);
  });

  it('Online matchmaking random bot uses Songket, Hand Bank & Hand Guard with 90% accuracy (10% miss), avoids Garip, and picks randomly from 16 distinct bots', () => {
    expect(ONLINE_CHALLENGERS.length).toBeGreaterThanOrEqual(16);
    expect(new Set(ONLINE_CHALLENGERS).size).toBe(ONLINE_CHALLENGERS.length);
    const pickedBots = new Set<string>();
    for (let i = 0; i < ONLINE_CHALLENGERS.length; i++) {
      pickedBots.add(pickRandomOnlineChallenger(() => i / ONLINE_CHALLENGERS.length));
    }
    expect(pickedBots.size).toBe(ONLINE_CHALLENGERS.length);

    expect(
      getSmartAiPlanConfig({
        mode: 'vs_online',
        activeTournamentStage: 1,
        onlineSession: { subMode: 'quick_1v1', isLiveRemote: false },
      })
    ).toEqual({ missOrGaripChance: 0.1, avoidGarip: true, useHandGuard: true });
    expect(
      getSmartAiMissChance({
        mode: 'vs_online',
        activeTournamentStage: 1,
        onlineSession: { subMode: 'quick_1v1', isLiveRemote: true },
      })
    ).toBeNull();
    expect(
      getSmartAiMissChance({
        mode: 'vs_online',
        activeTournamentStage: 1,
        onlineSession: { subMode: 'vs_friends', isLiveRemote: true },
      })
    ).toBeNull();
    expect(
      getSmartAiMissChance({
        mode: 'vs_tournament',
        activeTournamentStage: 6,
        onlineSession: null,
      })
    ).toBe(0.6);
    expect(
      getSmartAiPlanConfig({
        mode: 'vs_tournament',
        activeTournamentStage: 7,
        onlineSession: null,
      })
    ).toEqual({ missOrGaripChance: 0, avoidGarip: true, useHandGuard: true });
    expect(
      getSmartAiPlanConfig({
        mode: 'vs_tournament',
        activeTournamentStage: 8,
        onlineSession: null,
      })
    ).toEqual({ missOrGaripChance: 0, avoidGarip: true, useHandGuard: true });
    expect(
      getSmartAiMissChance({
        mode: 'vs_tournament',
        activeTournamentStage: 4,
        onlineSession: null,
      })
    ).toBeNull();
    expect(
      getSmartAiPlanConfig({
        mode: 'vs_tournament',
        activeTournamentStage: 5,
        onlineSession: null,
      })
    ).toEqual({ missOrGaripChance: 0.1, avoidGarip: true });

    const arena = getArena('kampung');
    let missCount = 0;
    let sawSongket = false;
    let sawHandBank = false;
    let sawHandGuard = false;
    const totalTrials = 300;
    const bystander = { x: 0.42, z: -0.18 };

    for (let i = 0; i < totalTrials; i++) {
      let rngState = 2027 + i * 131;
      const seededRng = () => {
        rngState = (rngState * 1664525 + 1013904223) >>> 0;
        return rngState / 4294967296;
      };

      const shooterPos = { x: -1.4, z: 1.5 };
      const plan = planBossStage8Turn({
        shooterPos,
        targetPos: { x: 1.4, z: -1.2 },
        otherCaps: i % 2 === 0 ? [bystander] : [],
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: 0.24,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: () => true,
        rng: seededRng,
        missOrGaripChance: 0.1,
        avoidGarip: true,
        useHandGuard: true,
      });

      expect(
        plan.kind === 'songket' || plan.kind === 'hand_bank' || plan.kind === 'hand_guard'
      ).toBe(true);
      if (plan.kind === 'songket') sawSongket = true;
      if (plan.kind === 'hand_bank') sawHandBank = true;
      if (plan.kind === 'hand_guard') sawHandGuard = true;
      if (plan.willMissOrGarip) {
        missCount++;
        if (i % 2 === 0) {
          const toBystander = Math.atan2(bystander.z - shooterPos.z, bystander.x - shooterPos.x);
          const shotAngle = Math.atan2(plan.shotParams.directionZ, plan.shotParams.directionX);
          const diff = Math.abs(
            Math.atan2(Math.sin(shotAngle - toBystander), Math.cos(shotAngle - toBystander))
          );
          expect(diff).toBeGreaterThan(0.08);
        }
      }
    }

    const missRate = missCount / totalTrials;
    expect(missRate).toBeGreaterThan(0.05);
    expect(missRate).toBeLessThan(0.16);
    expect(sawSongket).toBe(true);
    expect(sawHandBank).toBe(true);
    expect(sawHandGuard).toBe(true);
  });

  it('Tournament Stage 5 Genius AI uses Hand Bank & Songket shots with 10% miss rate and avoids Garip', () => {
    const arena = getArena('sekolah');
    let missCount = 0;
    let sawSongket = false;
    let sawHandBank = false;
    const totalTrials = 300;
    const bystander = { x: 0.42, z: -0.18 };

    for (let i = 0; i < totalTrials; i++) {
      let rngState = 5555 + i * 173;
      const seededRng = () => {
        rngState = (rngState * 1664525 + 1013904223) >>> 0;
        return rngState / 4294967296;
      };

      const shooterPos = { x: -1.4, z: 1.5 };
      const plan = planBossStage8Turn({
        shooterPos,
        targetPos: { x: 1.4, z: -1.2 },
        otherCaps: [bystander],
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: 0.032,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: () => true,
        rng: seededRng,
        missOrGaripChance: 0.1,
        avoidGarip: true,
      });

      expect(plan.kind === 'songket' || plan.kind === 'hand_bank').toBe(true);
      if (plan.kind === 'songket') {
        sawSongket = true;
        expect(plan.shotParams.elevation).toBeGreaterThanOrEqual(0.38);
      }
      if (plan.kind === 'hand_bank') {
        sawHandBank = true;
        expect(plan.handPlacement).toBeDefined();
      }
      if (plan.willMissOrGarip) {
        missCount++;
        // Verify Stage 5 Genius AI does not intentionally shoot toward the bystander cap
        const toBystander = Math.atan2(bystander.z - shooterPos.z, bystander.x - shooterPos.x);
        const shotAngle = Math.atan2(plan.shotParams.directionZ, plan.shotParams.directionX);
        const diff = Math.abs(Math.atan2(Math.sin(shotAngle - toBystander), Math.cos(shotAngle - toBystander)));
        expect(diff).toBeGreaterThan(0.08);
      }
    }

    const missRate = missCount / totalTrials;
    expect(missRate).toBeGreaterThan(0.05);
    expect(missRate).toBeLessThan(0.16);
    expect(sawSongket).toBe(true);
    expect(sawHandBank).toBe(true);
  });

  it('exposes GA4 Measurement ID G-E8D1ZJ7Y4S and tracks gameplay events safely', () => {
    expect(GA_MEASUREMENT_ID).toBe('G-E8D1ZJ7Y4S');
    expect(() => trackGameEvent('match_start', { mode: 'vs_online', tournament_stage: undefined })).not.toThrow();
  });

  it('Tournament Stages 7 & 8 have 100% pinpoint accuracy (0% miss, zero angular error) using Songket & target shots without Garip', () => {
    const arena = getArena('sekolah');
    const shooterPos = { x: -1.4, z: 1.5 };
    const targetPos = { x: 1.4, z: -1.2 };
    const baseAngle = Math.atan2(targetPos.z - shooterPos.z, targetPos.x - shooterPos.x);
    let sawSongket = false;
    let sawDirectOrGuard = false;

    for (let i = 0; i < 120; i++) {
      let rngState = 7788 + i * 199;
      const seededRng = () => {
        rngState = (rngState * 1664525 + 1013904223) >>> 0;
        return rngState / 4294967296;
      };

      const plan = planBossStage8Turn({
        shooterPos,
        targetPos,
        otherCaps: i % 3 === 0 ? [{ x: 0.0, z: 0.15 }] : [],
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: 0.24,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: () => true,
        rng: seededRng,
        missOrGaripChance: 0,
        avoidGarip: true,
        useHandGuard: true,
      });

      expect(plan.willMissOrGarip).toBe(false);
      if (i % 3 === 0) {
        expect(plan.kind).toBe('songket');
      }
      const shotAngle = Math.atan2(plan.shotParams.directionZ, plan.shotParams.directionX);
      const err = Math.abs(Math.atan2(Math.sin(shotAngle - baseAngle), Math.cos(shotAngle - baseAngle)));
      expect(err).toBeLessThan(1e-6);

      if (plan.kind === 'songket') sawSongket = true;
      if (plan.kind === 'direct' || plan.kind === 'hand_guard') sawDirectOrGuard = true;
    }

    expect(sawSongket).toBe(true);
    expect(sawDirectOrGuard).toBe(true);
  });

  it('includes 10 dummy online players in the live online presence count', () => {
    expect(DUMMY_ONLINE_PLAYERS).toBe(10);
    const ctrl = new OnlineMatchController();
    expect(ctrl.getOnlineUserCount()).toBe(11);
  });

  it('Tournament Stage 2 uses Hand Bank & Songket with 100% accuracy around obstacles, avoids Garip, and always tosses high in Menimbang', async () => {
    expect(
      getSmartAiPlanConfig({
        mode: 'vs_tournament',
        activeTournamentStage: 2,
        onlineSession: null,
      })
    ).toEqual({
      missOrGaripChance: 0,
      avoidGarip: true,
      useHandGuard: true,
      useHandBankWhenPinpoint: true,
    });

    const arena = getArena('kampung');
    const shooterPos = { x: -1.4, z: 1.5 };
    const targetPos = { x: 1.4, z: -1.2 };
    let sawSongket = false;
    let sawHandBank = false;

    for (let i = 0; i < 120; i++) {
      let rngState = 2222 + i * 157;
      const seededRng = () => {
        rngState = (rngState * 1664525 + 1013904223) >>> 0;
        return rngState / 4294967296;
      };

      const plan = planBossStage8Turn({
        shooterPos,
        targetPos,
        otherCaps: [{ x: 0.0, z: 0.15 }], // obstacle blocking direct floor lane
        surface: arena.surface,
        arenaRadius: arena.arenaRadius,
        handWallThick: 0.24,
        inMenimpangPhase: false,
        isJambanShot: false,
        validateHandPlacement: () => true,
        rng: seededRng,
        missOrGaripChance: 0,
        avoidGarip: true,
        useHandGuard: true,
        useHandBankWhenPinpoint: true,
      });

      expect(plan.willMissOrGarip).toBe(false);
      expect(plan.kind === 'hand_bank' || plan.kind === 'songket').toBe(true);
      if (plan.kind === 'songket') sawSongket = true;
      if (plan.kind === 'hand_bank') {
        sawHandBank = true;
        expect(plan.handPlacement).toBeDefined();
      }
    }

    expect(sawSongket).toBe(true);
    expect(sawHandBank).toBe(true);

    // Verify weak Menimbang mode always tosses high outside green zone
    const physics = new CeperPhysics();
    await physics.init(arena.surface);
    const scene = new THREE.Scene();
    const ceperCtrl = new CeperController(scene, physics);
    const menimbangCtrl = new MenimbangController(scene, ceperCtrl);
    const skin = getCapSkin('vintage_cola');
    const caps = [0, 1, 2, 3, 4].map((idx) =>
      ceperCtrl.spawnCap({
        role: 'player',
        label: `Cap ${idx}`,
        skin,
        position: [idx * 0.5, CAP_HEIGHT * 0.5 + 0.005, 0],
        surface: arena.surface,
      })
    );

    menimbangCtrl.start(caps, arena.surface, 2, true, false, true);
    for (let step = 0; step < 240 && menimbangCtrl.stage !== 'tossing' && menimbangCtrl.stage !== 'catching'; step++) {
      menimbangCtrl.update(1 / 60, step / 60);
    }
    expect(menimbangCtrl.stage === 'tossing' || menimbangCtrl.stage === 'catching').toBe(true);
    expect(menimbangCtrl.lastTossWasGreen).toBe(false);
    expect(menimbangCtrl.meterValue).toBeGreaterThanOrEqual(0.84);
    physics.dispose();
  });
});

