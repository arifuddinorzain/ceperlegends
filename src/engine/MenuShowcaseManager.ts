import * as THREE from 'three';
import { SurfacePhysicsConfig } from '../types/game';
import { getCapSkin } from '../data/caps';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap, CeperController } from './CeperController';
import { HandBarrierController } from './HandBarrierController';
import { CameraController } from './CameraController';

export type ShowcaseSceneKind =
  | 'jamban'
  | 'shoot_pair'
  | 'hand_bank'
  | 'menimpang'
  | 'scatter';

interface ShowcaseSceneMeta {
  kind: ShowcaseSceneKind;
  duration: number;
  shotTime: number;
}

const SCENES: ShowcaseSceneMeta[] = [
  { kind: 'jamban', duration: 5.4, shotTime: 1.65 },
  { kind: 'shoot_pair', duration: 4.8, shotTime: 1.15 },
  { kind: 'hand_bank', duration: 5.0, shotTime: 1.15 },
  { kind: 'menimpang', duration: 5.2, shotTime: 1.05 },
  { kind: 'scatter', duration: 4.4, shotTime: 0 },
];

/**
 * Choreographs a single 5-cap Ceper showcase in the Main Menu background,
 * cycling through authentic traditional states (Jamban, target shooting, Hand bank shot,
 * Menimpang stack, and initial scatter) paired with dynamic cinematic camera angles.
 */
export class MenuShowcaseManager {
  private ceperCtrl: CeperController;
  private handCtrl: HandBarrierController;
  private cameraCtrl: CameraController;

  private caps: CeperCap[] = [];
  private sceneIndex = 0;
  private sceneTimer = 0;
  private shotFired = false;

  private activeSurface: SurfacePhysicsConfig | null = null;
  private arenaRadius = 5.8;

  constructor(
    ceperCtrl: CeperController,
    handCtrl: HandBarrierController,
    cameraCtrl: CameraController
  ) {
    this.ceperCtrl = ceperCtrl;
    this.handCtrl = handCtrl;
    this.cameraCtrl = cameraCtrl;
  }

  public setup(surface: SurfacePhysicsConfig, arenaRadius = 5.8): void {
    this.reset();
    this.activeSurface = surface;
    this.arenaRadius = arenaRadius;

    this.ceperCtrl.clearAll();
    this.handCtrl.clearHand();

    const skins = [
      'classic_wave',
      'vintage_cola',
      'championship_gold',
      'jade_dragon',
      'kampung_sarsi',
    ];

    this.caps = skins.map((skinId, i) =>
      this.ceperCtrl.spawnCap({
        role: i === 0 ? 'player' : 'target',
        label: `Ceper #${i + 1}`,
        skin: getCapSkin(skinId),
        position: [0, CAP_HEIGHT * 0.5 + 0.01, 0],
        surface,
      })
    );

    this.enterScene(0);
    this.updateCameraPose();
  }

  public reset(): void {
    this.caps = [];
    this.sceneIndex = 0;
    this.sceneTimer = 0;
    this.shotFired = false;
    this.ceperCtrl.setSelectedTarget(null);
    this.ceperCtrl.setActiveShooter(null);
    this.ceperCtrl.updatePairVisuals(null, null, null, null);
  }

  public getCurrentScene(): ShowcaseSceneKind {
    return SCENES[this.sceneIndex].kind;
  }

  public update(dt: number, surface: SurfacePhysicsConfig): void {
    this.activeSurface = surface;
    if (this.caps.length < 5) return;

    const meta = SCENES[this.sceneIndex];
    this.sceneTimer += dt;

    if (!this.shotFired && meta.shotTime > 0 && this.sceneTimer >= meta.shotTime) {
      this.shotFired = true;
      this.fireSceneAction(meta.kind);
    }

    // Clear pulsing guide rings smoothly after impact
    if (meta.shotTime > 0 && this.sceneTimer >= meta.shotTime + 1.05) {
      this.ceperCtrl.setSelectedTarget(null);
      this.ceperCtrl.setActiveShooter(null);
      this.ceperCtrl.updatePairVisuals(null, null, null, null);
    }

    this.updateCameraPose();
    this.containInsideArena();

    if (this.sceneTimer >= meta.duration) {
      const next = (this.sceneIndex + 1) % SCENES.length;
      this.enterScene(next);
    }
  }

