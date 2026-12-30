import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { CapRole, CapSkinDefinition, FlickParameters, SurfacePhysicsConfig } from '../types/game';
import { CAP_HEIGHT, CAP_RADIUS, createBottleCapGeometry } from './BottleCapGeometry';
import { getCapTextures } from './ProceduralTextures';
import { CeperPhysics, getRapier } from './CeperPhysics';
import { createDarkFlameAura, DarkFlameAura } from './DarkFlameEffect';

export interface CeperCap {
  id: string;
  label: string;
  role: CapRole;
  skin: CapSkinDefinition;
  group: THREE.Group;
  shellMesh: THREE.Mesh;
  linerMesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
  shadowDisc: THREE.Mesh;
  darkFlameAura?: DarkFlameAura;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  completed: boolean;
  stored: boolean;
  discarded: boolean;
  settledTimer: number;
}

export class CeperController {
  private scene: THREE.Scene;
  private physics: CeperPhysics;
  private sharedGeo: { shell: THREE.BufferGeometry; liner: THREE.BufferGeometry };
  private sharedRingGeo: THREE.RingGeometry;
  private sharedShadowGeo: THREE.CircleGeometry;

  // Floating animated beacon above the active target cap
  private beaconGroup: THREE.Group;
  private beaconDiamond: THREE.Mesh;
  private beaconRing: THREE.Mesh;
  private pairLine: THREE.Line;
  private secondaryPairLine: THREE.Line;

  public caps: CeperCap[] = [];
  private selectedTargetId: string | null = null;
  private activeShooterId: string | null = null;
  private menimpangTargetId: string | null = null;
  private hoveredCapId: string | null = null;
  private guidesVisible = true;
  private hasPrimaryPairLine = false;
  private hasSecondaryPairLine = false;
  private idCounter = 0;

  public peakLinearSpeed = 0;
  public peakSpinRpm = 0;

