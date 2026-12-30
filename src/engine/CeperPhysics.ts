import type RapierNS from '@dimforge/rapier3d-compat';
import { SurfacePhysicsConfig } from '../types/game';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';

let rapierModule: typeof RapierNS | null = null;

export function getRapier(): typeof RapierNS {
  if (!rapierModule) {
    throw new Error('Rapier physics not initialized yet — call physics.init() first.');
  }
  return rapierModule;
}

export interface ColliderMetadata {
  kind: 'ground' | 'cap' | 'obstacle' | 'hand';
  id: string;
}

export interface CollisionEventInfo {
  a: ColliderMetadata;
  b: ColliderMetadata;
  relativeSpeed: number;
  point: { x: number; y: number; z: number };
}

export class CeperPhysics {
  public world!: RapierNS.World;
  private eventQueue!: RapierNS.EventQueue;
  private groundBody!: RapierNS.RigidBody;
  private groundCollider!: RapierNS.Collider;
  private colliderMap = new Map<number, ColliderMetadata>();
  private capBodies = new Map<number, RapierNS.RigidBody>();
  private accumulator = 0;
  private readonly fixedDt = 1 / 120;
  public timeScale = 1.0;
  public maxPlayRadius: number | null = null;
  private initialized = false;

  public async init(
    initialSurface: SurfacePhysicsConfig,
    playBoundaryRadius: number | null = null
  ): Promise<void> {
    this.maxPlayRadius = playBoundaryRadius;
    if (!rapierModule) {
      const mod = await import('@dimforge/rapier3d-compat');
      rapierModule = (mod.default ?? mod) as typeof RapierNS;
    }
    const RAPIER = rapierModule;
    if (!this.initialized) {
      await RAPIER.init();
      this.initialized = true;
    }

    this.world = new RAPIER.World({ x: 0, y: -38.0, z: 0 });
    this.world.lengthUnit = 0.2;
    this.world.integrationParameters.numSolverIterations = 24;
    this.world.integrationParameters.numInternalPgsIterations = 6;
    this.eventQueue = new RAPIER.EventQueue(true);

    const groundDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, -2.0, 0);
    this.groundBody = this.world.createRigidBody(groundDesc);
    const groundColDesc = RAPIER.ColliderDesc.cuboid(35, 2.0, 35)
      .setFriction(initialSurface.friction)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Max)
      .setRestitution(initialSurface.restitution)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

    this.groundCollider = this.world.createCollider(groundColDesc, this.groundBody);
    this.colliderMap.set(this.groundCollider.handle, { kind: 'ground', id: 'ground' });
  }

  public setPlayBoundaryRadius(radius: number | null): void {
    this.maxPlayRadius = radius;
  }

  public updateSurface(
    surface: SurfacePhysicsConfig,
    playBoundaryRadius?: number | null
  ): void {
    if (playBoundaryRadius !== undefined) {
      this.maxPlayRadius = playBoundaryRadius;
    }
    if (!this.groundCollider) return;
    this.groundCollider.setFriction(surface.friction);
    this.groundCollider.setRestitution(surface.restitution);
  }

  public registerCapCollider(handle: number, capId: string, body?: RapierNS.RigidBody): void {
    this.colliderMap.set(handle, { kind: 'cap', id: capId });
    if (body) {
      this.capBodies.set(handle, body);
    }
  }

  public registerHandCollider(handle: number, handId: string): void {
    this.colliderMap.set(handle, { kind: 'hand', id: handId });
  }

  public unregisterCollider(handle: number): void {
    this.colliderMap.delete(handle);
    this.capBodies.delete(handle);
  }

  /**
   * Checks genuine Rapier narrow-phase contact pair between two colliders
   * (used by MenimpangDetector to confirm physical stacking support).
   */
  public hasActiveContact(colA: RapierNS.Collider, colB: RapierNS.Collider): boolean {
    if (!this.world) return false;
    let touching = false;
    this.world.contactPair(colA, colB, (manifold) => {
      if (manifold.numContacts() > 0) {
        touching = true;
      }
    });
    return touching;
  }

  public step(dt: number, onCollision: (event: CollisionEventInfo) => void): number {
    const clampedDt = Math.min(dt, 0.05) * this.timeScale;
    this.accumulator += clampedDt;

    let substeps = 0;
    const maxSubsteps = 8;

    while (this.accumulator >= this.fixedDt && substeps < maxSubsteps) {
      this.world.timestep = this.fixedDt;
      this.world.step(this.eventQueue);
      this.enforceGroundFloor();
      this.enforcePlayBoundary();
      this.processEvents(onCollision);
      this.accumulator -= this.fixedDt;
      substeps++;
    }

    return substeps;
  }

  /**
   * Prevents thin bottle caps from ever compressing below the y=0 ground plane
   * when another cap lands heavily on top during Menimpang.
   */
  private enforceGroundFloor(): void {
    const halfH = CAP_HEIGHT * 0.5;
    for (const body of this.capBodies.values()) {
      if (!body.isEnabled()) continue;
      const pos = body.translation();
      const rot = body.rotation();
      const upY = 1 - 2 * (rot.x * rot.x + rot.z * rot.z);
      const absUp = Math.min(1, Math.abs(upY));
      const minCenterY = absUp * halfH + Math.sqrt(Math.max(0, 1 - absUp * absUp)) * CAP_RADIUS;

      if (pos.y < minCenterY - 0.001) {
        body.setTranslation({ x: pos.x, y: minCenterY, z: pos.z }, true);
        const lv = body.linvel();
        if (lv.y < 0) {
          body.setLinvel({ x: lv.x, y: 0, z: lv.z }, true);
        }
      }
    }
  }

  /**
   * Keeps every active bottle cap strictly within arenaRadius + 1m play area,
   * bouncing off the circular boundary instead of sliding or flying away.
   */
  private enforcePlayBoundary(): void {
    if (this.maxPlayRadius === null) return;
    const effectiveLimit = Math.max(1.0, this.maxPlayRadius - CAP_RADIUS);
    for (const body of this.capBodies.values()) {
      if (!body.isEnabled()) continue;
      const pos = body.translation();
      const dist = Math.hypot(pos.x, pos.z);
      if (dist <= effectiveLimit) continue;

      const nx = pos.x / dist;
      const nz = pos.z / dist;
      body.setTranslation({ x: nx * effectiveLimit, y: pos.y, z: nz * effectiveLimit }, true);

      const lv = body.linvel();
      const radialOut = lv.x * nx + lv.z * nz;
      if (radialOut > 0) {
        const tx = lv.x - nx * radialOut;
        const tz = lv.z - nz * radialOut;
        const rebound = radialOut * 0.45;
        body.setLinvel(
          {
            x: tx * 0.88 - nx * rebound,
            y: lv.y,
            z: tz * 0.88 - nz * rebound,
          },
          true
        );
        const av = body.angvel();
        body.setAngvel({ x: av.x * 0.75, y: av.y * 0.75, z: av.z * 0.75 }, true);
      }
    }
  }

  private processEvents(onCollision: (event: CollisionEventInfo) => void): void {
    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      if (!started) return;
      const metaA = this.colliderMap.get(handle1);
      const metaB = this.colliderMap.get(handle2);
      if (!metaA || !metaB) return;

      const col1 = this.world.getCollider(handle1);
      const col2 = this.world.getCollider(handle2);
      if (!col1 || !col2) return;

      const body1 = col1.parent();
      const body2 = col2.parent();
      if (!body1 || !body2) return;

      const v1 = body1.linvel();
      const v2 = body2.linvel();
      const relSpeed = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);

      const p1 = body1.translation();
      const p2 = body2.translation();
      const point =
        metaA.kind === 'ground'
          ? { x: p2.x, y: 0.02, z: p2.z }
          : metaB.kind === 'ground'
            ? { x: p1.x, y: 0.02, z: p1.z }
            : { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5, z: (p1.z + p2.z) * 0.5 };

      onCollision({
        a: metaA,
        b: metaB,
        relativeSpeed: relSpeed,
        point,
      });
    });
  }

  public dispose(): void {
    if (this.eventQueue) this.eventQueue.free();
    if (this.world) this.world.free();
    this.colliderMap.clear();
    this.capBodies.clear();
  }
}