  private enterScene(index: number): void {
    this.sceneIndex = index;
    this.sceneTimer = 0;
    this.shotFired = false;
    this.handCtrl.clearHand();

    const kind = SCENES[index].kind;
    const baseY = CAP_HEIGHT * 0.5 + 0.006;

    if (kind === 'jamban') {
      const bridgeY = baseY + CAP_HEIGHT + 0.01;
      const baseOffset = CAP_RADIUS * 1.08;
      this.placeAllCaps([
        [0, baseY, 1.78],           // Front shooter
        [-baseOffset, baseY, 0],    // Middle left base
        [baseOffset, baseY, 0],     // Middle right base
        [0, bridgeY, 0],            // Stacked bridge cap on top
        [0, baseY, -1.58],          // Back target
      ]);
      this.caps[1].completed = true;
      this.caps[2].completed = true;
      this.caps[3].completed = true;
      this.highlightPair(this.caps[0], this.caps[4], false);
    } else if (kind === 'shoot_pair') {
      this.placeAllCaps([
        [-0.9, baseY, 1.45],
        [0.22, baseY, -0.15],
        [0.84, baseY, -0.82],
        [-1.38, baseY, -0.68],
        [1.25, baseY, 0.85],
      ]);
      this.highlightPair(this.caps[0], this.caps[1], false);
    } else if (kind === 'hand_bank') {
      this.placeAllCaps([
        [-0.55, baseY, 1.05],
        [-0.55, baseY, -1.05],
        [-1.58, baseY, 0.25],
        [-1.48, baseY, -1.15],
        [0.22, baseY, -1.58],
      ]);
      this.handCtrl.commitPlacement(1.18, 0.0, 0, false);
      this.highlightPair(this.caps[0], this.caps[1], false);
    } else if (kind === 'menimpang') {
      this.placeAllCaps([
        [-0.78, baseY, 1.05],
        [0.58, baseY, -0.45],
        [-1.38, baseY, -0.62],
        [1.48, baseY, 0.72],
        [-0.15, baseY, -1.58],
      ]);
      this.highlightPair(this.caps[0], this.caps[1], true);
    } else {
      // 'scatter': Toss all 5 caps into mid-air with lively spin
      this.placeAllCaps([
        [-0.35, 1.55, 0.28],
        [0.42, 1.95, -0.22],
        [-0.12, 2.25, -0.42],
        [0.28, 1.75, 0.48],
        [-0.48, 2.1, -0.05],
      ]);
      this.ceperCtrl.setSelectedTarget(null);
      this.ceperCtrl.setActiveShooter(null);
      this.ceperCtrl.updatePairVisuals(null, null, null, null);
      this.shotFired = true;
      this.tossScatterCaps();
    }
  }

  private placeAllCaps(positions: Array<[number, number, number]>): void {
    for (let i = 0; i < 5; i++) {
      const cap = this.caps[i];
      if (!cap || !positions[i]) continue;
      cap.completed = false;
      this.ceperCtrl.setCapStored(cap, false);
      this.ceperCtrl.resetCapTransform(cap, positions[i]);
    }
  }

  private highlightPair(shooter: CeperCap, target: CeperCap, isMenimpang: boolean): void {
    this.ceperCtrl.setActiveShooter(shooter.id);
    this.ceperCtrl.setSelectedTarget(target.id, isMenimpang);
    this.ceperCtrl.updatePairVisuals(shooter, target, null, null);
  }