  constructor(scene: THREE.Scene, physics: CeperPhysics) {
    this.scene = scene;
    this.physics = physics;
    this.sharedGeo = createBottleCapGeometry();
    this.sharedRingGeo = new THREE.RingGeometry(CAP_RADIUS * 1.18, CAP_RADIUS * 1.44, 44);
    this.sharedRingGeo.rotateX(-Math.PI / 2);

    this.sharedShadowGeo = new THREE.CircleGeometry(CAP_RADIUS * 1.05, 24);
    this.sharedShadowGeo.rotateX(-Math.PI / 2);

    // Floating Target Beacon
    this.beaconGroup = new THREE.Group();
    const diamondGeo = new THREE.OctahedronGeometry(0.14, 0);
    const diamondMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.9,
      metalness: 0.4,
      roughness: 0.2,
    });
    this.beaconDiamond = new THREE.Mesh(diamondGeo, diamondMat);
    this.beaconDiamond.position.y = 0.56;

    const bRingGeo = new THREE.RingGeometry(CAP_RADIUS * 1.48, CAP_RADIUS * 1.72, 48);
    bRingGeo.rotateX(-Math.PI / 2);
    const bRingMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconRing = new THREE.Mesh(bRingGeo, bRingMat);
    this.beaconRing.position.y = 0.018;

    this.beaconGroup.add(this.beaconDiamond, this.beaconRing);
    this.beaconGroup.visible = false;
    this.scene.add(this.beaconGroup);

    const makePairLine = (color: number, opacity: number) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        new THREE.Vector3(),
      ]);
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
      });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      this.scene.add(line);
      return line;
    };
    this.pairLine = makePairLine(0x22d3ee, 0.72);
    this.secondaryPairLine = makePairLine(0x94a3b8, 0.35);
  }

  public spawnCap(options: {
    role: CapRole;
    label: string;
    skin: CapSkinDefinition;
    position: [number, number, number];
    surface: SurfacePhysicsConfig;
  }): CeperCap {
    const id = `ceper_${++this.idCounter}`;
    const textures = getCapTextures(options.skin);

    const shellMat = new THREE.MeshStandardMaterial({
      map: textures.map,
      roughnessMap: textures.roughnessMap,
      metalnessMap: textures.metalnessMap,
      bumpMap: textures.bumpMap,
      bumpScale: 0.012,
      roughness: 1.0,
      metalness: 1.0,
      envMapIntensity: 1.3,
      side: THREE.DoubleSide,
    });

    const linerMat = new THREE.MeshStandardMaterial({
      color: options.skin.linerColor,
      roughness: 0.85,
      metalness: 0.05,
    });

    const group = new THREE.Group();
    const shellMesh = new THREE.Mesh(this.sharedGeo.shell, shellMat);
    shellMesh.castShadow = true;
    shellMesh.receiveShadow = true;

    const linerMesh = new THREE.Mesh(this.sharedGeo.liner, linerMat);
    linerMesh.castShadow = true;
    linerMesh.receiveShadow = true;

    group.add(shellMesh, linerMesh);

    // Distinct visual accent ring for Player Cap vs Target Caps
    const ringColor =
      options.role === 'player' ? 0x22d3ee : options.role === 'ai' ? 0xf43f5e : 0x94a3b8;
    const ringMat = new THREE.MeshBasicMaterial({
      color: ringColor,
      transparent: true,
      opacity: options.role === 'player' ? 0.85 : 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(this.sharedRingGeo, ringMat);
    ringMesh.position.y = 0.012;
    this.scene.add(ringMesh);

    // Contact shadow disc under airborne caps for crisp Menimpang depth perception
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.25,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(this.sharedShadowGeo, shadowMat);
    shadowDisc.position.y = 0.006;
    this.scene.add(shadowDisc);

    group.position.set(...options.position);
    this.scene.add(group);

    const RAPIER = getRapier();
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(...options.position)
      .setLinearDamping(options.surface.linearDamping)
      .setAngularDamping(options.surface.angularDamping)
      .setCcdEnabled(true);
    const body = this.physics.world.createRigidBody(bodyDesc);

    const border = 0.024;
    const colDesc = RAPIER.ColliderDesc.roundCylinder(
      CAP_HEIGHT * 0.5 - border,
      CAP_RADIUS - border,
      border
    )
      .setDensity(8.5)
      .setFriction(0.12)
      .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Average)
      .setRestitution(0.42)
      .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Average)
      .setContactSkin(0.004)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

    const collider = this.physics.world.createCollider(colDesc, body);
    this.physics.registerCapCollider(collider.handle, id, body);

    let darkFlameAura: DarkFlameAura | undefined;
    if (options.skin.rarity === 'lagenda') {
      darkFlameAura = createDarkFlameAura(this.idCounter * 1.91);
      darkFlameAura.update(
        options.position[0],
        options.position[1],
        options.position[2],
        0,
        true
      );
      this.scene.add(darkFlameAura.group);
    }

    const cap: CeperCap = {
      id,
      label: options.label,
      role: options.role,
      skin: options.skin,
      group,
      shellMesh,
      linerMesh,
      ringMesh,
      shadowDisc,
      darkFlameAura,
      body,
      collider,
      completed: false,
      stored: false,
      discarded: false,
      settledTimer: 0,
    };

    this.caps.push(cap);
    return cap;
  }

  public setSelectedTarget(targetId: string | null, isMenimpang = false): void {
    this.selectedTargetId = targetId;
    this.menimpangTargetId = isMenimpang ? targetId : null;
  }

  public setActiveShooter(shooterId: string | null): void {
    this.activeShooterId = shooterId;
  }

  public setGuidesVisible(visible: boolean): void {
    this.guidesVisible = visible;
    for (const cap of this.caps) {
      cap.ringMesh.visible = visible && !cap.stored && !cap.discarded;
    }
    this.pairLine.visible = visible && this.hasPrimaryPairLine;
    this.secondaryPairLine.visible = visible && this.hasSecondaryPairLine;
    this.beaconGroup.visible = visible && Boolean(this.selectedTargetId);
  }

  public updatePairVisuals(
    activeShooter: CeperCap | null,
    activeTarget: CeperCap | null,
    otherShooter: CeperCap | null,
    otherTarget: CeperCap | null
  ): void {
    const syncLine = (line: THREE.Line, a: CeperCap | null, b: CeperCap | null): boolean => {
      if (!a || !b || a.discarded || b.discarded) {
        line.visible = false;
        return false;
      }
      const pa = a.body.translation();
      const pb = b.body.translation();
      line.geometry.setFromPoints([
        new THREE.Vector3(pa.x, 0.02, pa.z),
        new THREE.Vector3(pb.x, 0.02, pb.z),
      ]);
      line.visible = this.guidesVisible;
      return true;
    };
    this.hasPrimaryPairLine = syncLine(this.pairLine, activeShooter, activeTarget);
    this.hasSecondaryPairLine = syncLine(this.secondaryPairLine, otherShooter, otherTarget);
  }

  public setHoveredCap(capId: string | null): void {
    this.hoveredCapId = capId;
  }

  public getCapById(id: string): CeperCap | undefined {
    return this.caps.find((c) => c.id === id);
  }

  public getPlayerCap(): CeperCap | undefined {
    return this.caps.find((c) => c.role === 'player');
  }

  public applySurfaceToAll(surface: SurfacePhysicsConfig): void {
    for (const cap of this.caps) {
      cap.body.setLinearDamping(surface.linearDamping);
      cap.body.setAngularDamping(surface.angularDamping);
    }
  }

  public setCapStored(cap: CeperCap, stored: boolean): void {
    cap.stored = stored;
    cap.group.visible = !stored;
    cap.ringMesh.visible = !stored && this.guidesVisible;
    cap.shadowDisc.visible = !stored;
    if (cap.darkFlameAura) {
      cap.darkFlameAura.group.visible = !stored && !cap.discarded;
    }
    cap.body.setEnabled(!stored);
    if (stored) {
      cap.settledTimer = 0;
    }
  }

  /**
   * Moves a discarded cap outside the arena boundary and excludes it from physics/play.
   */
  public setCapDiscarded(cap: CeperCap, outPos: [number, number, number]): void {
    cap.discarded = true;
    cap.stored = false;
    cap.ringMesh.visible = false;
    cap.shadowDisc.visible = false;
    if (cap.darkFlameAura) {
      cap.darkFlameAura.group.visible = false;
    }
    cap.body.setTranslation({ x: outPos[0], y: outPos[1], z: outPos[2] }, false);
    cap.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, false);
    cap.body.setEnabled(false);
    cap.group.visible = true;
    cap.group.position.set(...outPos);
    cap.group.quaternion.set(0, 0, 0, 1);
  }

  public resetCapTransform(cap: CeperCap, pos: [number, number, number]): void {
    cap.body.setTranslation({ x: pos[0], y: pos[1], z: pos[2] }, true);
    cap.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    cap.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    cap.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    cap.body.sleep();
    cap.settledTimer = 0;
    cap.group.position.set(...pos);
    cap.group.quaternion.set(0, 0, 0, 1);
  }

  /**
   * Restores any stored/discarded cap for the end-of-round Menimbang hand-catch phase.
   */
  public restoreCapForMenimbang(cap: CeperCap, pos: [number, number, number]): void {
    cap.discarded = false;
    cap.stored = false;
    cap.completed = false;
    cap.group.visible = true;
    cap.ringMesh.visible = false;
    cap.shadowDisc.visible = false;
    if (cap.darkFlameAura) {
      cap.darkFlameAura.group.visible = true;
    }
    cap.body.setEnabled(false);
    cap.group.position.set(...pos);
    cap.group.quaternion.set(0, 0, 0, 1);
  }

  public flickCap(cap: CeperCap, flick: FlickParameters): void {
    cap.body.wakeUp();
    cap.settledTimer = 0;
    this.peakLinearSpeed = 0;
    this.peakSpinRpm = 0;

    const len = Math.hypot(flick.directionX, flick.directionZ) || 1;
    const dx = flick.directionX / len;
    const dz = flick.directionZ / len;

    const mass = cap.body.mass();
    const minSpeed = 3.8;
    const maxSpeed = 31.0;
    const launchSpeed = minSpeed + flick.power * (maxSpeed - minSpeed);

    const loft = flick.elevation;
    const horizSpeed = launchSpeed * Math.cos(loft);
    const vertSpeed = launchSpeed * Math.sin(loft);

    const pos = cap.body.translation();
    const strikeOffset = loft > 0.14 ? -CAP_RADIUS * 0.32 : 0;

    cap.body.applyImpulseAtPoint(
      {
        x: dx * horizSpeed * mass,
        y: vertSpeed * mass,
        z: dz * horizSpeed * mass,
      },
      {
        x: pos.x - dx * strikeOffset,
        y: pos.y - CAP_HEIGHT * 0.18,
        z: pos.z - dz * strikeOffset,
      },
      true
    );

    const naturalSpin = 3.5 + flick.power * 8.5;
    const spinAmount = flick.spin !== 0 ? flick.spin * 26 : naturalSpin * 0.45;
    cap.body.applyTorqueImpulse({ x: 0, y: spinAmount * mass * 0.05, z: 0 }, true);
  }

  public syncVisuals(
    dt: number,
    pulseTime: number,
    surface: SurfacePhysicsConfig
  ): {
    allSettled: boolean;
    fastestGroundedSpeed: number;
    fastestMovingCap: CeperCap | null;
  } {
    let allSettled = true;
    let fastestGroundedSpeed = 0;
    let fastestMovingCap: CeperCap | null = null;
    let maxSpeed = 0;

    let beaconTarget: CeperCap | null = null;

    for (const cap of this.caps) {
      if (cap.stored || cap.discarded) continue;
      let t = cap.body.translation();
      const r = cap.body.rotation();

      // Guarantee visual & physical center never sinks below ground extent
      const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
      const absUp = Math.min(1, Math.abs(upY));
      const minCenterY =
        absUp * (CAP_HEIGHT * 0.5) + Math.sqrt(Math.max(0, 1 - absUp * absUp)) * CAP_RADIUS;
      if (t.y < minCenterY - 0.001) {
        cap.body.setTranslation({ x: t.x, y: minCenterY, z: t.z }, false);
        t = cap.body.translation();
      }

      cap.group.position.set(t.x, t.y, t.z);
      cap.group.quaternion.set(r.x, r.y, r.z, r.w);

      // Ground ring stays projected cleanly on the floor surface
      cap.ringMesh.visible = this.guidesVisible;
      cap.ringMesh.position.set(t.x, 0.012, t.z);
      if (cap.darkFlameAura) {
        cap.darkFlameAura.update(t.x, t.y, t.z, pulseTime, true);
      }
      const ringMat = cap.ringMesh.material as THREE.MeshBasicMaterial;

      if (cap.id === this.hoveredCapId) {
        ringMat.color.setHex(0x22d3ee);
        ringMat.opacity = 0.98;
        const p = 1.2 + Math.sin(pulseTime * 8) * 0.1;
        cap.ringMesh.scale.set(p, 1, p);
      } else if (cap.id === this.selectedTargetId) {
        beaconTarget = cap;
        const isMenimpang = cap.id === this.menimpangTargetId;
        ringMat.color.setHex(isMenimpang ? 0xf59e0b : 0xfacc15);
        ringMat.opacity = 0.92;
        const p = 1 + Math.sin(pulseTime * 6) * 0.12;
        cap.ringMesh.scale.set(p * 1.15, 1, p * 1.15);
      } else if (cap.id === this.activeShooterId) {
        ringMat.color.setHex(0x22d3ee);
        ringMat.opacity = 0.9;
        cap.ringMesh.scale.set(1.1, 1, 1.1);
      } else if (cap.completed) {
        ringMat.color.setHex(0x10b981);
        ringMat.opacity = 0.72;
        cap.ringMesh.scale.set(0.95, 1, 0.95);
      } else {
        ringMat.color.setHex(0x94a3b8);
        ringMat.opacity = 0.45;
        cap.ringMesh.scale.set(0.92, 1, 0.92);
      }

      // Ground contact shadow when elevated (critical for judging Menimpang depth!)
      const heightAboveGround = Math.max(0, t.y - CAP_HEIGHT * 0.5);
      cap.shadowDisc.position.set(t.x, 0.008, t.z);
      const sMat = cap.shadowDisc.material as THREE.MeshBasicMaterial;
      const shadowScale = Math.max(0.55, 1 - heightAboveGround * 0.18);
      cap.shadowDisc.scale.set(shadowScale, 1, shadowScale);
      sMat.opacity = heightAboveGround > 0.04 ? Math.max(0.08, 0.34 - heightAboveGround * 0.09) : 0;

      const lv = cap.body.linvel();
      const av = cap.body.angvel();
      const linSpeed = Math.hypot(lv.x, lv.y, lv.z);
      const angSpeed = Math.hypot(av.x, av.y, av.z);

      const onGround = t.y < CAP_HEIGHT * 1.8;
      if (onGround) {
        const horizSpeed = Math.hypot(lv.x, lv.z);
        if (horizSpeed > 0.03) {
          // Coulomb kinetic friction + viscous rolling drag so caps stop crisply on floor
          const drag = surface.rollingResistance * dt * 2.1;
          const factor = Math.max(0, 1 - drag);
          const coulombDrop = Math.min(horizSpeed, surface.friction * 4.5 * dt);
          const scale = (horizSpeed - coulombDrop) / horizSpeed;
          const finalFactor = factor * scale;
          cap.body.setLinvel(
            { x: lv.x * finalFactor, y: lv.y, z: lv.z * finalFactor },
            true
          );
          if (horizSpeed > fastestGroundedSpeed && t.y < CAP_HEIGHT * 0.8) {
            fastestGroundedSpeed = horizSpeed;
          }
        }

        // Torsional surface friction stops caps from spinning in place after collisions
        if (t.y < CAP_HEIGHT * 1.45 && Math.abs(lv.y) < 0.6 && angSpeed > 0.04) {
          const isStationary = horizSpeed < 0.75;
          const spinFriction =
            (4.2 + surface.friction * 5.8 + (isStationary ? 10.5 : 0)) * dt;
          const angFactor = Math.max(0, 1 - spinFriction);
          let nextAx = av.x * angFactor;
          let nextAy = av.y * angFactor;
          let nextAz = av.z * angFactor;

          if (isStationary && Math.abs(nextAy) > 0.01) {
            const coulombSpinDrop = (18 + surface.friction * 14) * dt;
            const signY = Math.sign(nextAy);
            nextAy = Math.max(0, Math.abs(nextAy) - coulombSpinDrop) * signY;
            if (Math.abs(nextAy) > 10) {
              nextAy = signY * 10;
            }
          }

          cap.body.setAngvel({ x: nextAx, y: nextAy, z: nextAz }, true);
        }
      }

      // Subtle spin-induced curve
      if (linSpeed > 1.2 && Math.abs(av.y) > 4.0) {
        const curlImpulse = 0.018 * av.y * dt * cap.body.mass();
        cap.body.applyImpulse({ x: -lv.z * curlImpulse, y: 0, z: lv.x * curlImpulse }, true);
      }

      if (linSpeed > this.peakLinearSpeed) this.peakLinearSpeed = linSpeed;
      const rpm = (angSpeed * 60) / (Math.PI * 2);
      if (rpm > this.peakSpinRpm) this.peakSpinRpm = rpm;

      if (linSpeed > maxSpeed) {
        maxSpeed = linSpeed;
        fastestMovingCap = cap;
      }

      // Check whether this cap is physically propped/stacked on top of another cap (must have real contact!)
      const isProppedOnCap =
        t.y > CAP_HEIGHT * 0.65 &&
        this.caps.some((other) => {
          if (other === cap || other.stored || other.discarded) return false;
          const op = other.body.translation();
          return (
            t.y > op.y + CAP_HEIGHT * 0.15 &&
            Math.hypot(t.x - op.x, t.z - op.z) <= CAP_RADIUS * 1.88 &&
            this.physics.hasActiveContact(cap.collider, other.collider)
          );
        });

      // Natural edge-topple physics: real thin bottle caps cannot balance upright or tilted on bare ground,
      // but remain undisturbed when genuinely propped on top of another cap.
      const isTiltedOnEdge = !isProppedOnCap && absUp < 0.94 && t.y < CAP_RADIUS * 1.55;
      if (isTiltedOnEdge && dt > 0) {
        cap.body.wakeUp();
        const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(cap.group.quaternion);
        const sign = upVec.y >= 0 ? 1 : -1;
        // Cross product (upVec x (0, sign, 0)) gives horizontal torque pulling cap flat
        let tx = -upVec.z * sign;
        let tz = upVec.x * sign;
        if (Math.hypot(tx, tz) < 0.05) {
          tx = 0.25;
        }
        const strength = (2.4 + (1 - absUp) * 4.5) * dt * cap.body.mass();
        cap.body.applyTorqueImpulse({ x: tx * strength, y: 0, z: tz * strength }, true);
      }

      // Settling detection: ONLY settle when flat on floor OR genuinely propped/touching another cap
      const isFlatOrStacked = absUp >= 0.94 || isProppedOnCap;
      if (isFlatOrStacked && linSpeed < 0.09 && angSpeed < 0.55 && Math.abs(lv.y) < 0.08) {
        cap.settledTimer += dt;
        if (cap.settledTimer < 0.24) {
          allSettled = false;
        } else if (linSpeed > 0.005 || angSpeed > 0.02) {
          cap.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          cap.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
          cap.body.sleep();
        }
      } else if (t.y > -4) {
        cap.settledTimer = 0;
        allSettled = false;
      }
    }

    // Animate floating target beacon
    if (beaconTarget) {
      const bp = beaconTarget.body.translation();
      this.beaconGroup.visible = this.guidesVisible;
      this.beaconGroup.position.set(bp.x, bp.y, bp.z);
      this.beaconDiamond.position.y = 0.56 + Math.sin(pulseTime * 4.5) * 0.08;
      this.beaconDiamond.rotation.y = pulseTime * 2.4;

      const dMat = this.beaconDiamond.material as THREE.MeshStandardMaterial;
      const bMat = this.beaconRing.material as THREE.MeshBasicMaterial;
      if (this.menimpangTargetId) {
        dMat.color.setHex(0xf97316);
        dMat.emissive.setHex(0xea580c);
        bMat.color.setHex(0xf97316);
      } else {
        dMat.color.setHex(0xfacc15);
        dMat.emissive.setHex(0xf59e0b);
        bMat.color.setHex(0xfacc15);
      }
      const rs = 1 + Math.sin(pulseTime * 5) * 0.14;
      this.beaconRing.scale.set(rs, 1, rs);
    } else {
      this.beaconGroup.visible = false;
    }

    return { allSettled, fastestGroundedSpeed, fastestMovingCap };
  }

  public clearAll(): void {
    for (const cap of this.caps) {
      this.scene.remove(cap.group);
      this.scene.remove(cap.ringMesh);
      this.scene.remove(cap.shadowDisc);
      if (cap.darkFlameAura) {
        this.scene.remove(cap.darkFlameAura.group);
        cap.darkFlameAura.dispose();
      }
      (cap.shellMesh.material as THREE.Material).dispose();
      (cap.linerMesh.material as THREE.Material).dispose();
      (cap.ringMesh.material as THREE.Material).dispose();
      (cap.shadowDisc.material as THREE.Material).dispose();
      this.physics.unregisterCollider(cap.collider.handle);
      this.physics.world.removeRigidBody(cap.body);
    }
    this.caps = [];
    this.selectedTargetId = null;
    this.activeShooterId = null;
    this.menimpangTargetId = null;
    this.hoveredCapId = null;
    this.beaconGroup.visible = false;
    this.pairLine.visible = false;
    this.secondaryPairLine.visible = false;
    this.hasPrimaryPairLine = false;
    this.hasSecondaryPairLine = false;
    this.guidesVisible = true;
  }
}

