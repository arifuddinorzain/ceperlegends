import * as THREE from 'three';
import { MenimpangEvaluation } from '../types/game';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap } from './CeperController';
import { CeperPhysics } from './CeperPhysics';

export class MenimpangDetector {
  private stableTimer = 0;
  private readonly requiredStableSeconds = 0.36;
  private upVec = new THREE.Vector3();
  private worldUp = new THREE.Vector3(0, 1, 0);
  private quat = new THREE.Quaternion();

  public reset(): void {
    this.stableTimer = 0;
  }

  /**
   * Evaluates genuine physical Menimpang (stacking/overlapping) using Rapier 3D
   * positions, orientations, active contact manifold, and stability over time.
   */
  public evaluate(
    playerCap: CeperCap,
    targetCap: CeperCap,
    physics: CeperPhysics,
    dt: number
  ): MenimpangEvaluation {
    const pPos = playerCap.body.translation();
    const tPos = targetCap.body.translation();
    const pRot = playerCap.body.rotation();

    const horizontalDistance = Math.hypot(pPos.x - tPos.x, pPos.z - tPos.z);
    const verticalGap = pPos.y - tPos.y;

    // Horizontal overlap: two circular caps of CAP_RADIUS overlap physically up to 2 * CAP_RADIUS;
    // require meaningful overlap on the rim/body (center distance <= 1.84 * radius)
    const isOverlapping = horizontalDistance <= CAP_RADIUS * 1.84;

    // Vertical position: player cap center sits noticeably higher than target cap center
    // (covers both flat stacking and angled rim-propped overlap where one edge touches the ground)
    const isAbove =
      verticalGap >= CAP_HEIGHT * 0.2 && verticalGap <= CAP_HEIGHT * 2.5;

    // Orientation: allow tilted propped stacks up to 72 deg, reject vertical edge-standing caps
    this.quat.set(pRot.x, pRot.y, pRot.z, pRot.w);
    this.upVec.set(0, 1, 0).applyQuaternion(this.quat);
    const absUpDot = Math.min(1, Math.abs(this.upVec.dot(this.worldUp)));
    const tiltAngleDeg = Math.round((Math.acos(absUpDot) * 180) / Math.PI);
    const orientationValid = tiltAngleDeg <= 72;

    // Physical contact verification from Rapier narrow-phase solver
    const hasPhysicalContact = physics.hasActiveContact(
      playerCap.collider,
      targetCap.collider
    );

    const pLv = playerCap.body.linvel();
    const tLv = targetCap.body.linvel();
    const pAv = playerCap.body.angvel();
    const isCalm =
      Math.hypot(pLv.x, pLv.y, pLv.z) < 0.24 &&
      Math.hypot(tLv.x, tLv.y, tLv.z) < 0.24 &&
      Math.hypot(pAv.x, pAv.y, pAv.z) < 0.85;

    // If bodies settled/slept or contactSkin left a tiny solver gap while calm and elevated over target,
    // gravity guarantees the upper cap cannot hover calmly in mid-air without physical support.
    const currentlyStacked =
      isOverlapping &&
      isAbove &&
      orientationValid &&
      (hasPhysicalContact ||
        (isCalm && verticalGap >= CAP_HEIGHT * 0.2 && horizontalDistance <= CAP_RADIUS * 1.84));

    if (currentlyStacked && isCalm) {
      this.stableTimer = Math.min(this.requiredStableSeconds, this.stableTimer + dt);
    } else if (!currentlyStacked) {
      this.stableTimer = Math.max(0, this.stableTimer - dt * 2);
    }

    const stabilityProgress = Math.min(1, this.stableTimer / this.requiredStableSeconds);
    const confirmed = stabilityProgress >= 1;

    return {
      isOverlapping,
      isAbove,
      hasPhysicalContact,
      tiltAngleDeg,
      horizontalDistance,
      verticalGap,
      stabilityProgress,
      confirmed,
    };
  }
}