  private fireSceneAction(kind: ShowcaseSceneKind): void {
    const shooter = this.caps[0];
    const target = this.caps[1];
    if (!shooter) return;

    const sp = shooter.body.translation();

    if (kind === 'jamban') {
      const back = this.caps[4];
      const tp = back.body.translation();
      const dx = tp.x - sp.x;
      const dz = tp.z - sp.z;
      const dist = Math.hypot(dx, dz) || 1;
      this.ceperCtrl.flickCap(shooter, {
        directionX: dx / dist,
        directionZ: dz / dist,
        power: 0.36,
        elevation: (17 * Math.PI) / 180,
        spin: 0.14,
      });
    } else if (kind === 'shoot_pair' && target) {
      const tp = target.body.translation();
      const angle = Math.atan2(tp.z - sp.z, tp.x - sp.x) + 0.03;
      this.ceperCtrl.flickCap(shooter, {
        directionX: Math.cos(angle),
        directionZ: Math.sin(angle),
        power: 0.38,
        elevation: 0.04,
        spin: 0.15,
      });
    } else if (kind === 'hand_bank') {
      const bounceX = 0.64;
      const bounceZ = 0.0;
      const dx = bounceX - sp.x;
      const dz = bounceZ - sp.z;
      const dist = Math.hypot(dx, dz) || 1;
      this.ceperCtrl.flickCap(shooter, {
        directionX: dx / dist,
        directionZ: dz / dist,
        power: 0.42,
        elevation: 0.04,
        spin: -0.25,
      });
    } else if (kind === 'menimpang' && target) {
      const tp = target.body.translation();
      const dx = tp.x - sp.x;
      const dz = tp.z - sp.z;
      const dist = Math.hypot(dx, dz) || 0.5;
      const elevation = (43 * Math.PI) / 180;
      const dampingComp = 1 + (this.activeSurface?.linearDamping ?? 0.88) * 0.11;
      const idealV = Math.sqrt((dist * 38.0) / Math.sin(2 * elevation)) * dampingComp;
      const power = THREE.MathUtils.clamp((idealV - 3.8) / 27.2, 0.12, 0.55);
      this.ceperCtrl.flickCap(shooter, {
        directionX: dx / dist,
        directionZ: dz / dist,
        power,
        elevation,
        spin: 0.1,
      });
    }
  }

