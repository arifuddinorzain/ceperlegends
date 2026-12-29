import * as THREE from 'three';

export type CameraMode =
  | 'menu'
  | 'topdown'
  | 'tactical'
  | 'aim_closeup'
  | 'tracking'
  | 'replay'
  | 'menimpang_closeup'
  | 'menimbang';

export class CameraController {
  public camera: THREE.PerspectiveCamera;
  private mode: CameraMode = 'menu';

  public azimuth = 0;
  public pitchOffset = 0;
  public zoomScale = 1.0;
  public sensitivity = 1.0;

  private currentPos = new THREE.Vector3(0, 8, 11);
  private currentLook = new THREE.Vector3(0, 0, 0);
  private targetPos = new THREE.Vector3(0, 8, 11);
  private targetLook = new THREE.Vector3(0, 0, 0);

  private focusPoint = new THREE.Vector3(0, 0, 0);
  private targetPoint: THREE.Vector3 | null = null;
  private defaultAzimuth = 0;
  private aimDir = new THREE.Vector3(0, 0, -1);
  private shakeTrauma = 0;
  private menuAzimuth = 0.55;
  private menuDist = 4.8;
  private menuHeight = 2.0;
  private menuTargetCenter = new THREE.Vector3(0, 0.15, 0);
  private replayAngle = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(46, aspect, 0.1, 160);
    this.setAspect(aspect);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);
  }

  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    // Widen FOV gracefully on portrait tablets & phones so arena & falling caps stay framed horizontally
    const narrowBoost = aspect < 1.25 ? Math.min(20, (1.25 - aspect) * 28) : 0;
    this.camera.fov = 46 + narrowBoost;
    this.camera.updateProjectionMatrix();
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    if (mode === 'replay' || mode === 'menimpang_closeup') {
      this.replayAngle = this.azimuth + 0.55;
    }
  }

  public setFocus(pos: THREE.Vector3, aimDir?: THREE.Vector3): void {
    this.focusPoint.copy(pos);
    if (aimDir) {
      this.aimDir.copy(aimDir).normalize();
    }
  }

  public setMenuShot(
    centerX: number,
    centerY: number,
    centerZ: number,
    azimuth: number,
    dist: number,
    height: number
  ): void {
    this.menuTargetCenter.set(centerX, centerY, centerZ);
    this.menuAzimuth = azimuth;
    this.menuDist = dist;
    this.menuHeight = height;
  }

  /**
   * Aligns camera behind the shooter cap looking straight toward the designated target cap.
   */
  public focusShooterToTarget(shooterPos: THREE.Vector3, targetPos: THREE.Vector3): void {
    this.focusPoint.copy(shooterPos);
    this.targetPoint = targetPos.clone();
    const dx = targetPos.x - shooterPos.x;
    const dz = targetPos.z - shooterPos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      const nx = dx / len;
      const nz = dz / len;
      this.aimDir.set(nx, 0, nz);
      this.defaultAzimuth = Math.atan2(-nx, -nz);
      this.azimuth = this.defaultAzimuth;
      this.pitchOffset = 0;
    }
  }

  public clearTargetFocus(): void {
    this.targetPoint = null;
    this.defaultAzimuth = 0;
  }

  public resetView(): void {
    this.azimuth = this.defaultAzimuth;
    this.pitchOffset = 0;
    this.zoomScale = 1.0;
  }

  public orbit(deltaX: number, deltaY: number): void {
    this.azimuth -= deltaX * 0.004 * this.sensitivity;
    this.pitchOffset = Math.max(
      -0.35,
      Math.min(0.45, this.pitchOffset + deltaY * 0.0028 * this.sensitivity)
    );
  }

  public zoom(delta: number): void {
    this.zoomScale = Math.max(0.62, Math.min(1.55, this.zoomScale + delta * 0.001));
  }

  public addShake(amount: number): void {
    this.shakeTrauma = Math.min(1.0, this.shakeTrauma + amount);
  }

  public update(dt: number): void {
    if (this.mode === 'menu') {
      // Shift look & position slightly left of camera forward so 5-cap action frames cleanly right of left menu
      const bias = this.menuDist * 0.16;
      const shiftX = -Math.cos(this.menuAzimuth) * bias;
      const shiftZ = Math.sin(this.menuAzimuth) * bias;
      this.targetLook.set(
        this.menuTargetCenter.x + shiftX,
        this.menuTargetCenter.y,
        this.menuTargetCenter.z + shiftZ
      );
      this.targetPos.set(
        this.menuTargetCenter.x + Math.sin(this.menuAzimuth) * this.menuDist + shiftX * 0.72,
        this.menuHeight,
        this.menuTargetCenter.z + Math.cos(this.menuAzimuth) * this.menuDist + shiftZ * 0.72
      );
    } else if (this.mode === 'topdown') {
      // Clear overhead tactical view for Computer Target Selection phase
      this.targetPos.set(this.focusPoint.x * 0.2, 12.2, this.focusPoint.z * 0.2 + 2.4);
      this.targetLook.set(this.focusPoint.x * 0.35, 0.05, this.focusPoint.z * 0.35);
    } else if (this.mode === 'tactical') {
      if (this.targetPoint) {
        const pairDist = this.focusPoint.distanceTo(this.targetPoint);
        const dist = (5.0 + Math.min(3.5, pairDist * 0.45)) * this.zoomScale;
        const elev = 0.54 + this.pitchOffset;
        const horiz = Math.cos(elev) * dist;
        const vert = Math.sin(elev) * dist;
        const lookX = this.focusPoint.x * 0.42 + this.targetPoint.x * 0.58;
        const lookZ = this.focusPoint.z * 0.42 + this.targetPoint.z * 0.58;
        this.targetPos.set(
          this.focusPoint.x + Math.sin(this.azimuth) * horiz,
          Math.max(1.8, vert),
          this.focusPoint.z + Math.cos(this.azimuth) * horiz
        );
        this.targetLook.set(lookX, 0.14, lookZ);
      } else {
        const dist = 10.4 * this.zoomScale;
        const elev = 0.66 + this.pitchOffset;
        const horiz = Math.cos(elev) * dist;
        const vert = Math.sin(elev) * dist;
        this.targetPos.set(
          this.focusPoint.x * 0.35 + Math.sin(this.azimuth) * horiz,
          Math.max(2.2, vert),
          this.focusPoint.z * 0.35 + Math.cos(this.azimuth) * horiz
        );
        this.targetLook.set(this.focusPoint.x * 0.45, 0.15, this.focusPoint.z * 0.45);
      }
    } else if (this.mode === 'aim_closeup') {
      const backX = Math.sin(this.azimuth);
      const backZ = Math.cos(this.azimuth);
      const pairDist = this.targetPoint ? this.focusPoint.distanceTo(this.targetPoint) : 2.8;
      const dist = (4.4 + Math.min(2.6, pairDist * 0.35)) * this.zoomScale;
      const elev = 0.48 + this.pitchOffset;
      const horiz = Math.cos(elev) * dist;
      const vert = Math.sin(elev) * dist;
      this.targetPos.set(
        this.focusPoint.x + backX * horiz,
        Math.max(1.45, vert),
        this.focusPoint.z + backZ * horiz
      );
      if (this.targetPoint) {
        const lookX = this.focusPoint.x * 0.46 + this.targetPoint.x * 0.54;
        const lookZ = this.focusPoint.z * 0.46 + this.targetPoint.z * 0.54;
        this.targetLook.set(lookX, 0.15, lookZ);
      } else {
        this.targetLook.set(
          this.focusPoint.x - backX * 1.5,
          0.16,
          this.focusPoint.z - backZ * 1.5
        );
      }
    } else if (this.mode === 'tracking') {
      const dist = 8.8 * this.zoomScale;
      const elev = 0.6 + this.pitchOffset;
      const horiz = Math.cos(elev) * dist;
      const vert = Math.sin(elev) * dist;
      this.targetPos.set(
        this.focusPoint.x * 0.55 + Math.sin(this.azimuth) * horiz,
        Math.max(2.3, vert),
        this.focusPoint.z * 0.55 + Math.cos(this.azimuth) * horiz
      );
      this.targetLook.set(this.focusPoint.x * 0.65, 0.15, this.focusPoint.z * 0.65);
    } else if (this.mode === 'replay') {
      this.replayAngle += dt * 0.55;
      const dist = 4.5;
      this.targetPos.set(
        this.focusPoint.x + Math.sin(this.replayAngle) * dist,
        2.25,
        this.focusPoint.z + Math.cos(this.replayAngle) * dist
      );
      this.targetLook.set(this.focusPoint.x, 0.18, this.focusPoint.z);
    } else if (this.mode === 'menimbang') {
      // Clear front-3/4 angle overlooking the life-sized catching hand and high-arc toss airspace
      this.targetPos.set(this.focusPoint.x * 0.25, 2.95, 4.7);
      this.targetLook.set(this.focusPoint.x * 0.25, 1.05, -0.2);
    } else if (this.mode === 'menimpang_closeup') {
      // Intimate low-angle orbit showcasing stacked caps!
      this.replayAngle += dt * 0.72;
      const dist = 2.4;
      this.targetPos.set(
        this.focusPoint.x + Math.sin(this.replayAngle) * dist,
        1.05,
        this.focusPoint.z + Math.cos(this.replayAngle) * dist
      );
      this.targetLook.set(this.focusPoint.x, 0.18, this.focusPoint.z);
    }

    const rate =
      this.mode === 'aim_closeup'
        ? 3.0
        : this.mode === 'menu'
          ? 4.2
          : this.mode === 'tactical' || this.mode === 'tracking'
            ? 5.0
            : 7.5;
    const damp = 1 - Math.exp(-rate * dt);
    this.currentPos.lerp(this.targetPos, damp);
    this.currentLook.lerp(this.targetLook, damp);

    this.camera.position.copy(this.currentPos);

    if (this.shakeTrauma > 0.001) {
      const mag = this.shakeTrauma * this.shakeTrauma * 0.22;
      this.camera.position.x += (Math.random() * 2 - 1) * mag;
      this.camera.position.y += (Math.random() * 2 - 1) * mag * 0.7;
      this.camera.position.z += (Math.random() * 2 - 1) * mag;
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    }

    this.camera.lookAt(this.currentLook);
  }
}
