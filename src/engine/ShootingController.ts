import * as THREE from 'three';
import { FlickParameters, SurfacePhysicsConfig } from '../types/game';
import { CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap } from './CeperController';

import { mapClientDeltaToViewport, mapClientPointToViewportNdc } from '../utils/device';

export interface ShootingCallbacks {
  onSelectCap?: (cap: CeperCap) => void;
  onAimChange: (
    params: FlickParameters | null,
    isDragging: boolean,
    isCancelHovered?: boolean
  ) => void;
  onShoot: (cap: CeperCap, params: FlickParameters) => void;
  onOrbitDrag: (deltaX: number, deltaY: number) => void;
}

export class ShootingController {
  private domElement: HTMLElement;
  private camera: THREE.Camera;
  private scene: THREE.Scene;
  private callbacks: ShootingCallbacks;

  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private intersectPt = new THREE.Vector3();

  private enabled = false;
  public suppressLeftClick = false;
  private showTrajectory = true;
  private activeCap: CeperCap | null = null;
  private selectableCaps: CeperCap[] = [];
  private currentSurface: SurfacePhysicsConfig | null = null;

  private isDraggingAim = false;
  private isOrbiting = false;
  private isCancelHovered = false;
  private cancelZoneEl: HTMLElement | null = null;
  private gestureMode: 'none' | 'pending' | 'aim' | 'orbit' = 'none';
  private activePointerId: number | null = null;
  private startScreenX = 0;
  private startScreenY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragStartGround = new THREE.Vector3();

  public elevation = 0.08; // radians
  public spin = 0.0; // -1..1
  private currentParams: FlickParameters | null = null;

  private guideGroup = new THREE.Group();
  private aimArrowMesh: THREE.Mesh;
  private powerRingMesh: THREE.Mesh;
  private trajectoryLine: THREE.Line;
  private trajectoryDots: THREE.InstancedMesh;
  private landingMarker: THREE.Mesh;
  private readonly dotCount = 22;
  private dummy = new THREE.Object3D();

  constructor(
    domElement: HTMLElement,
    camera: THREE.Camera,
    scene: THREE.Scene,
    callbacks: ShootingCallbacks
  ) {
    this.domElement = domElement;
    this.camera = camera;
    this.scene = scene;
    this.callbacks = callbacks;

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0, 0.56);
    arrowShape.lineTo(0.17, 0.25);
    arrowShape.lineTo(0.06, 0.25);
    arrowShape.lineTo(0.06, 0);
    arrowShape.lineTo(-0.06, 0);
    arrowShape.lineTo(-0.06, 0.25);
    arrowShape.lineTo(-0.17, 0.25);
    arrowShape.closePath();

    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    arrowGeo.rotateX(-Math.PI / 2);
    const arrowMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.aimArrowMesh = new THREE.Mesh(arrowGeo, arrowMat);
    this.aimArrowMesh.position.y = 0.025;
    this.guideGroup.add(this.aimArrowMesh);

