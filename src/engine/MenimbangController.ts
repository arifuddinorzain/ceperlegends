import * as THREE from 'three';
import { MenimbangTossCapVelocity, SurfacePhysicsConfig } from '../types/game';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap, CeperController } from './CeperController';

export const MENIMBANG_HAND_Y = 0.92;
export const MENIMBANG_BOUND_X = 2.15;
export const MENIMBANG_BOUND_Z = 1.45;
export const MENIMBANG_GREEN_MIN = 0.38;
export const MENIMBANG_GREEN_MAX = 0.62;

export type MenimbangStage =
  | 'idle'
  | 'ready'
  | 'metering'
  | 'tossing'
  | 'catching'
  | 'capture_ready'
  | 'capturing'
  | 'finished';

interface MenimbangCapEntry {
  cap: CeperCap;
  index: number;
  status: 'stacked' | 'airborne' | 'caught' | 'missed';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  driftAccelX: number;
  driftAccelZ: number;
  rotEuler: THREE.Euler;
  spinVel: THREE.Vector3;
  caughtStackIdx: number;
  caughtOffsetX: number;
  caughtOffsetZ: number;
  caughtTiltX: number;
  caughtTiltZ: number;
}

export interface MenimbangStepEvents {
  newlyCaught: Array<{
    cap: CeperCap;
    index: number;
    position: THREE.Vector3;
    caughtStackIdx: number;
    offsetX: number;
    offsetZ: number;
    tiltX: number;
    tiltZ: number;
  }>;
  newlyDeflected: Array<{ cap: CeperCap; index: number; position: THREE.Vector3 }>;
  newlyMissed: Array<{ cap: CeperCap; index: number; position: THREE.Vector3 }>;
  tangkapSnatched: boolean;
  justFinished: boolean;
}

export class MenimbangController {
  private scene: THREE.Scene;
  private ceperCtrl: CeperController;

  private rootGroup = new THREE.Group();
  private handPivot = new THREE.Group();
  private fingerPivots: THREE.Group[] = [];
  private distalFingerPivots: THREE.Group[] = [];
  private thumbPivot: THREE.Group | null = null;
  private catchRingMesh: THREE.Mesh;
  private dropMarkers: THREE.Mesh[] = [];
  private skinMat: THREE.MeshPhysicalMaterial;
  private nailMat: THREE.MeshPhysicalMaterial;
  private skinTextures: THREE.CanvasTexture[] = [];

  public stage: MenimbangStage = 'idle';
  public caughtCount = 0;
  public totalCaps = 5;
  public handX = 0;
  public handZ = 0.25;
  public targetHandX = 0;
  public targetHandZ = 0.25;
  public meterValue = 0;
  public lastTossWasGreen = false;

  private meterPhase = 0;
  private botMeterTimer = 0.7;
  private handVx = 0;
  private handVz = 0;
  private handDip = 0;
  private handTiltX = 0;
  private handTiltZ = 0;
  private handRollZ = 0;
  private handFlipRoll = 0;
  private handPullZ = 0;
  private handGrabAmount = 0;
  private captureSnatched = false;
  private captureArcEntries: Array<{
    entry: MenimbangCapEntry;
    startX: number;
    startY: number;
    startZ: number;
    vy: number;
    vx: number;
    vz: number;
  }> = [];
  private stageTimer = 0;
  private finishHoldTimer = 0;
  private difficultyLevel = 1;
  private isBot = false;
  private weakBotMenimbang = false;
  private isRemoteViewer = false;
  private botTargetDelay = 0;
  private botAimNoiseX = 0;
  private botAimNoiseZ = 0;

  private entries: MenimbangCapEntry[] = [];
  private activeSurface: SurfacePhysicsConfig | null = null;

  // Full hand/palm+fingers region catch zone so any cap entering the hand region settles onto the palm cleanly
  private readonly coreCatchRx = 0.70;
  private readonly coreCatchRz = 0.84;
  private readonly catchCenterZOffset = -0.22;
  private readonly grazeScale = 1.15;
  private readonly maxSafeCatchSpeed = 11.5;
  private readonly gravity = -11.2;