  private updateCameraPose(): void {
    const meta = SCENES[this.sceneIndex];
    const t = this.sceneTimer;

    if (meta.kind === 'jamban') {
      if (t < meta.shotTime) {
        // Low hero sweep beside Jamban pyramid to show stacked bridge caps clearly
        const u = t / meta.shotTime;
        this.cameraCtrl.setMenuShot(
          0,
          0.22,
          THREE.MathUtils.lerp(0.15, 0.0, u),
          THREE.MathUtils.lerp(0.95, 0.32, u),
          THREE.MathUtils.lerp(4.2, 4.6, u),
          THREE.MathUtils.lerp(1.42, 1.85, u)
        );
      } else {
        // Dynamic sweep & pullback watching the Jamban shot smash through
        const u = Math.min(1, (t - meta.shotTime) / (meta.duration - meta.shotTime));
        this.cameraCtrl.setMenuShot(
          0,
          0.16,
          THREE.MathUtils.lerp(0.0, -0.4, u),
          THREE.MathUtils.lerp(0.32, -0.58, u),
          THREE.MathUtils.lerp(4.6, 5.65, u),
          THREE.MathUtils.lerp(1.85, 2.75, u)
        );
      }
    } else if (meta.kind === 'shoot_pair') {
      if (t < meta.shotTime) {
        // Tight over-the-shoulder aim behind the cyan shooter cap
        const u = t / meta.shotTime;
        this.cameraCtrl.setMenuShot(
          -0.25,
          0.16,
          0.45,
          THREE.MathUtils.lerp(-0.48, -0.64, u),
          THREE.MathUtils.lerp(3.9, 3.65, u),
          THREE.MathUtils.lerp(1.45, 1.25, u)
        );
      } else {
        // Wide side-tracking reveal of the Garip double collision
        const u = Math.min(1, (t - meta.shotTime) / (meta.duration - meta.shotTime));
        this.cameraCtrl.setMenuShot(
          THREE.MathUtils.lerp(-0.1, 0.35, u),
          0.15,
          THREE.MathUtils.lerp(0.2, -0.35, u),
          THREE.MathUtils.lerp(-0.64, -1.38, u),
          THREE.MathUtils.lerp(3.7, 5.3, u),
          THREE.MathUtils.lerp(1.3, 2.5, u)
        );
      }
    } else if (meta.kind === 'hand_bank') {
      if (t < meta.shotTime) {
        // Angled side-corridor view showcasing the upright palm wall & target lane
        const u = t / meta.shotTime;
        this.cameraCtrl.setMenuShot(
          0.2,
          0.26,
          0.0,
          THREE.MathUtils.lerp(-0.78, -0.45, u),
          THREE.MathUtils.lerp(5.5, 5.2, u),
          THREE.MathUtils.lerp(2.3, 2.05, u)
        );
      } else {
        // Swing smoothly toward front-side angle as the cap rebounds off the palm
        const u = Math.min(1, (t - meta.shotTime) / (meta.duration - meta.shotTime));
        this.cameraCtrl.setMenuShot(
          THREE.MathUtils.lerp(0.2, -0.25, u),
          0.2,
          THREE.MathUtils.lerp(0.0, -0.45, u),
          THREE.MathUtils.lerp(-0.45, 0.32, u),
          THREE.MathUtils.lerp(5.2, 5.8, u),
          THREE.MathUtils.lerp(2.05, 2.85, u)
        );
      }
    } else if (meta.kind === 'menimpang') {
      if (t < meta.shotTime + 0.85) {
        // Low side-profile framing the parabolic height of the Lambung flight
        const u = t / (meta.shotTime + 0.85);
        this.cameraCtrl.setMenuShot(
          THREE.MathUtils.lerp(-0.2, 0.58, u),
          THREE.MathUtils.lerp(0.2, 0.25, u),
          THREE.MathUtils.lerp(0.35, -0.45, u),
          THREE.MathUtils.lerp(-0.72, -0.35, u),
          THREE.MathUtils.lerp(4.7, 3.6, u),
          THREE.MathUtils.lerp(1.48, 1.32, u)
        );
      } else {
        // Intimate Menimpang low-angle close-up orbit around stacked caps
        const u = Math.min(1, (t - meta.shotTime - 0.85) / (meta.duration - meta.shotTime - 0.85));
        this.cameraCtrl.setMenuShot(
          0.58,
          0.18,
          -0.45,
          THREE.MathUtils.lerp(-0.35, 1.25, u),
          2.9,
          1.05
        );
      }
    } else {
      // 'scatter': Dramatic aerial top-down swoosh descending to ground level
      const u = Math.min(1, t / meta.duration);
      this.cameraCtrl.setMenuShot(
        0,
        0.18,
        0,
        THREE.MathUtils.lerp(0.2, 1.28, u),
        THREE.MathUtils.lerp(6.4, 5.1, u),
        THREE.MathUtils.lerp(4.3, 2.05, u)
      );
    }
  }

  private tossScatterCaps(): void {
    this.caps.forEach((cap, idx) => {
      cap.body.wakeUp();
      const angle = (idx / 5) * Math.PI * 2 + 0.45;
      const horiz = 1.65 + (idx % 2) * 0.75;
      cap.body.setLinvel(
        {
          x: Math.cos(angle) * horiz,
          y: 3.4 + (idx % 3) * 0.65,
          z: Math.sin(angle) * horiz,
        },
        true
      );
      cap.body.setAngvel(
        {
          x: (idx % 2 === 0 ? 1 : -1) * 7.5,
          y: 9.0 - idx * 3.2,
          z: (idx % 3 === 0 ? -1 : 1) * 6.5,
        },
        true
      );
    });
  }

  private containInsideArena(): void {
    const containR = this.arenaRadius * 0.8;
    for (const cap of this.caps) {
      if (cap.stored || cap.discarded) continue;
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
              x: lv.x - nx * radialOut * 1.55,
              y: lv.y,
              z: lv.z - nz * radialOut * 1.55,
            },
            true
          );
        }
      }
    }
  }
}
