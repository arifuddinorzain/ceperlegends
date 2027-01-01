import * as THREE from 'three';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap } from './CeperController';
import { ParticleSystem } from './ParticleSystem';

export interface ToxicSlimePool {
  x: number;
  z: number;
  radius: number;
  isTrail: boolean;
  mesh?: THREE.Mesh;
  ringMesh?: THREE.Mesh;
  phase: number;
}

export interface ToxicStepResult {
  enteredCaps: CeperCap[];
  anySlimed: boolean;
}

function createToxicSlimeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 192;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = size / 2;
  const cy = size / 2;

  // Organic multi-lobe toxic green puddle silhouette
  ctx.beginPath();
  const lobes = 14;
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const wave =
      1 +
      0.11 * Math.sin(a * 3 + 0.4) +
      0.07 * Math.cos(a * 5 - 0.9) +
      0.04 * Math.sin(a * lobes);
    const r = size * 0.37 * wave;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const grad = ctx.createRadialGradient(cx - 10, cy - 10, 6, cx, cy, size * 0.44);
  grad.addColorStop(0, 'rgba(134, 239, 172, 0.94)');
  grad.addColorStop(0.32, 'rgba(34, 197, 94, 0.92)');
  grad.addColorStop(0.75, 'rgba(21, 128, 61, 0.88)');
  grad.addColorStop(1, 'rgba(20, 83, 45, 0.62)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(74, 222, 128, 0.78)';
  ctx.stroke();

  // Toxic green bubbles & specular highlights
  const bubbles = [
    [cx - 24, cy - 16, 11],
    [cx + 22, cy - 22, 8],
    [cx + 16, cy + 20, 12],
    [cx - 18, cy + 24, 7],
    [cx + 4, cy - 4, 6],
    [cx - 34, cy + 4, 5],
  ];
  for (const [bx, by, br] of bubbles) {
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(187, 247, 208, 0.55)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(22, 163, 74, 0.65)';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(bx - br * 0.3, by - br * 0.3, br * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(240, 253, 244, 0.88)';
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Stage 8 Boss ("Raja Ceper Nusantara") Area Effect:
 * Activates Toxic Ceper on the human player's turn, creating glowing green slime pools
 * that slow caps down, induce loss of control, coat caps with persistent residue,
 * and leave behind slimy green trails across the arena.
 */
export class ToxicSlimeController {
  private scene: THREE.Scene | null;
  private group = new THREE.Group();
  private sharedTexture: THREE.CanvasTexture | null = null;
  private sharedGeo = new THREE.PlaneGeometry(1, 1);
  private sharedRingGeo = new THREE.RingGeometry(0.45, 0.5, 28);
  private pools: ToxicSlimePool[] = [];
  private coatedTimers = new Map<string, number>();
  private lastTrailPos = new Map<string, { x: number; z: number }>();
  private notifiedCapsThisTurn = new Set<string>();
  private active = false;
  private elapsed = 0;

  private readonly maxTrailPools = 28;
  private readonly persistDuration = 2.8;

  constructor(scene: THREE.Scene | null) {
    this.scene = scene;
    this.sharedGeo.rotateX(-Math.PI / 2);
    this.sharedRingGeo.rotateX(-Math.PI / 2);
    if (this.scene) {
      this.scene.add(this.group);
    }
  }

  public isActiveForTurn(): boolean {
    return this.active;
  }

  public getPools(): readonly ToxicSlimePool[] {
    return this.pools;
  }

  public getCoatedRemaining(capId: string): number {
    return this.coatedTimers.get(capId) ?? 0;
  }

  public activateForPlayerTurn(
    shooterPos: { x: number; z: number },
    targetPos: { x: number; z: number },
    otherCaps: Array<{ x: number; z: number }>,
    arenaRadius: number,
    rng: () => number = Math.random
  ): void {
    this.clear();
    this.active = true;

    const dx = targetPos.x - shooterPos.x;
    const dz = targetPos.z - shooterPos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const ux = dx / dist;
    const uz = dz / dist;
    const nx = -uz;
    const nz = ux;
    const maxR = arenaRadius * 0.78;

    const clampInside = (x: number, z: number): { x: number; z: number } => {
      const r = Math.hypot(x, z);
      if (r <= maxR) return { x, z };
      return { x: (x / r) * maxR, z: (z / r) * maxR };
    };

    const avoidDirectOverlapWithShooter = (x: number, z: number, radius: number): { x: number; z: number } => {
      const d = Math.hypot(x - shooterPos.x, z - shooterPos.z);
      const minD = radius + CAP_RADIUS * 1.45;
      if (d < minD) {
        const pushAngle = d > 0.05 ? Math.atan2(z - shooterPos.z, x - shooterPos.x) : Math.atan2(uz, ux);
        return clampInside(
          shooterPos.x + Math.cos(pushAngle) * minD,
          shooterPos.z + Math.sin(pushAngle) * minD
        );
      }
      return { x, z };
    };

    // 1. Primary toxic pool along/near the player's shooting lane
    const sideSign = rng() < 0.5 ? 1 : -1;
    const laneOffset = sideSign * (0.12 + rng() * 0.22);
    const p1Raw = clampInside(
      shooterPos.x + dx * 0.46 + nx * laneOffset,
      shooterPos.z + dz * 0.46 + nz * laneOffset
    );
    const p1 = avoidDirectOverlapWithShooter(p1Raw.x, p1Raw.z, 0.72);
    this.addPool(p1.x, p1.z, 0.72, false);

    // 2. Flanking pool guarding approach toward the target
    const p2Raw = clampInside(
      targetPos.x - ux * 0.85 - nx * sideSign * (0.48 + rng() * 0.22),
      targetPos.z - uz * 0.85 - nz * sideSign * (0.48 + rng() * 0.22)
    );
    const p2 = avoidDirectOverlapWithShooter(p2Raw.x, p2Raw.z, 0.62);
    this.addPool(p2.x, p2.z, 0.62, false);

    // 3. Third toxic pool near another cap or center-flank hazard
    const anchor = otherCaps[0] ?? {
      x: shooterPos.x + dx * 0.72 + nx * sideSign * 0.65,
      z: shooterPos.z + dz * 0.72 + nz * sideSign * 0.65,
    };
    const p3Raw = clampInside(
      anchor.x + nx * sideSign * 0.25,
      anchor.z + nz * sideSign * 0.25
    );
    const p3 = avoidDirectOverlapWithShooter(p3Raw.x, p3Raw.z, 0.58);
    this.addPool(p3.x, p3.z, 0.58, false);
  }

  public addPool(x: number, z: number, radius: number, isTrail: boolean): ToxicSlimePool {
    if (isTrail) {
      const trailPools = this.pools.filter((p) => p.isTrail);
      if (trailPools.length >= this.maxTrailPools) {
        const oldest = trailPools[0];
        this.removePool(oldest);
      }
    }

    const pool: ToxicSlimePool = {
      x,
      z,
      radius,
      isTrail,
      phase: Math.random() * Math.PI * 2,
    };

    if (this.scene && typeof document !== 'undefined') {
      if (!this.sharedTexture) {
        this.sharedTexture = createToxicSlimeTexture();
      }
      const mat = new THREE.MeshBasicMaterial({
        map: this.sharedTexture ?? undefined,
        color: isTrail ? 0x4ade80 : 0xffffff,
        transparent: true,
        opacity: isTrail ? 0.78 : 0.92,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(this.sharedGeo, mat);
      const scale = radius * 2.2;
      mesh.scale.set(scale, 1, scale);
      mesh.position.set(x, isTrail ? 0.009 : 0.011, z);
      mesh.rotation.y = Math.random() * Math.PI * 2;
      this.group.add(mesh);
      pool.mesh = mesh;

      if (!isTrail) {
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x4ade80,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ring = new THREE.Mesh(this.sharedRingGeo, ringMat);
        ring.scale.set(radius * 2.0, 1, radius * 2.0);
        ring.position.set(x, 0.012, z);
        this.group.add(ring);
        pool.ringMesh = ring;
      }
    }

    this.pools.push(pool);
    return pool;
  }

  private removePool(pool: ToxicSlimePool): void {
    const idx = this.pools.indexOf(pool);
    if (idx >= 0) this.pools.splice(idx, 1);
    if (pool.mesh) {
      this.group.remove(pool.mesh);
      (pool.mesh.material as THREE.Material).dispose();
    }
    if (pool.ringMesh) {
      this.group.remove(pool.ringMesh);
      (pool.ringMesh.material as THREE.Material).dispose();
    }
  }

  public updateVisuals(dt: number): void {
    if (!this.active) return;
    this.elapsed += dt;
    for (const pool of this.pools) {
      if (pool.mesh) {
        const baseScale = pool.radius * 2.2;
        const pulse = 1 + Math.sin(this.elapsed * 3.8 + pool.phase) * (pool.isTrail ? 0.025 : 0.045);
        pool.mesh.scale.set(baseScale * pulse, 1, baseScale * pulse);
      }
      if (pool.ringMesh) {
        const ringScale = pool.radius * (1.96 + Math.sin(this.elapsed * 4.2 + pool.phase) * 0.12);
        pool.ringMesh.scale.set(ringScale, 1, ringScale);
        const mat = pool.ringMesh.material as THREE.MeshBasicMaterial;
        mat.opacity = 0.28 + 0.18 * (0.5 + 0.5 * Math.sin(this.elapsed * 5 + pool.phase));
      }
    }
  }

  /**
   * Applies sticky green slime drag, loss of trajectory control, persistent coating,
   * and continuous green slime trails while caps slide on the arena.
   */
  public stepCaps(
    caps: CeperCap[],
    dt: number,
    particles?: ParticleSystem
  ): ToxicStepResult {
    const enteredCaps: CeperCap[] = [];
    let anySlimed = false;
    if (!this.active || dt <= 0) {
      return { enteredCaps, anySlimed };
    }

    this.elapsed += dt;

    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i];
      if (cap.stored || cap.discarded) continue;
      const pos = cap.body.translation();
      const isGrounded = pos.y <= CAP_HEIGHT * 2.5;

      const insidePool =
        isGrounded &&
        this.pools.some(
          (pool) => Math.hypot(pos.x - pool.x, pos.z - pool.z) <= pool.radius * 0.96 + CAP_RADIUS * 0.35
        );

      if (insidePool) {
        this.coatedTimers.set(cap.id, this.persistDuration);
        if (!this.notifiedCapsThisTurn.has(cap.id)) {
          this.notifiedCapsThisTurn.add(cap.id);
          enteredCaps.push(cap);
          particles?.emitBurst(pos, 10, 0x4ade80, 2.8, 0.42);
        }
      }

      const remaining = this.coatedTimers.get(cap.id) ?? 0;
      if (remaining <= 0) continue;
      anySlimed = true;

      if (!insidePool) {
        const nextRemaining = Math.max(0, remaining - dt);
        if (nextRemaining <= 0) {
          this.coatedTimers.delete(cap.id);
          this.lastTrailPos.delete(cap.id);
        } else {
          this.coatedTimers.set(cap.id, nextRemaining);
        }
      }

      if (!isGrounded) continue;

      const lv = cap.body.linvel();
      const horizSpeed = Math.hypot(lv.x, lv.z);
      if (horizSpeed > 0.08) {
        // 1. Slow & rough viscous drag (lambat dan kesat)
        const dragRate = insidePool ? 7.0 : 2.6;
        const damp = Math.exp(-dragRate * dt);

        // 2. Loss of control (hilang kawalan): chaotic lateral drift & yaw wobble
        const ux = lv.x / horizSpeed;
        const uz = lv.z / horizSpeed;
        const perpX = -uz;
        const perpZ = ux;
        const wobbleStrength = (insidePool ? 4.2 : 2.1) * Math.min(1.3, horizSpeed * 0.35);
        const wobble = Math.sin(this.elapsed * 12.5 + i * 2.17) * wobbleStrength * dt;

        cap.body.setLinvel(
          {
            x: lv.x * damp + perpX * wobble,
            y: lv.y,
            z: lv.z * damp + perpZ * wobble,
          },
          true
        );

        const av = cap.body.angvel();
        cap.body.setAngvel(
          {
            x: av.x * damp,
            y: av.y * damp + Math.cos(this.elapsed * 14 + i) * 3.2 * dt,
            z: av.z * damp,
          },
          true
        );

        // 3. Continuous green slime trail dropped as coated cap moves
        const prevTrail = this.lastTrailPos.get(cap.id);
        const movedSinceTrail = prevTrail
          ? Math.hypot(pos.x - prevTrail.x, pos.z - prevTrail.z)
          : Infinity;
        if (movedSinceTrail >= 0.28) {
          this.lastTrailPos.set(cap.id, { x: pos.x, z: pos.z });
          this.addPool(pos.x, pos.z, 0.28, true);
          particles?.emitBurst(pos, 3, 0x22c55e, 1.7, 0.32);
        }
      }
    }

    return { enteredCaps, anySlimed };
  }

  public clear(): void {
    this.active = false;
    this.elapsed = 0;
    this.coatedTimers.clear();
    this.lastTrailPos.clear();
    this.notifiedCapsThisTurn.clear();
    for (const pool of [...this.pools]) {
      this.removePool(pool);
    }
    this.pools = [];
  }

  public dispose(): void {
    this.clear();
    this.sharedGeo.dispose();
    this.sharedRingGeo.dispose();
    this.sharedTexture?.dispose();
    this.sharedTexture = null;
    if (this.scene) {
      this.scene.remove(this.group);
    }
  }
}