  constructor(scene: THREE.Scene, ceperCtrl: CeperController) {
    this.scene = scene;
    this.ceperCtrl = ceperCtrl;

    const { map, roughnessMap, bumpMap } = this.createSkinTextures();
    this.skinMat = new THREE.MeshPhysicalMaterial({
      color: 0xf2c29d,
      map,
      roughnessMap,
      bumpMap,
      bumpScale: 0.002,
      roughness: 0.65,
      metalness: 0.0,
      clearcoat: 0.02,
      clearcoatRoughness: 0.72,
      sheen: 0.3,
      sheenRoughness: 0.75,
      sheenColor: new THREE.Color(0xffb494),
    });

    this.nailMat = new THREE.MeshPhysicalMaterial({
      color: 0xf7ded1,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.45,
      clearcoatRoughness: 0.2,
    });

    const palmMesh = MenimbangController.buildOpenPalmGroup(this.skinMat, this.nailMat);
    palmMesh.scale.set(2.2, 2.0, 2.2);
    this.fingerPivots = (palmMesh.userData.fingerPivots as THREE.Group[]) ?? [];
    this.distalFingerPivots =
      (palmMesh.userData.distalFingerPivots as THREE.Group[]) ?? [];
    this.thumbPivot = (palmMesh.userData.thumbPivot as THREE.Group | null) ?? null;
    this.handPivot.add(palmMesh);

    // Subtle glowing catch target ellipse positioned at hand top surface
    const ringGeo = new THREE.RingGeometry(0.86, 1.0, 40);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.catchRingMesh = new THREE.Mesh(ringGeo, ringMat);
    this.catchRingMesh.position.set(0, MENIMBANG_HAND_Y + 0.022, this.catchCenterZOffset);
    this.catchRingMesh.scale.set(this.coreCatchRx, 1, this.coreCatchRz);

    this.rootGroup.add(this.handPivot, this.catchRingMesh);

    // 5 projected landing markers at MENIMBANG_HAND_Y for 3D depth clarity
    for (let i = 0; i < 5; i++) {
      const mGeo = new THREE.RingGeometry(CAP_RADIUS * 0.66, CAP_RADIUS * 0.94, 28);
      mGeo.rotateX(-Math.PI / 2);
      const mMat = new THREE.MeshBasicMaterial({
        color: 0xfacc15,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const marker = new THREE.Mesh(mGeo, mMat);
      marker.visible = false;
      this.dropMarkers.push(marker);
      this.rootGroup.add(marker);
    }

    this.rootGroup.visible = false;
    this.scene.add(this.rootGroup);
  }

  private createSkinTextures(): {
    map: THREE.CanvasTexture | null;
    roughnessMap: THREE.CanvasTexture | null;
    bumpMap: THREE.CanvasTexture | null;
  } {
    if (typeof document === 'undefined') {
      return { map: null, roughnessMap: null, bumpMap: null };
    }
    const size = 256;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d');
    if (!cCtx) return { map: null, roughnessMap: null, bumpMap: null };

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext('2d');

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d');

    const grad = cCtx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#dba078');
    grad.addColorStop(0.55, '#e8b590');
    grad.addColorStop(1, '#dd9a78');
    cCtx.fillStyle = grad;
    cCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 420; i++) {
      const px = (i * 73) % size;
      const py = (i * 137) % size;
      cCtx.fillStyle = i % 2 === 0 ? 'rgba(210,128,102,0.045)' : 'rgba(255,224,198,0.04)';
      cCtx.beginPath();
      cCtx.arc(px, py, 2 + (i % 6), 0, Math.PI * 2);
      cCtx.fill();
    }

    if (rCtx) {
      rCtx.fillStyle = '#999999';
      rCtx.fillRect(0, 0, size, size);
    }
    if (bCtx) {
      bCtx.fillStyle = '#808080';
      bCtx.fillRect(0, 0, size, size);
    }

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const roughnessMap = rCtx ? new THREE.CanvasTexture(roughCanvas) : null;
    const bumpMap = bCtx ? new THREE.CanvasTexture(bumpCanvas) : null;
    [map, roughnessMap, bumpMap].forEach((t) => {
      if (t) this.skinTextures.push(t);
    });
    return { map, roughnessMap, bumpMap };
  }

  /**
   * Builds a realistic sculpted palm-up human hand (+Y palm face, fingers extending -Z, forearm +Z)
   * matching the Menimbang hand-stack pose.
   */
  public static buildOpenPalmGroup(
    skinMat: THREE.Material,
    nailMat: THREE.Material
  ): THREE.Group {
    const hand = new THREE.Group();

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material = skinMat
    ): THREE.Mesh => {
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    const buildLofted = (
      rings: THREE.Vector3[][],
      capStart: THREE.Vector3 | null,
      capEnd: THREE.Vector3 | null
    ): THREE.BufferGeometry => {
      const segs = rings[0].length;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];

      rings.forEach((ring, rIdx) => {
        const v = rIdx / Math.max(1, rings.length - 1);
        for (let s = 0; s <= segs; s++) {
          const p = ring[s % segs];
          positions.push(p.x, p.y, p.z);
          uvs.push(s / segs, v);
        }
      });

      const stride = segs + 1;
      for (let r = 0; r < rings.length - 1; r++) {
        for (let s = 0; s < segs; s++) {
          const a = r * stride + s;
          const b = a + 1;
          const c = (r + 1) * stride + s;
          const d = c + 1;
          indices.push(a, b, c, b, d, c);
        }
      }

      if (capStart) {
        const cIdx = positions.length / 3;
        positions.push(capStart.x, capStart.y, capStart.z);
        uvs.push(0.5, 0);
        for (let s = 0; s < segs; s++) indices.push(cIdx, s + 1, s);
      }
      if (capEnd) {
        const cIdx = positions.length / 3;
        positions.push(capEnd.x, capEnd.y, capEnd.z);
        uvs.push(0.5, 1);
        const lastRow = (rings.length - 1) * stride;
        for (let s = 0; s < segs; s++) indices.push(cIdx, lastRow + s, lastRow + s + 1);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // 1. Continuous Forearm & Wrist seamlessly tapering into palm base
    const armSegs = 28;
    const armStations = [
      { y: 2.38, rx: 0.04, rz: 0.05, cx: -0.02, cz: 0.04 },
      { y: 2.34, rx: 0.095, rz: 0.135, cx: -0.02, cz: 0.04 },
      { y: 2.25, rx: 0.138, rz: 0.195, cx: -0.018, cz: 0.045 },
      { y: 2.08, rx: 0.155, rz: 0.222, cx: -0.015, cz: 0.05 },
      { y: 1.82, rx: 0.15, rz: 0.212, cx: -0.012, cz: 0.04 },
      { y: 1.54, rx: 0.132, rz: 0.184, cx: -0.008, cz: 0.028 },
      { y: 1.28, rx: 0.108, rz: 0.156, cx: -0.004, cz: 0.015 },
      { y: 1.1, rx: 0.092, rz: 0.146, cx: 0.0, cz: 0.008 },
      { y: 0.96, rx: 0.088, rz: 0.152, cx: 0.0, cz: 0.0 },
    ];
    const armRings: THREE.Vector3[][] = armStations.map((st) => {
      const ring: THREE.Vector3[] = [];
      for (let i = 0; i < armSegs; i++) {
        const theta = (i / armSegs) * Math.PI * 2;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        const boneBump = st.y < 1.3 && sin > 0.5 ? (1.3 - st.y) * 0.03 * sin : 0;
        ring.push(new THREE.Vector3(st.cx + cos * st.rx, st.y, st.cz + sin * (st.rz + boneBump)));
      }
      return ring;
    });

    const handRoot = new THREE.Group();
    addPart(
      handRoot,
      buildLofted(
        armRings,
        new THREE.Vector3(-0.02, 2.4, 0.04),
        new THREE.Vector3(0, 0.94, 0)
      )
    );

    // 2. Sculpted Seamless Palm overlapping wrist cleanly (superellipse + thenar/hypothenar cushions + cupped center)
    const palmSegs = 32;
    const palmSlices = 18;
    const palmRings: THREE.Vector3[][] = [];
    for (let v = 0; v <= palmSlices; v++) {
      const t = v / palmSlices; // 0 = wrist (y = 1.02), 1 = knuckle arch (y = 0.46)
      const yBase = 1.02 - t * 0.56;
      const halfZ = 0.15 + Math.sin(Math.pow(t, 0.72) * Math.PI * 0.5) * 0.215;
      const halfX = 0.088 - Math.sin(t * Math.PI) * 0.008 - t * 0.014;
      const tipPinch = t > 0.9 ? 1 - Math.pow((t - 0.9) / 0.1, 2) * 0.26 : 1;
      const ring: THREE.Vector3[] = [];
      for (let s = 0; s < palmSegs; s++) {
        const th = (s / palmSegs) * Math.PI * 2;
        const cos = Math.cos(th);
        const sin = Math.sin(th);
        const sx = Math.sign(cos) * Math.pow(Math.abs(cos), 0.85) * halfX * tipPinch;
        let sz = Math.sign(sin) * Math.pow(Math.abs(sin), 0.85) * halfZ * tipPinch;

        let xMod = sx;
        const centerFactor = Math.max(0, 1 - Math.abs(sin)) * Math.sin(t * Math.PI);
        if (cos > 0) {
          // Cupped inward hollow on palm face (+X)
          xMod -= centerFactor * 0.025;
        }
        // Fleshy thenar mound at thumb base (-Z, +X)
        if (sin < -0.15 && cos > -0.2 && t > 0.15 && t < 0.82) {
          const mound = Math.sin(((t - 0.15) / 0.67) * Math.PI) * Math.abs(sin);
          xMod += mound * 0.032;
          sz -= mound * 0.028;
        }
        // Hypothenar cushion along pinky edge (+Z)
        if (sin > 0.35 && cos > 0 && t > 0.1 && t < 0.85) {
          const hypo = Math.sin(((t - 0.1) / 0.75) * Math.PI) * sin;
          xMod += hypo * 0.018;
        }
        const archDrop = Math.max(0, sin) * t * 0.045;
        ring.push(new THREE.Vector3(xMod, yBase + archDrop, sz));
      }
      palmRings.push(ring);
    }
    addPart(
      handRoot,
      buildLofted(
        palmRings,
        new THREE.Vector3(0, 1.03, 0),
        new THREE.Vector3(0, 0.45, 0)
      )
    );

    // 3. Smooth Continuous Sculpted Fingers seamlessly rooted inside knuckle edge + two-joint PIP articulation + dorsal nails
    const fingerPivots: THREE.Group[] = [];
    const distalFingerPivots: THREE.Group[] = [];
    const buildOrganicFinger = (
      start: THREE.Vector3,
      dirZ: number,
      length: number,
      baseR: number,
      curlX: number,
      splayZ: number
    ) => {
      const fPivot = new THREE.Group();
      fPivot.position.copy(start);
      const lenSteps = 22;
      const splitIdx = 10;
      const radSegs = 18;
      const rings: THREE.Vector3[][] = [];
      const spine: THREE.Vector3[] = [];

      for (let i = 0; i <= lenSteps; i++) {
        const t = i / lenSteps;
        const y = -t * length;
        const x = Math.pow(t, 1.65) * curlX;
        const z = t * splayZ + dirZ * 0.004 * Math.sin(t * Math.PI);
        spine.push(new THREE.Vector3(x, y, z));
      }

      for (let i = 0; i <= lenSteps; i++) {
        const t = i / lenSteps;
        const p = spine[i];
        const prev = spine[Math.max(0, i - 1)];
        const next = spine[Math.min(lenSteps, i + 1)];
        const tang = next.clone().sub(prev).normalize();

        const upRef = new THREE.Vector3(0, 0, 1);
        const normalX = new THREE.Vector3().crossVectors(upRef, tang).normalize();
        const normalZ = new THREE.Vector3().crossVectors(tang, normalX).normalize();

        const jointSwell =
          Math.exp(-Math.pow((t - 0.36) / 0.075, 2)) * 0.06 +
          Math.exp(-Math.pow((t - 0.68) / 0.07, 2)) * 0.05;
        const taper = 1 - t * 0.24 + jointSwell;
        const tipRound =
          t > 0.87 ? Math.sqrt(Math.max(0.02, 1 - Math.pow((t - 0.87) / 0.13, 2))) : 1;
        const rx = baseR * 0.94 * taper * tipRound;
        const rz = baseR * 1.04 * taper * tipRound;

        const ring: THREE.Vector3[] = [];
        for (let s = 0; s < radSegs; s++) {
          const a = (s / radSegs) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const padBoost = ca > 0 && t > 0.12 && t < 0.88 ? 1 + ca * 0.08 : 1;
          ring.push(
            p
              .clone()
              .addScaledVector(normalX, ca * rx * padBoost)
              .addScaledVector(normalZ, sa * rz)
          );
        }
        rings.push(ring);
      }

      const splitOrigin = spine[splitIdx];
      const proxCap = spine[Math.min(lenSteps, splitIdx + 1)].clone();
      addPart(
        fPivot,
        buildLofted(rings.slice(0, splitIdx + 1), spine[0].clone(), proxCap)
      );

      const distalPivot = new THREE.Group();
      distalPivot.position.copy(splitOrigin);
      const distalRings = rings
        .slice(splitIdx)
        .map((ring) => ring.map((pt) => pt.clone().sub(splitOrigin)));
      const tipCap = spine[spine.length - 1]
        .clone()
        .add(new THREE.Vector3(curlX * 0.03, -0.008, 0))
        .sub(splitOrigin);
      addPart(
        distalPivot,
        buildLofted(distalRings, new THREE.Vector3(0, 0.018, 0), tipCap)
      );

      // Dorsal fingernail cleanly tucked on back of fingertip (-X side, hidden from palm-up view)
      const nailTip = spine[Math.floor(lenSteps * 0.88)].clone().sub(splitOrigin);
      const nailGeo = new THREE.SphereGeometry(baseR * 0.66, 12, 10);
      nailGeo.scale(0.28, 1.25, 0.82);
      const nail = addPart(distalPivot, nailGeo, nailMat);
      nail.position.set(nailTip.x - baseR * 0.54, nailTip.y, nailTip.z);
      nail.rotation.z = -curlX * 0.7;

      fPivot.add(distalPivot);
      handRoot.add(fPivot);
      fingerPivots.push(fPivot);
      distalFingerPivots.push(distalPivot);
    };

    // Fingers deeply rooted inside knuckle arch (y = 0.53..0.56) curving gently upward (+X) to cradle caps
    buildOrganicFinger(new THREE.Vector3(-0.004, 0.53, -0.255), -1, 0.45, 0.058, 0.068, -0.045);
    buildOrganicFinger(new THREE.Vector3(-0.006, 0.52, -0.082), -1, 0.5, 0.06, 0.072, -0.01);
    buildOrganicFinger(new THREE.Vector3(-0.005, 0.53, 0.092), 1, 0.46, 0.058, 0.074, 0.018);
    buildOrganicFinger(new THREE.Vector3(0.0, 0.56, 0.26), 1, 0.37, 0.051, 0.078, 0.038);

    // 4. Sculpted Smooth Thumb growing directly out of the thenar pad with wide webbed root
    const thumbPivot = new THREE.Group();
    const p0 = new THREE.Vector3(0.022, 0.88, -0.15);
    thumbPivot.position.copy(p0);
    const thumbSteps = 20;
    const thumbRadSegs = 18;
    const thumbSpine: THREE.Vector3[] = [];
    for (let i = 0; i <= thumbSteps; i++) {
      const t = i / thumbSteps;
      const u = 1 - t;
      const p1 = new THREE.Vector3(0.062, 0.74, -0.37);
      const p2 = new THREE.Vector3(0.088, 0.54, -0.52);
      thumbSpine.push(
        new THREE.Vector3()
          .addScaledVector(p0, u * u)
          .addScaledVector(p1, 2 * u * t)
          .addScaledVector(p2, t * t)
          .sub(p0)
      );
    }

    const thumbRings: THREE.Vector3[][] = [];
    for (let i = 0; i <= thumbSteps; i++) {
      const t = i / thumbSteps;
      const p = thumbSpine[i];
      const prev = thumbSpine[Math.max(0, i - 1)];
      const next = thumbSpine[Math.min(thumbSteps, i + 1)];
      const tang = next.clone().sub(prev).normalize();
      const nx = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), tang).normalize();
      const nz = new THREE.Vector3().crossVectors(tang, nx).normalize();

      const jointSwell = Math.exp(-Math.pow((t - 0.54) / 0.09, 2)) * 0.07;
      const radiusScale =
        (1.42 * (1 - t * 0.45) + jointSwell) *
        (t > 0.86 ? Math.sqrt(Math.max(0.02, 1 - Math.pow((t - 0.86) / 0.14, 2))) : 1);
      const rBase = 0.063 * radiusScale;

      const ring: THREE.Vector3[] = [];
      for (let s = 0; s < thumbRadSegs; s++) {
        const a = (s / thumbRadSegs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        ring.push(
          p
            .clone()
            .addScaledVector(nx, ca * rBase * 0.96)
            .addScaledVector(nz, sa * rBase * 1.06)
        );
      }
      thumbRings.push(ring);
    }
    const thumbCap = thumbSpine[thumbSpine.length - 1]
      .clone()
      .add(new THREE.Vector3(0.004, -0.01, -0.006));
    addPart(thumbPivot, buildLofted(thumbRings, thumbSpine[0].clone(), thumbCap));

    // Thumbnail tucked cleanly on outer-dorsal side of thumb tip
    const tNailPt = thumbSpine[Math.floor(thumbSteps * 0.87)];
    const tNailGeo = new THREE.SphereGeometry(0.038, 12, 10);
    tNailGeo.scale(0.3, 1.2, 0.85);
    const tNail = addPart(thumbPivot, tNailGeo, nailMat);
    tNail.position.set(tNailPt.x - 0.034, tNailPt.y + 0.006, tNailPt.z - 0.018);
    tNail.rotation.x = 0.65;

    handRoot.add(thumbPivot);

    // Orient canonical hand (+X palm, -Y fingers, +Y forearm) into Menimbang palm-up pose:
    // +Y palm up, -Z fingers forward, +Z forearm backward toward player (det = +1 proper rotation)
    const palmUpBasis = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(1, 0, 0)
    );
    handRoot.quaternion.setFromRotationMatrix(palmUpBasis);
    handRoot.position.set(0, -0.052, -0.73);
    hand.add(handRoot);
    hand.userData.fingerPivots = fingerPivots;
    hand.userData.distalFingerPivots = distalFingerPivots;
    hand.userData.thumbPivot = thumbPivot;

    return hand;
  }