    const ringGeo = new THREE.RingGeometry(CAP_RADIUS * 1.35, CAP_RADIUS * 1.66, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.powerRingMesh = new THREE.Mesh(ringGeo, ringMat);
    this.powerRingMesh.position.y = 0.02;
    this.guideGroup.add(this.powerRingMesh);

    const lineGeo = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 28 }, () => new THREE.Vector3())
    );
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xfef08a,
      transparent: true,
      opacity: 0.78,
    });
    this.trajectoryLine = new THREE.Line(lineGeo, lineMat);
    this.guideGroup.add(this.trajectoryLine);

    const dotGeo = new THREE.SphereGeometry(0.035, 10, 10);
    const dotMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.86,
    });
    this.trajectoryDots = new THREE.InstancedMesh(dotGeo, dotMat, this.dotCount);
    this.trajectoryDots.frustumCulled = false;
    this.guideGroup.add(this.trajectoryDots);

    // Predicted landing ring (especially helpful for Menimpang!)
    const landGeo = new THREE.RingGeometry(CAP_RADIUS * 0.7, CAP_RADIUS * 0.95, 28);
    landGeo.rotateX(-Math.PI / 2);
    const landMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.landingMarker = new THREE.Mesh(landGeo, landMat);
    this.landingMarker.position.y = 0.022;
    this.guideGroup.add(this.landingMarker);

    this.guideGroup.visible = false;
    this.scene.add(this.guideGroup);

    this.bindEvents();
  }

  public setState(
    enabled: boolean,
    activeCap: CeperCap | null,
    surface: SurfacePhysicsConfig,
    selectableCaps: CeperCap[] = []
  ): void {
    this.enabled = enabled;
    this.activeCap = activeCap;
    this.selectableCaps = selectableCaps;
    this.currentSurface = surface;

    if (!enabled || !activeCap) {
      this.isDraggingAim = false;
      this.isOrbiting = false;
      this.isCancelHovered = false;
      this.gestureMode = 'none';
      this.currentParams = null;
      this.guideGroup.visible = false;
      this.callbacks.onAimChange(null, false, false);
    }
  }

  public setCancelZoneElement(el: HTMLElement | null): void {
    this.cancelZoneEl = el;
  }

  private isPointInCancelZone(clientX: number, clientY: number): boolean {
    if (!this.cancelZoneEl || this.cancelZoneEl.classList.contains('hidden')) {
      return false;
    }
    const rect = this.cancelZoneEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    const radius = Math.max(rect.width, rect.height) * 0.5 + 10;
    return Math.hypot(clientX - cx, clientY - cy) <= radius;
  }

  public setShowTrajectory(show: boolean): void {
    this.showTrajectory = show;
    if (!show) {
      this.trajectoryLine.visible = false;
      this.trajectoryDots.visible = false;
      this.landingMarker.visible = false;
    }
  }

  public setElevation(rad: number): void {
    this.elevation = Math.max(0.0, Math.min(0.68, rad));
    if (this.isDraggingAim && this.currentParams) {
      this.currentParams.elevation = this.elevation;
      this.updateVisualGuide(this.currentParams);
      this.callbacks.onAimChange(this.currentParams, true);
    }
  }

  public setSpin(spin: number): void {
    this.spin = Math.max(-1, Math.min(1, spin));
    if (this.isDraggingAim && this.currentParams) {
      this.currentParams.spin = this.spin;
      this.updateVisualGuide(this.currentParams);
      this.callbacks.onAimChange(this.currentParams, true);
    }
  }

  private bindEvents(): void {
    this.domElement.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private screenToGround(clientX: number, clientY: number, out: THREE.Vector3): boolean {
    const { x: ndcX, y: ndcY } = mapClientPointToViewportNdc(clientX, clientY, this.domElement);
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    return this.raycaster.ray.intersectPlane(this.groundPlane, out) !== null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (this.suppressLeftClick && e.button === 0) {
      return;
    }

    if (e.button === 2 || e.button === 1 || !this.enabled || !this.activeCap) {
      this.isOrbiting = true;
      this.gestureMode = 'orbit';
      this.activePointerId = e.pointerId;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      return;
    }

    if (e.button !== 0) return;
    if (!this.screenToGround(e.clientX, e.clientY, this.intersectPt)) return;

    // Allow clicking any other playable cap among the 4 to use it as the shooter
    let clickedCap: CeperCap | null = null;
    let bestDist = CAP_RADIUS * 1.9;
    for (const cap of this.selectableCaps) {
      if (cap.discarded || cap.stored) continue;
      const p = cap.body.translation();
      const d = Math.hypot(this.intersectPt.x - p.x, this.intersectPt.z - p.z);
      if (d < bestDist) {
        bestDist = d;
        clickedCap = cap;
      }
    }
    if (clickedCap && clickedCap.id !== this.activeCap.id) {
      this.activeCap = clickedCap;
      this.callbacks.onSelectCap?.(clickedCap);
    }

    // Disambiguate gesture on drag: pull backwards -> aim cap; drag left/right/up -> rotate camera
    this.gestureMode = 'pending';
    this.isDraggingAim = false;
    this.isOrbiting = false;
    this.activePointerId = e.pointerId;
    this.dragStartGround.copy(this.intersectPt);
    this.startScreenX = e.clientX;
    this.startScreenY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) return;

    if (this.gestureMode === 'pending') {
      const { dx: totalDx, dy: totalDy } = mapClientDeltaToViewport(
        e.clientX - this.startScreenX,
        e.clientY - this.startScreenY
      );
      if (Math.hypot(totalDx, totalDy) < 10) {
        return;
      }

      // Pulling backwards (downwards on screen) enters cap aiming; other directions rotate camera
      if (totalDy > 8 && totalDy >= Math.abs(totalDx) * 0.7) {
        this.gestureMode = 'aim';
        this.isDraggingAim = true;
      } else {
        this.gestureMode = 'orbit';
        this.isOrbiting = true;
      }
    }

    if (this.isOrbiting || this.gestureMode === 'orbit') {
      const { dx, dy } = mapClientDeltaToViewport(
        e.clientX - this.lastPointerX,
        e.clientY - this.lastPointerY
      );
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.callbacks.onOrbitDrag(dx, dy);
      return;
    }

    if (!this.isDraggingAim || !this.enabled || !this.activeCap) return;

    const hoveredCancel = this.isPointInCancelZone(e.clientX, e.clientY);
    if (hoveredCancel) {
      this.isCancelHovered = true;
      this.guideGroup.visible = false;
      this.callbacks.onAimChange(this.currentParams, true, true);
      return;
    }
    this.isCancelHovered = false;

    if (!this.screenToGround(e.clientX, e.clientY, this.intersectPt)) return;

    this.updateAimFromGroundPoint(this.intersectPt);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.activePointerId !== e.pointerId) return;
    this.activePointerId = null;
    this.gestureMode = 'none';

    if (this.isOrbiting) {
      this.isOrbiting = false;
      return;
    }

    if (!this.isDraggingAim) return;
    const cancelledByZone =
      this.isCancelHovered || this.isPointInCancelZone(e.clientX, e.clientY);

    this.isDraggingAim = false;
    this.isCancelHovered = false;
    this.guideGroup.visible = false;

    const cap = this.activeCap;
    const params = this.currentParams;
    this.currentParams = null;
    this.callbacks.onAimChange(null, false, false);

    if (cancelledByZone) {
      return;
    }

    if (this.enabled && cap && params && params.power >= 0.06) {
      this.callbacks.onShoot(cap, params);
    }
  };

  private updateAimFromGroundPoint(pt: THREE.Vector3): void {
    if (!this.activeCap) return;
    const capPos = this.activeCap.body.translation();

    const pullFromCapX = capPos.x - pt.x;
    const pullFromCapZ = capPos.z - pt.z;
    const distCap = Math.hypot(pullFromCapX, pullFromCapZ);

    const pullFromStartX = this.dragStartGround.x - pt.x;
    const pullFromStartZ = this.dragStartGround.z - pt.z;
    const distStart = Math.hypot(pullFromStartX, pullFromStartZ);

    const startedNearCap =
      Math.hypot(this.dragStartGround.x - capPos.x, this.dragStartGround.z - capPos.z) <
      CAP_RADIUS * 2.8;

    const vx = startedNearCap ? pullFromCapX : pullFromStartX;
    const vz = startedNearCap ? pullFromCapZ : pullFromStartZ;
    const dist = startedNearCap ? distCap : distStart;

    if (dist < 0.22) {
      this.guideGroup.visible = false;
      this.currentParams = null;
      this.callbacks.onAimChange(null, true, false);
      return;
    }

    const maxPull = 3.2;
    const power = Math.min(1, Math.max(0.06, (dist - 0.15) / maxPull));
    const dirX = vx / dist;
    const dirZ = vz / dist;

    this.currentParams = {
      directionX: dirX,
      directionZ: dirZ,
      power,
      elevation: this.elevation,
      spin: this.spin,
    };

    this.updateVisualGuide(this.currentParams);
    this.callbacks.onAimChange(this.currentParams, true, false);
  }

  private updateVisualGuide(params: FlickParameters): void {
    if (!this.activeCap) return;
    const capPos = this.activeCap.body.translation();

    this.guideGroup.visible = true;
    this.guideGroup.position.set(capPos.x, 0, capPos.z);

    const color = new THREE.Color();
    if (params.power < 0.5) {
      color.lerpColors(new THREE.Color(0x22d3ee), new THREE.Color(0xfacc15), params.power * 2);
    } else {
      color.lerpColors(new THREE.Color(0xfacc15), new THREE.Color(0xf43f5e), (params.power - 0.5) * 2);
    }

    (this.aimArrowMesh.material as THREE.MeshBasicMaterial).color.copy(color);
    (this.powerRingMesh.material as THREE.MeshBasicMaterial).color.copy(color);
    const ringScale = 0.9 + params.power * 0.75;
    this.powerRingMesh.scale.set(ringScale, 1, ringScale);

    const yaw = Math.atan2(params.directionX, params.directionZ);
    this.aimArrowMesh.rotation.y = yaw + Math.PI;
    this.aimArrowMesh.scale.set(1, 1, 0.8 + params.power * 2.1);

    this.trajectoryLine.visible = this.showTrajectory;
    this.trajectoryDots.visible = this.showTrajectory;
    this.landingMarker.visible = this.showTrajectory && params.elevation > 0.12;
    if (!this.showTrajectory) return;

    const launchSpeed = 3.8 + params.power * 27.2;
    let vx = params.directionX * launchSpeed * Math.cos(params.elevation);
    let vy = launchSpeed * Math.sin(params.elevation);
    let vz = params.directionZ * launchSpeed * Math.cos(params.elevation);

    let px = 0;
    let py = capPos.y;
    let pz = 0;

    const gravity = -38.0;
    const damping = this.currentSurface?.linearDamping ?? 0.45;
    const dt = 0.03;
    const linePts: THREE.Vector3[] = [];
    let firstTouchCaptured = false;

    for (let i = 0; i < 28; i++) {
      linePts.push(new THREE.Vector3(px, Math.max(0.03, py), pz));

      if (i < this.dotCount) {
        this.dummy.position.set(px, Math.max(0.03, py), pz);
        const s = 1 - (i / this.dotCount) * 0.55;
        this.dummy.scale.set(s, s, s);
        this.dummy.updateMatrix();
        this.trajectoryDots.setMatrixAt(i, this.dummy.matrix);
      }

      vy += gravity * dt;
      const drag = py <= 0.14 ? Math.exp(-(damping + 0.9) * dt) : Math.exp(-0.15 * dt);
      vx *= drag;
      vz *= drag;

      if (Math.abs(params.spin) > 0.05) {
        const curl = params.spin * 1.4 * dt;
        const nvx = vx - vz * curl;
        const nvz = vz + vx * curl;
        vx = nvx;
        vz = nvz;
      }

      px += vx * dt;
      py += vy * dt;
      pz += vz * dt;

      if (py <= 0.08) {
        if (!firstTouchCaptured && i > 1) {
          firstTouchCaptured = true;
          this.landingMarker.position.set(px, 0.025, pz);
        }
        py = 0.08;
        vy = Math.abs(vy) * 0.24;
        if (vy < 0.35) vy = 0;
      }
    }

    if (!firstTouchCaptured) {
      this.landingMarker.position.set(px, 0.025, pz);
    }

    this.trajectoryLine.geometry.setFromPoints(linePts);
    (this.trajectoryLine.material as THREE.LineBasicMaterial).color.copy(color);
    this.trajectoryDots.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.domElement.removeEventListener('contextmenu', this.onContextMenu);
    this.scene.remove(this.guideGroup);
  }
}