  public start(
    caps: CeperCap[],
    surface: SurfacePhysicsConfig,
    difficultyLevel: number,
    isBot: boolean,
    isRemoteViewer = false,
    weakBotMenimbang = false
  ): void {
    this.activeSurface = surface;
    this.difficultyLevel = difficultyLevel;
    this.isBot = isBot;
    this.weakBotMenimbang = weakBotMenimbang;
    this.isRemoteViewer = isRemoteViewer;
    this.caughtCount = 0;
    this.totalCaps = Math.max(1, caps.length);
    this.handX = 0;
    this.handZ = 0.22;
    this.targetHandX = 0;
    this.targetHandZ = 0.22;
    this.handVx = 0;
    this.handVz = 0;
    this.handDip = 0;
    this.handTiltX = 0;
    this.handTiltZ = 0;
    this.handRollZ = 0;
    this.handFlipRoll = 0;
    this.handPullZ = 0;
    this.handGrabAmount = 0;
    this.captureSnatched = false;
    this.captureArcEntries = [];
    this.stage = 'ready';
    this.stageTimer = 0;
    this.finishHoldTimer = 0;
    this.meterValue = 0;
    this.meterPhase = 0;
    this.lastTossWasGreen = false;
    this.botTargetDelay = 0.65;
    this.botMeterTimer = 0.55 + Math.random() * 0.45;
    this.botAimNoiseX = 0;
    this.botAimNoiseZ = 0;

    this.entries = caps.map((cap, idx) => {
      const stackY = MENIMBANG_HAND_Y + CAP_HEIGHT * 0.5 - 0.018 + idx * (CAP_HEIGHT * 1.02);
      const slightX = (idx % 2 === 0 ? 1 : -1) * idx * 0.005;
      const slightZ = (idx - 2) * 0.004 - 0.04;
      const px = this.handX + slightX;
      const pz = this.handZ + slightZ;
      this.ceperCtrl.restoreCapForMenimbang(cap, [px, stackY, pz]);
      return {
        cap,
        index: idx,
        status: 'stacked',
        pos: new THREE.Vector3(px, stackY, pz),
        vel: new THREE.Vector3(),
        driftAccelX: 0,
        driftAccelZ: 0,
        rotEuler: new THREE.Euler(0, idx * 0.55, 0),
        spinVel: new THREE.Vector3(),
        caughtStackIdx: 0,
        caughtOffsetX: slightX,
        caughtOffsetZ: slightZ,
        caughtTiltX: 0,
        caughtTiltZ: 0,
      };
    });

    this.dropMarkers.forEach((m) => (m.visible = false));
    this.catchRingMesh.visible = false;
    this.syncHandVisual();
    this.rootGroup.visible = true;
  }

  public isMeterInGreen(): boolean {
    return this.meterValue >= MENIMBANG_GREEN_MIN && this.meterValue <= MENIMBANG_GREEN_MAX;
  }

  public beginMeter(): boolean {
    if (this.stage !== 'ready') return false;
    this.stage = 'metering';
    this.stageTimer = 0;
    this.meterPhase = 0;
    this.meterValue = 0;
    this.lastTossWasGreen = false;
    return true;
  }

  public toss(rng: () => number = Math.random, meterOverride?: number): boolean {
    if (this.stage !== 'ready' && this.stage !== 'metering') return false;

    const usedMeter =
      meterOverride !== undefined
        ? meterOverride
        : this.stage === 'metering'
          ? this.meterValue
          : 0.5;
    const inGreen = usedMeter >= MENIMBANG_GREEN_MIN && usedMeter <= MENIMBANG_GREEN_MAX;
    this.lastTossWasGreen = inGreen;
    this.meterValue = usedMeter;

    const missSeverity = inGreen
      ? 0
      : usedMeter < MENIMBANG_GREEN_MIN
        ? (MENIMBANG_GREEN_MIN - usedMeter) / MENIMBANG_GREEN_MIN
        : (usedMeter - MENIMBANG_GREEN_MAX) / (1 - MENIMBANG_GREEN_MAX);

    this.stage = 'tossing';
    this.stageTimer = 0;
    this.handDip = -0.09;
    this.handTiltX = 0;

    const baseAngle = rng() * Math.PI * 2;
    const goldenAngle = 2.39996;
    const diffSpread = Math.min(1.28, 0.92 + (this.difficultyLevel - 1) * 0.075);

    this.entries.forEach((entry, idx) => {
      entry.status = 'airborne';
      const angle = baseAngle + idx * goldenAngle + (rng() - 0.5) * 0.45;

      // Green sweet spot -> gentle low controlled toss close above palm;
      // Outside green -> high toss with wide horizontal scatter!
      const vy = inGreen
        ? 3.45 + idx * 0.2 + (rng() - 0.5) * 0.2
        : 7.3 + missSeverity * 1.45 + idx * 0.44 + (rng() - 0.5) * 0.5;

      const lateralMag = inGreen
        ? idx === 0
          ? 0.08 + rng() * 0.1
          : (0.16 + idx * 0.06 + rng() * 0.12) * Math.min(1.12, diffSpread)
        : idx === 0
          ? 0.42 + rng() * 0.28
          : (0.95 + idx * 0.24 + missSeverity * 0.35 + rng() * 0.38) * diffSpread;

      const driftScale = inGreen ? 0.22 : 1.0;
      entry.vel.set(Math.cos(angle) * lateralMag, vy, Math.sin(angle) * lateralMag);
      entry.driftAccelX = (rng() - 0.5) * 0.42 * diffSpread * driftScale;
      entry.driftAccelZ = (rng() - 0.5) * 0.36 * diffSpread * driftScale;
      entry.spinVel.set(
        (rng() - 0.5) * (inGreen ? 4.2 : 8.5),
        (rng() - 0.5) * (inGreen ? 7.0 : 12.5),
        (rng() - 0.5) * (inGreen ? 4.2 : 8.5)
      );
    });

    return true;
  }

  public exportTossParams(): MenimbangTossCapVelocity[] {
    return this.entries.map((e) => ({
      vel: [e.vel.x, e.vel.y, e.vel.z],
      driftX: e.driftAccelX,
      driftZ: e.driftAccelZ,
      spin: [e.spinVel.x, e.spinVel.y, e.spinVel.z],
    }));
  }

  public applyRemoteToss(isGreen: boolean, caps: MenimbangTossCapVelocity[]): boolean {
    if (this.stage === 'idle' || this.stage === 'finished') return false;
    this.lastTossWasGreen = isGreen;
    this.stage = 'tossing';
    this.stageTimer = 0;
    this.handDip = -0.09;
    this.handTiltX = 0;
    this.entries.forEach((entry, idx) => {
      entry.status = 'airborne';
      const p = caps[idx];
      if (!p) return;
      entry.vel.set(p.vel[0], p.vel[1], p.vel[2]);
      entry.driftAccelX = p.driftX;
      entry.driftAccelZ = p.driftZ;
      entry.spinVel.set(p.spin[0], p.spin[1], p.spin[2]);
    });
    return true;
  }

  public setTargetHandPos(x: number, z: number): void {
    this.targetHandX = THREE.MathUtils.clamp(x, -MENIMBANG_BOUND_X, MENIMBANG_BOUND_X);
    this.targetHandZ = THREE.MathUtils.clamp(z, -MENIMBANG_BOUND_Z, MENIMBANG_BOUND_Z);
  }

  public nudgeHand(dx: number, dz: number): void {
    this.setTargetHandPos(this.targetHandX + dx, this.targetHandZ + dz);
  }

  public getCaughtCapIndices(): number[] {
    return this.entries
      .filter((e) => e.status === 'caught')
      .sort((a, b) => a.caughtStackIdx - b.caughtStackIdx)
      .map((e) => e.index);
  }

  public applyRemoteCapOutcome(
    capIndex: number,
    outcome: 'caught' | 'missed',
    caughtCount: number,
    meta?: {
      caughtStackIdx?: number;
      offsetX?: number;
      offsetZ?: number;
      tiltX?: number;
      tiltZ?: number;
    }
  ): THREE.Vector3 | null {
    const entry = this.entries[capIndex];
    if (!entry) return null;
    const marker = this.dropMarkers[entry.index];
    if (marker) marker.visible = false;

    if (outcome === 'caught') {
      if (entry.status !== 'caught') {
        entry.status = 'caught';
        entry.caughtStackIdx = meta?.caughtStackIdx ?? this.caughtCount;
        entry.caughtOffsetX = meta?.offsetX ?? 0;
        entry.caughtOffsetZ = meta?.offsetZ ?? 0;
        entry.caughtTiltX = meta?.tiltX ?? 0;
        entry.caughtTiltZ = meta?.tiltZ ?? 0;
        this.handDip = -0.055;
      }
      this.caughtCount = Math.max(this.caughtCount, caughtCount);
      return entry.pos.clone();
    }

    if (entry.status !== 'missed') {
      if (entry.status === 'airborne') {
        entry.vel.y = Math.min(entry.vel.y, -0.4);
      }
      this.releaseCapToGroundPhysics(entry);
    }
    this.caughtCount = Math.min(
      this.caughtCount,
      this.entries.filter((e) => e.status === 'caught').length
    );
    return entry.pos.clone();
  }

  public applyRemoteCaptureReady(caughtIndices: number[], caughtCount: number): void {
    const caughtSet = new Set(caughtIndices);
    let nextStackIdx = 0;
    for (const idx of caughtIndices) {
      const entry = this.entries[idx];
      if (!entry) continue;
      if (entry.status !== 'caught') {
        entry.status = 'caught';
        entry.caughtStackIdx = nextStackIdx;
      }
      nextStackIdx++;
    }
    for (const entry of this.entries) {
      if (!caughtSet.has(entry.index) && entry.status !== 'missed') {
        this.releaseCapToGroundPhysics(entry);
      }
    }
    this.caughtCount = caughtCount;
    this.catchRingMesh.visible = false;
    this.dropMarkers.forEach((m) => (m.visible = false));
    if (this.stage !== 'capturing' && this.stage !== 'finished') {
      if (this.caughtCount > 0) {
        this.stage = 'capture_ready';
        this.stageTimer = 0;
      } else {
        this.stage = 'finished';
      }
    }
  }

  public applyRemoteFinished(caughtIndices?: number[], caughtCount?: number): void {
    if (caughtIndices) {
      this.applyRemoteCaptureReady(caughtIndices, caughtCount ?? caughtIndices.length);
    } else if (typeof caughtCount === 'number') {
      this.caughtCount = caughtCount;
    }

    const caughtEntries = this.entries
      .filter((e) => e.status === 'caught')
      .sort((a, b) => a.caughtStackIdx - b.caughtStackIdx);

    if (caughtEntries.length > 0) {
      if (this.captureArcEntries.length !== caughtEntries.length) {
        this.captureArcEntries = caughtEntries.map((entry) => ({
          entry,
          startX: entry.pos.x,
          startY: entry.pos.y,
          startZ: entry.pos.z,
          vy: 0,
          vx: 0,
          vz: 0,
        }));
      }
      this.handFlipRoll = Math.PI;
      this.handGrabAmount = 1.08;
      this.handPullZ = 0.05;
      this.handDip = 0.34;
      this.handRollZ = -0.22;
      this.handTiltX = 0;
      this.syncCapsInClosedFist();
    }

    this.catchRingMesh.visible = false;
    this.dropMarkers.forEach((m) => (m.visible = false));
    this.stage = 'finished';
    this.syncMissedCapsFromPhysics();
    this.syncHandVisual();
  }

  public triggerTangkap(forceFromRemote = false): boolean {
    if (forceFromRemote && this.stage !== 'capture_ready' && this.stage !== 'capturing' && this.stage !== 'finished') {
      const hasCaught = this.entries.some((e) => e.status === 'caught');
      if (hasCaught) {
        this.stage = 'capture_ready';
        this.stageTimer = 0;
      }
    }
    if (this.stage !== 'capture_ready') return false;
    const caughtEntries = this.entries.filter((e) => e.status === 'caught');
    if (caughtEntries.length === 0) {
      this.stage = 'finished';
      return true;
    }

    this.stage = 'capturing';
    this.stageTimer = 0;
    this.captureSnatched = false;

    const total = caughtEntries.length;
    const tFlight = 0.44;
    const popLift = 0.12;
    const gravityTangkap = 12.2;
    const handPivotYAtCatch = MENIMBANG_HAND_Y + 0.4 - 0.23;
    const activeZAtCatch = this.handZ - 0.04;
    const catchPoseEuler = new THREE.Euler(-0.06, 0, -0.22, 'XYZ');
    const catchFistOrigin = new THREE.Vector3(this.handX, handPivotYAtCatch, activeZAtCatch);

    this.captureArcEntries = caughtEntries.map((entry) => {
      const launchY = entry.pos.y + popLift;
      const depthFromPalm = total - 1 - entry.caughtStackIdx;
      const endTarget = new THREE.Vector3(
        entry.caughtOffsetX * 0.22,
        -0.21 - depthFromPalm * (CAP_HEIGHT * 0.4),
        -0.25 + entry.caughtOffsetZ * 0.18
      )
        .applyEuler(catchPoseEuler)
        .add(catchFistOrigin);

      const vy = (endTarget.y - launchY + 0.5 * gravityTangkap * tFlight * tFlight) / tFlight;
      const vx = (endTarget.x - entry.pos.x) / tFlight;
      const vz = (endTarget.z - entry.pos.z) / tFlight;

      return {
        entry,
        startX: entry.pos.x,
        startY: entry.pos.y,
        startZ: entry.pos.z,
        vy,
        vx,
        vz,
      };
    });
    return true;
  }

  public reset(): void {
    this.stage = 'idle';
    this.isRemoteViewer = false;
    this.entries = [];
    this.captureArcEntries = [];
    this.handRollZ = 0;
    this.handFlipRoll = 0;
    this.handPullZ = 0;
    this.handGrabAmount = 0;
    this.caughtCount = 0;
    this.dropMarkers.forEach((m) => (m.visible = false));
    this.catchRingMesh.visible = false;
    this.syncHandVisual();
    this.rootGroup.visible = false;
  }

  public update(dt: number, pulseTime = 0): MenimbangStepEvents {
    const events: MenimbangStepEvents = {
      newlyCaught: [],
      newlyDeflected: [],
      newlyMissed: [],
      tangkapSnatched: false,
      justFinished: false,
    };

    if (this.stage === 'idle' || this.entries.length === 0) return events;

    if (this.stage === 'ready') {
      this.stageTimer += dt;
      // Gentle living breathing idle motion on palm
      this.handDip = Math.sin(this.stageTimer * 2.5) * 0.012;
      if (this.isBot) {
        this.botTargetDelay -= dt;
        if (this.botTargetDelay <= 0) {
          this.beginMeter();
        }
      }
      this.syncCapsOnPalm();
      this.syncHandVisual();
      return events;
    }

    if (this.stage === 'metering') {
      this.stageTimer += dt;
      const meterSpeed = 2.15 + Math.min(0.95, (this.difficultyLevel - 1) * 0.14);
      this.meterPhase += dt * meterSpeed;
      this.meterValue = 0.5 - 0.5 * Math.cos(this.meterPhase);
      // Hand gently bobs up & down in sync while preparing to toss
      this.handDip = (this.meterValue - 0.5) * 0.14;
      this.handTiltX = (this.meterValue - 0.5) * 0.16;

      if (this.isBot) {
        this.botMeterTimer -= dt;
        if (this.weakBotMenimbang) {
          // Weak Menimbang opponent always over-powers into the red high-toss zone outside green
          if (this.botMeterTimer <= 0 && (this.meterValue >= 0.85 || this.stageTimer > 2.4)) {
            this.toss(Math.random, Math.max(0.88, this.meterValue));
          }
        } else if (
          this.botMeterTimer <= 0 &&
          (this.difficultyLevel < 4 || this.isMeterInGreen() || this.stageTimer > 2.6)
        ) {
          this.toss();
        }
      }
      this.syncCapsOnPalm();
      this.syncHandVisual();
      return events;
    }

    if (this.stage === 'finished') {
      this.syncMissedCapsFromPhysics();
      this.syncCapsInClosedFist();
      this.syncHandVisual();
      return events;
    }

    if (this.stage === 'tossing') {
      this.stageTimer += dt;
      this.handDip = THREE.MathUtils.lerp(-0.09, 0.12, Math.min(1, this.stageTimer / 0.14));
      this.handFlipRoll = THREE.MathUtils.lerp(0, Math.PI * 0.42, Math.min(1, this.stageTimer / 0.14));
      if (this.stageTimer >= 0.14) {
        this.stage = 'catching';
        this.catchRingMesh.visible = true;
      }
    } else {
      this.handDip = THREE.MathUtils.lerp(this.handDip, 0, Math.min(1, dt * 12));
      if (this.stage === 'catching') {
        // Flip hand upside-down (back of hand facing UP) to receive the falling caps
        this.handFlipRoll = THREE.MathUtils.lerp(this.handFlipRoll, Math.PI, Math.min(1, dt * 12));
      }
    }

    // Bot AI steering toward the lowest descending airborne cap with human-like reaction & slight offset
    if (this.isBot && this.stage === 'catching') {
      let priorityCap: MenimbangCapEntry | null = null;
      let lowestTimeToHand = Infinity;
      for (const e of this.entries) {
        if (e.status !== 'airborne') continue;
        // Approximate remaining flight time until returning to MENIMBANG_HAND_Y
        const scoreTime =
          e.vel.y < 0 ? Math.max(0, e.pos.y - MENIMBANG_HAND_Y) : (e.pos.y - MENIMBANG_HAND_Y) + e.vel.y * 0.25;
        if (scoreTime < lowestTimeToHand) {
          lowestTimeToHand = scoreTime;
          priorityCap = e;
        }
      }
      if (priorityCap) {
        if (Math.random() < dt * 2.5) {
          const errScale = this.weakBotMenimbang
            ? 0.38
            : Math.max(0.06, 0.28 - this.difficultyLevel * 0.025);
          this.botAimNoiseX = (Math.random() - 0.5) * errScale;
          this.botAimNoiseZ = (Math.random() - 0.5) * errScale;
        }
        this.setTargetHandPos(
          priorityCap.pos.x + this.botAimNoiseX,
          priorityCap.pos.z + this.botAimNoiseZ
        );
      }
    }

    // Smoothly track hand towards pointer/target while limiting instant teleport spikes
    const prevX = this.handX;
    const prevZ = this.handZ;
    const followRate = this.isBot
      ? this.weakBotMenimbang
        ? 3.8
        : Math.min(12.5, 5.2 + this.difficultyLevel * 0.85)
      : 18.0;
    const alpha = 1 - Math.exp(-followRate * dt);
    this.handX = THREE.MathUtils.lerp(this.handX, this.targetHandX, alpha);
    this.handZ = THREE.MathUtils.lerp(this.handZ, this.targetHandZ, alpha);

    const safeDt = Math.max(0.004, dt);
    this.handVx = (this.handX - prevX) / safeDt;
    this.handVz = (this.handZ - prevZ) / safeDt;
    const handSpeed = Math.hypot(this.handVx, this.handVz);

    this.handTiltZ = THREE.MathUtils.lerp(
      this.handTiltZ,
      THREE.MathUtils.clamp(-this.handVx * 0.045, -0.26, 0.26),
      Math.min(1, dt * 10)
    );
    this.handTiltX = THREE.MathUtils.lerp(
      this.handTiltX,
      THREE.MathUtils.clamp(this.handVz * 0.045, -0.22, 0.22),
      Math.min(1, dt * 10)
    );

    const catchPlaneY = MENIMBANG_HAND_Y + this.handDip;
    const anyAirborne = this.entries.some((e) => e.status === 'airborne');

    // Pulse the catch ring gently when caps are falling
    if (this.catchRingMesh.visible) {
      const rMat = this.catchRingMesh.material as THREE.MeshBasicMaterial;
      rMat.color.setHex(handSpeed > this.maxSafeCatchSpeed ? 0xf43f5e : 0x22d3ee);
      rMat.opacity = anyAirborne ? 0.45 + Math.sin(pulseTime * 9) * 0.14 : 0.2;
    }

    for (const entry of this.entries) {
      const marker = this.dropMarkers[entry.index];

      if (entry.status === 'stacked') {
        entry.pos.set(
          this.handX + entry.caughtOffsetX,
          catchPlaneY + CAP_HEIGHT * 0.5 - 0.018 + entry.index * (CAP_HEIGHT * 1.02),
          this.handZ + entry.caughtOffsetZ
        );
        entry.cap.group.position.copy(entry.pos);
        entry.cap.group.rotation.copy(entry.rotEuler);
        if (marker) marker.visible = false;
        continue;
      }

      if (entry.status === 'caught') {
        const y = catchPlaneY + CAP_HEIGHT * 0.5 - 0.018 + entry.caughtStackIdx * (CAP_HEIGHT * 0.96);
        entry.pos.set(this.handX + entry.caughtOffsetX, y, this.handZ + entry.caughtOffsetZ);
        entry.cap.group.position.copy(entry.pos);
        entry.cap.group.rotation.set(
          entry.caughtTiltX + this.handTiltX * 0.7,
          entry.rotEuler.y,
          entry.caughtTiltZ + this.handTiltZ * 0.7
        );
        if (marker) marker.visible = false;
        continue;
      }

      if (entry.status === 'missed') {
        if (marker) marker.visible = false;
        const bt = entry.cap.body.translation();
        const br = entry.cap.body.rotation();
        entry.cap.group.position.set(bt.x, bt.y, bt.z);
        entry.cap.group.quaternion.set(br.x, br.y, br.z, br.w);
        entry.cap.shadowDisc.position.set(bt.x, 0.008, bt.z);
        continue;
      }

      // Airborne physics integration
      const prevY = entry.pos.y;
      entry.vel.y += this.gravity * dt;
      // Subtle lateral air drift while near/above peak keeps catching lively
      entry.vel.x += entry.driftAccelX * dt;
      entry.vel.z += entry.driftAccelZ * dt;
      entry.pos.x = THREE.MathUtils.clamp(
        entry.pos.x + entry.vel.x * dt,
        -MENIMBANG_BOUND_X * 1.15,
        MENIMBANG_BOUND_X * 1.15
      );
      entry.pos.y += entry.vel.y * dt;
      entry.pos.z = THREE.MathUtils.clamp(
        entry.pos.z + entry.vel.z * dt,
        -MENIMBANG_BOUND_Z * 1.15,
        MENIMBANG_BOUND_Z * 1.15
      );

      entry.rotEuler.x += entry.spinVel.x * dt;
      entry.rotEuler.y += entry.spinVel.y * dt;
      entry.rotEuler.z += entry.spinVel.z * dt;

      entry.cap.group.position.copy(entry.pos);
      entry.cap.group.rotation.copy(entry.rotEuler);

      // Update projected drop-zone indicator at hand catching height
      let dx = entry.pos.x - this.handX;
      let dz = entry.pos.z - (this.handZ + this.catchCenterZOffset);
      let normDist = Math.hypot(dx / this.coreCatchRx, dz / this.coreCatchRz);
      const isDescending = entry.vel.y < 0;
      const heightDelta = Math.max(0, entry.pos.y - catchPlaneY);

      // Gentle palm-cradle funnel: once a falling cap enters the visible hand region, help guide it onto the palm
      if (isDescending && normDist <= 1.0 && heightDelta < 0.88) {
        const pull = Math.min(1, dt * 3.8);
        entry.pos.x = THREE.MathUtils.lerp(entry.pos.x, this.handX, pull);
        entry.pos.z = THREE.MathUtils.lerp(
          entry.pos.z,
          this.handZ + this.catchCenterZOffset * 0.35,
          pull
        );
        entry.cap.group.position.copy(entry.pos);
        dx = entry.pos.x - this.handX;
        dz = entry.pos.z - (this.handZ + this.catchCenterZOffset);
        normDist = Math.hypot(dx / this.coreCatchRx, dz / this.coreCatchRz);
      }

      if (marker) {
        marker.visible = true;
        marker.position.set(entry.pos.x, MENIMBANG_HAND_Y + 0.012, entry.pos.z);
        const closeness = Math.max(0, 1 - heightDelta / 2.6);
        const mScale = 0.85 + closeness * 0.35;
        marker.scale.set(mScale, 1, mScale);
        const mMat = marker.material as THREE.MeshBasicMaterial;
        if (normDist <= 1.0 && isDescending && heightDelta < 0.88) {
          mMat.color.setHex(0x10b981); // Aligned inside hand region!
          mMat.opacity = 0.92;
        } else if (isDescending) {
          mMat.color.setHex(0x22d3ee);
          mMat.opacity = 0.76;
        } else {
          mMat.color.setHex(0xfacc15);
          mMat.opacity = 0.48;
        }
      }

      // Catch evaluation only on the authoritative client (never independently on remote viewer)
      if (!this.isRemoteViewer) {
        if (isDescending && prevY >= catchPlaneY - 0.14 && entry.pos.y <= catchPlaneY + 0.14) {
          if (normDist <= 1.0 && handSpeed <= this.maxSafeCatchSpeed) {
            // Clean catch inside hand region!
            entry.status = 'caught';
            entry.caughtStackIdx = this.caughtCount;
            entry.caughtOffsetX = THREE.MathUtils.clamp(dx * 0.32, -0.18, 0.18);
            entry.caughtOffsetZ = THREE.MathUtils.clamp(
              (entry.pos.z - this.handZ) * 0.32,
              -0.22,
              0.16
            );
            entry.caughtTiltX = (Math.random() - 0.5) * 0.14;
            entry.caughtTiltZ = (Math.random() - 0.5) * 0.14;
            this.caughtCount++;
            this.handDip = -0.055; // Responsive palm cushion recoil
            if (marker) marker.visible = false;
            events.newlyCaught.push({
              cap: entry.cap,
              index: entry.index,
              position: entry.pos.clone(),
              caughtStackIdx: entry.caughtStackIdx,
              offsetX: entry.caughtOffsetX,
              offsetZ: entry.caughtOffsetZ,
              tiltX: entry.caughtTiltX,
              tiltZ: entry.caughtTiltZ,
            });
            continue;
          } else if (normDist <= this.grazeScale) {
            // Fingertip / rim graze OR whipping hand too hard -> cap bounces sideways off fingers!
            const len = Math.hypot(dx, dz) || 1;
            const outX = dx / len;
            const outZ = dz / len;
            entry.vel.set(
              outX * 2.1 + this.handVx * 0.35,
              1.65,
              outZ * 2.1 + this.handVz * 0.35
            );
            this.releaseCapToGroundPhysics(entry);
            events.newlyDeflected.push({
              cap: entry.cap,
              index: entry.index,
              position: entry.pos.clone(),
            });
            continue;
          }
        }

        if (entry.pos.y < catchPlaneY - 0.14) {
          // Missed hand -> hand over to Rapier floor physics
          this.releaseCapToGroundPhysics(entry);
          events.newlyMissed.push({
            cap: entry.cap,
            index: entry.index,
            position: entry.pos.clone(),
          });
        }
      } else if (isDescending && entry.pos.y < catchPlaneY + 0.02) {
        // Hold falling cap right near catch plane momentarily until authoritative outcome arrives
        entry.pos.y = catchPlaneY + 0.02;
        entry.vel.y = 0;
        entry.vel.x *= 0.85;
        entry.vel.z *= 0.85;
        entry.cap.group.position.copy(entry.pos);
      }
    }

    if (this.stage === 'capture_ready') {
      this.stageTimer += dt;
      this.handDip = Math.sin(this.stageTimer * 2.6) * 0.012;
      this.handTiltX = THREE.MathUtils.lerp(this.handTiltX, 0, Math.min(1, dt * 10));
      this.handTiltZ = THREE.MathUtils.lerp(this.handTiltZ, 0, Math.min(1, dt * 10));
      this.handRollZ = 0;
      this.handFlipRoll = Math.PI;
      this.handPullZ = 0;
      this.handGrabAmount = 0;
      const catchPlaneY = MENIMBANG_HAND_Y + this.handDip;
      for (const entry of this.entries) {
        if (entry.status === 'caught') {
          const y = catchPlaneY + CAP_HEIGHT * 0.5 - 0.018 + entry.caughtStackIdx * (CAP_HEIGHT * 0.96);
          entry.pos.set(this.handX + entry.caughtOffsetX, y, this.handZ + entry.caughtOffsetZ);
          entry.cap.group.position.copy(entry.pos);
          entry.cap.group.rotation.set(entry.caughtTiltX, entry.rotEuler.y, entry.caughtTiltZ);
        } else if (entry.status === 'missed') {
          const bt = entry.cap.body.translation();
          const br = entry.cap.body.rotation();
          entry.cap.group.position.set(bt.x, bt.y, bt.z);
          entry.cap.group.quaternion.set(br.x, br.y, br.z, br.w);
        }
      }
      if (this.isBot && this.stageTimer >= 0.6) {
        this.triggerTangkap();
      }
      this.syncHandVisual();
      return events;
    }

    if (this.stage === 'capturing') {
      this.stageTimer += dt;
      const t = this.stageTimer;

      // Update missed ground caps smoothly
      this.syncMissedCapsFromPhysics();

      // Keep hand upside-down (palm facing down) to snatch caps from above like grabbing!
      this.handFlipRoll = Math.PI;

      if (t < 0.08) {
        // Quick flick upward to pop the caught caps gently off the back of the hand
        const p = t / 0.08;
        this.handDip = THREE.MathUtils.lerp(-0.04, 0.08, p);
        this.handPullZ = THREE.MathUtils.lerp(0, 0.12, p);
        this.handGrabAmount = 0;
        this.handRollZ = 0;
        this.handTiltX = 0;
        for (const item of this.captureArcEntries) {
          item.entry.pos.set(item.startX, item.startY + p * 0.12, item.startZ);
          item.entry.cap.group.position.copy(item.entry.pos);
        }
      } else if (t < 0.52) {
        // Caps drop smoothly downward below the rising upside-down hand, which pulls back and lunges down to catch them underneath!
        const airT = t - 0.08;
        const gravityTangkap = 12.2;
        if (t < 0.30) {
          // Pull hand back (+Z) and rise high above the falling caps so caps drop underneath the palm
          const back = (t - 0.08) / 0.22;
          const backEase = back * (2 - back);
          this.handPullZ = THREE.MathUtils.lerp(0.12, 0.54, backEase);
          this.handDip = THREE.MathUtils.lerp(0.08, 0.78, backEase);
          this.handGrabAmount = 0;
          this.handRollZ = 0.08 * backEase;
          this.handTiltX = 0.16 * backEase;
        } else {
          // Swoop forward & downward over the falling caps and snap two-joint fingers underneath them!
          const lunge = Math.min(1, (t - 0.30) / 0.22);
          const lungeEase = lunge * lunge * (3 - 2 * lunge);
          this.handPullZ = THREE.MathUtils.lerp(0.54, -0.04, lungeEase);
          this.handDip = THREE.MathUtils.lerp(0.78, 0.4, lungeEase);
          this.handGrabAmount = lungeEase * 1.05;
          this.handRollZ = THREE.MathUtils.lerp(0.08, -0.22, lungeEase);
          this.handTiltX = THREE.MathUtils.lerp(0.16, -0.06, lungeEase);
        }

        const flipSettle = Math.max(0, Math.min(1, (airT - 0.24) / 0.2));
        for (const item of this.captureArcEntries) {
          const launchY = item.startY + 0.12;
          const py = launchY + item.vy * airT - 0.5 * gravityTangkap * airT * airT;
          const px = item.startX + item.vx * airT;
          const pz = item.startZ + item.vz * airT;
          item.entry.pos.set(px, py, pz);
          item.entry.cap.group.position.copy(item.entry.pos);
          const spinFade = 1 - flipSettle * flipSettle;
          item.entry.cap.group.rotation.set(
            Math.sin(airT * 8) * 0.18 * spinFade + this.handTiltX * 0.45 * flipSettle,
            item.entry.rotEuler.y + airT * 2.2 * spinFade,
            Math.cos(airT * 7) * 0.14 * spinFade + this.handRollZ * 0.5 * flipSettle
          );
        }
      } else {
        // Hold closed upside-down fist with all caught caps clearly seated underneath inside the clenched fingers & palm
        if (!this.captureSnatched) {
          this.captureSnatched = true;
          events.tangkapSnatched = true;
        }
        const holdT = Math.min(1, (t - 0.52) / 0.72);
        if (holdT < 0.22) {
          const squeeze = holdT / 0.22;
          this.handGrabAmount = THREE.MathUtils.lerp(1.05, 1.15, squeeze);
          this.handPullZ = THREE.MathUtils.lerp(-0.04, 0.02, squeeze);
          this.handDip = THREE.MathUtils.lerp(0.4, 0.38, squeeze);
          this.handRollZ = THREE.MathUtils.lerp(-0.22, -0.24, squeeze);
          this.handTiltX = THREE.MathUtils.lerp(-0.06, -0.02, squeeze);
        } else {
          const settle = (holdT - 0.22) / 0.78;
          const settleEase = settle * (2 - settle);
          this.handGrabAmount = THREE.MathUtils.lerp(1.15, 1.08, settleEase);
          this.handPullZ = THREE.MathUtils.lerp(0.02, 0.05, settleEase);
          this.handDip = THREE.MathUtils.lerp(0.38, 0.34, settleEase);
          this.handRollZ = THREE.MathUtils.lerp(-0.24, -0.22, settleEase);
          this.handTiltX = THREE.MathUtils.lerp(-0.02, 0.0, settleEase);
        }

        this.syncCapsInClosedFist();

        if (t >= 1.24) {
          this.stage = 'finished';
          events.justFinished = true;
        }
      }

      this.syncHandVisual();
      return events;
    }

    // Check completion when no caps remain airborne or stacked (only authoritative player transitions directly)
    const remainingAir = this.entries.some(
      (e) => e.status === 'airborne' || e.status === 'stacked'
    );
    if (!this.isRemoteViewer && !remainingAir && this.stage === 'catching') {
      this.finishHoldTimer += dt;
      if (this.finishHoldTimer >= 0.48) {
        this.catchRingMesh.visible = false;
        if (this.caughtCount > 0) {
          this.stage = 'capture_ready';
          this.stageTimer = 0;
        } else {
          this.stage = 'finished';
          events.justFinished = true;
        }
      }
    }

    this.syncHandVisual();
    return events;
  }

  private releaseCapToGroundPhysics(entry: MenimbangCapEntry): void {
    entry.status = 'missed';
    const marker = this.dropMarkers[entry.index];
    if (marker) marker.visible = false;

    const q = new THREE.Quaternion().setFromEuler(entry.rotEuler);
    entry.cap.body.setEnabled(true);
    entry.cap.body.setTranslation({ x: entry.pos.x, y: entry.pos.y, z: entry.pos.z }, true);
    entry.cap.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    entry.cap.body.setLinvel({ x: entry.vel.x, y: entry.vel.y, z: entry.vel.z }, true);
    entry.cap.body.setAngvel(
      { x: entry.spinVel.x, y: entry.spinVel.y, z: entry.spinVel.z },
      true
    );
    if (this.activeSurface) {
      entry.cap.body.setLinearDamping(this.activeSurface.linearDamping);
      entry.cap.body.setAngularDamping(this.activeSurface.angularDamping);
    }
    entry.cap.shadowDisc.visible = true;
  }

  private syncMissedCapsFromPhysics(): void {
    for (const entry of this.entries) {
      if (entry.status !== 'missed') continue;
      const bt = entry.cap.body.translation();
      const br = entry.cap.body.rotation();
      entry.cap.group.position.set(bt.x, bt.y, bt.z);
      entry.cap.group.quaternion.set(br.x, br.y, br.z, br.w);
      entry.cap.shadowDisc.position.set(bt.x, 0.008, bt.z);
    }
  }

  private syncCapsInClosedFist(): void {
    if (this.captureArcEntries.length === 0) return;
    const totalCaught = this.captureArcEntries.length;
    const handPivotY = MENIMBANG_HAND_Y + this.handDip - 0.23;
    const activeZ = this.handZ + this.handPullZ;
    const handPoseEuler = new THREE.Euler(this.handTiltX, 0, this.handRollZ, 'XYZ');
    const fistOrigin = new THREE.Vector3(this.handX, handPivotY, activeZ);

    for (const item of this.captureArcEntries) {
      const depthFromPalm = totalCaught - 1 - item.entry.caughtStackIdx;
      const localInFist = new THREE.Vector3(
        item.entry.caughtOffsetX * 0.22,
        -0.21 - depthFromPalm * (CAP_HEIGHT * 0.4),
        -0.25 + item.entry.caughtOffsetZ * 0.18
      )
        .applyEuler(handPoseEuler)
        .add(fistOrigin);

      item.entry.pos.copy(localInFist);
      item.entry.cap.group.position.copy(localInFist);
      item.entry.cap.group.rotation.set(
        this.handTiltX * 0.45 + item.entry.caughtTiltX * 0.2,
        item.entry.rotEuler.y,
        this.handRollZ * 0.5 + item.entry.caughtTiltZ * 0.2
      );
    }
  }

  private syncCapsOnPalm(): void {
    const catchPlaneY = MENIMBANG_HAND_Y + this.handDip;
    for (const entry of this.entries) {
      if (entry.status !== 'stacked') continue;
      entry.pos.set(
        this.handX + entry.caughtOffsetX,
        catchPlaneY + CAP_HEIGHT * 0.5 - 0.018 + entry.index * (CAP_HEIGHT * 1.02),
        this.handZ + entry.caughtOffsetZ
      );
      entry.cap.group.position.copy(entry.pos);
      entry.cap.group.rotation.copy(entry.rotEuler);
    }
  }

  private syncHandVisual(): void {
    const flipAmount = (1 - Math.cos(this.handFlipRoll)) * 0.5;
    this.handPivot.position.set(
      this.handX,
      MENIMBANG_HAND_Y + this.handDip - 0.23 * flipAmount,
      this.handZ + this.handPullZ
    );
    this.handPivot.rotation.set(
      this.handTiltX,
      0,
      this.handTiltZ + this.handRollZ + this.handFlipRoll
    );
    this.catchRingMesh.position.set(
      this.handX,
      MENIMBANG_HAND_Y + this.handDip + 0.022,
      this.handZ + this.catchCenterZOffset
    );
    for (let i = 0; i < this.fingerPivots.length; i++) {
      this.fingerPivots[i].rotation.z = this.handGrabAmount * (1.06 + i * 0.04);
    }
    for (let i = 0; i < this.distalFingerPivots.length; i++) {
      this.distalFingerPivots[i].rotation.z = this.handGrabAmount * (1.42 + i * 0.04);
    }
    if (this.thumbPivot) {
      this.thumbPivot.rotation.y = -this.handGrabAmount * 0.92;
      this.thumbPivot.rotation.z = this.handGrabAmount * 0.28;
    }
  }

  public dispose(): void {
    this.skinTextures.forEach((t) => t.dispose());
    this.skinMat.dispose();
    this.nailMat.dispose();
    this.scene.remove(this.rootGroup);
  }
}

