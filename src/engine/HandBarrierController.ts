import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { CAP_RADIUS } from './BottleCapGeometry';
import { CeperCap } from './CeperController';
import { CeperPhysics, getRapier } from './CeperPhysics';

export interface HandWallBox {
  centerX: number;
  centerZ: number;
  halfLen: number; // along local Z
  halfThick: number; // along local X
  rotY: number;
}

export class HandBarrierController {
  private scene: THREE.Scene;
  private physics: CeperPhysics;

  private rootGroup = new THREE.Group();
  private leftHandMesh: THREE.Group;
  private rightHandMesh: THREE.Group;
  private skinMat: THREE.MeshPhysicalMaterial;
  private nailMat: THREE.MeshPhysicalMaterial;
  private previewMat: THREE.MeshBasicMaterial;
  private skinTextures: THREE.CanvasTexture[] = [];
  private laneGuideMesh: THREE.Mesh;

  private body: RAPIER.RigidBody | null = null;
  private colliders: RAPIER.Collider[] = [];

  public isPlaced = false;
  public isPreviewing = false;
  public twoHandsMode = false;
  public posX = 0;
  public posZ = 1.6;
  public rotY = 0;

  // Hand wall physical dimensions
  private readonly wallLen = 2.4;
  private readonly wallThick = 0.24;
  private readonly wallHeight = 0.72;
  private readonly corridorHalfWidth = CAP_RADIUS * 1.75; // wide enough for cap to glide cleanly

  constructor(scene: THREE.Scene, physics: CeperPhysics) {
    this.scene = scene;
    this.physics = physics;

    const { map, roughnessMap, bumpMap } = this.createSkinTextures();
    this.skinMat = new THREE.MeshPhysicalMaterial({
      color: 0xf2c29d,
      map,
      roughnessMap,
      bumpMap,
      bumpScale: 0.002,
      roughness: 0.66,
      metalness: 0.0,
      clearcoat: 0.02,
      clearcoatRoughness: 0.72,
      sheen: 0.32,
      sheenRoughness: 0.75,
      sheenColor: new THREE.Color(0xffb494),
      flatShading: false,
    });

    this.nailMat = new THREE.MeshPhysicalMaterial({
      color: 0xf7ded1,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.45,
      clearcoatRoughness: 0.2,
      flatShading: false,
    });

    this.previewMat = new THREE.MeshBasicMaterial({
      color: 0x10b981,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });

    this.leftHandMesh = this.buildHandMesh(1);
    this.rightHandMesh = this.buildHandMesh(-1);

    // Subtle floor guide strip showing the intended cap path
    const laneGeo = new THREE.PlaneGeometry(this.corridorHalfWidth * 1.6, this.wallLen);
    laneGeo.rotateX(-Math.PI / 2);
    const laneMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.laneGuideMesh = new THREE.Mesh(laneGeo, laneMat);
    this.laneGuideMesh.position.y = 0.013;

    this.rootGroup.add(this.leftHandMesh, this.rightHandMesh, this.laneGuideMesh);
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
    if (!cCtx) {
      return { map: null, roughnessMap: null, bumpMap: null };
    }

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext('2d');

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d');

    // Warm base tone with subtle subsurface blush variations
    const grad = cCtx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#dba078');
    grad.addColorStop(0.55, '#e6b28d');
    grad.addColorStop(1, '#dd9878');
    cCtx.fillStyle = grad;
    cCtx.fillRect(0, 0, size, size);

    // Subtle organic skin mottling & fine micro-pores
    for (let i = 0; i < 650; i++) {
      const px = ((i * 73) % size);
      const py = ((i * 137) % size);
      const rad = 2 + (i % 7);
      const warm = i % 2 === 0;
      cCtx.fillStyle = warm
        ? 'rgba(210, 128, 102, 0.045)'
        : 'rgba(255, 224, 198, 0.04)';
      cCtx.beginPath();
      cCtx.arc(px, py, rad, 0, Math.PI * 2);
      cCtx.fill();
    }

    if (rCtx) {
      rCtx.fillStyle = '#999999';
      rCtx.fillRect(0, 0, size, size);
      for (let i = 0; i < 500; i++) {
        const px = ((i * 89) % size);
        const py = ((i * 53) % size);
        const v = 135 + (i % 35);
        rCtx.fillStyle = `rgb(${v},${v},${v})`;
        rCtx.fillRect(px, py, 3, 3);
      }
    }

    if (bCtx) {
      bCtx.fillStyle = '#808080';
      bCtx.fillRect(0, 0, size, size);
      for (let i = 0; i < 700; i++) {
        const px = ((i * 61) % size);
        const py = ((i * 107) % size);
        const v = i % 2 === 0 ? 114 : 140;
        bCtx.fillStyle = `rgb(${v},${v},${v})`;
        bCtx.fillRect(px, py, 2, 2);
      }
    }

    const map = new THREE.CanvasTexture(colorCanvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.wrapT = THREE.RepeatWrapping;

    const roughnessMap = rCtx ? new THREE.CanvasTexture(roughCanvas) : null;
    if (roughnessMap) {
      roughnessMap.wrapS = THREE.RepeatWrapping;
      roughnessMap.wrapT = THREE.RepeatWrapping;
    }

    const bumpMap = bCtx ? new THREE.CanvasTexture(bumpCanvas) : null;
    if (bumpMap) {
      bumpMap.wrapS = THREE.RepeatWrapping;
      bumpMap.wrapT = THREE.RepeatWrapping;
    }

    [map, roughnessMap, bumpMap].forEach((t) => {
      if (t) this.skinTextures.push(t);
    });
    return { map, roughnessMap, bumpMap };
  }

  /**
   * Builds a smooth, organic, realistic sculpted human forearm + palm + thumb + 4 fingers
   * resting sideways on its pinky edge on the arena surface.
   */
  private buildHandMesh(sideSign: 1 | -1): THREE.Group {
    const g = new THREE.Group();
    const handRoot = new THREE.Group();

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material = this.skinMat
    ): THREE.Mesh => {
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.baseMat = mat;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // Helper: creates a seamless indexed lofted mesh across elliptical/organic cross-section rings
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
        const centerIdx = positions.length / 3;
        positions.push(capStart.x, capStart.y, capStart.z);
        uvs.push(0.5, 0);
        for (let s = 0; s < segs; s++) {
          indices.push(centerIdx, s + 1, s);
        }
      }

      if (capEnd) {
        const centerIdx = positions.length / 3;
        positions.push(capEnd.x, capEnd.y, capEnd.z);
        uvs.push(0.5, 1);
        const lastRow = (rings.length - 1) * stride;
        for (let s = 0; s < segs; s++) {
          indices.push(centerIdx, lastRow + s, lastRow + s + 1);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // 1. Forearm & Wrist (continuous anatomical loft from rounded elbow down into palm base)
    const forearmSegs = 28;
    const armStations = [
      { y: 2.38, rx: 0.035, rz: 0.045, cx: -0.02, cz: 0.04 },
      { y: 2.34, rx: 0.095, rz: 0.135, cx: -0.02, cz: 0.04 },
      { y: 2.25, rx: 0.138, rz: 0.195, cx: -0.018, cz: 0.045 },
      { y: 2.08, rx: 0.155, rz: 0.222, cx: -0.015, cz: 0.05 }, // extensor belly
      { y: 1.82, rx: 0.15, rz: 0.212, cx: -0.012, cz: 0.04 },
      { y: 1.54, rx: 0.132, rz: 0.184, cx: -0.008, cz: 0.028 },
      { y: 1.28, rx: 0.108, rz: 0.156, cx: -0.004, cz: 0.015 },
      { y: 1.1, rx: 0.092, rz: 0.146, cx: 0.0, cz: 0.008 }, // wrist
      { y: 0.96, rx: 0.09, rz: 0.158, cx: 0.0, cz: 0.0 },
    ];
    const armRings: THREE.Vector3[][] = armStations.map((st) => {
      const ring: THREE.Vector3[] = [];
      for (let i = 0; i < forearmSegs; i++) {
        const theta = (i / forearmSegs) * Math.PI * 2;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        // Subtle ulnar styloid bone hint near wrist (+Z) and slight flattening on volar side
        const boneBump = st.y < 1.3 && sin > 0.5 ? (1.3 - st.y) * 0.03 * sin : 0;
        const x = st.cx + cos * st.rx;
        const z = st.cz + sin * (st.rz + boneBump);
        ring.push(new THREE.Vector3(x, st.y, z));
      }
      return ring;
    });
    const armGeo = buildLofted(
      armRings,
      new THREE.Vector3(-0.02, 2.4, 0.04),
      new THREE.Vector3(0, 0.95, 0)
    );
    addPart(handRoot, armGeo);

    // 2. Sculpted Seamless Palm (smooth superellipse cross-section + thenar/hypothenar muscle pads + arched knuckles)
    const palmSegs = 32;
    const palmSlices = 18;
    const palmRings: THREE.Vector3[][] = [];
    for (let v = 0; v <= palmSlices; v++) {
      const t = v / palmSlices; // 0 = wrist (y = 1.02), 1 = knuckle arch (y = 0.44)
      const yBase = 1.02 - t * 0.56;
      const halfZ = 0.15 + Math.sin(Math.pow(t, 0.72) * Math.PI * 0.5) * 0.215;
      const halfX = 0.088 - Math.sin(t * Math.PI) * 0.008 - t * 0.014;
      // Smoothly round top/bottom silhouette ends
      const tipPinch = t > 0.9 ? 1 - Math.pow((t - 0.9) / 0.1, 2) * 0.28 : 1;
      const ring: THREE.Vector3[] = [];
      for (let s = 0; s < palmSegs; s++) {
        const th = (s / palmSegs) * Math.PI * 2;
        const cos = Math.cos(th);
        const sin = Math.sin(th);
        // Rounded superellipse shape instead of sharp rectangle
        const sx = Math.sign(cos) * Math.pow(Math.abs(cos), 0.85) * halfX * tipPinch;
        let sz = Math.sign(sin) * Math.pow(Math.abs(sin), 0.85) * halfZ * tipPinch;

        // Slight inward palm hollow + fleshy thenar mound at thumb base (-Z, +X)
        let xMod = sx;
        const centerFactor = Math.max(0, 1 - Math.abs(sin)) * Math.sin(t * Math.PI);
        if (cos > 0) {
          xMod -= centerFactor * 0.022;
        }
        // Thenar eminence muscle cushion at (-Z, +X)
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
        // Natural metacarpal arch: pinky side slightly shorter than index side
        const archDrop = Math.max(0, sin) * t * 0.045;
        ring.push(new THREE.Vector3(xMod, yBase + archDrop, sz));
      }
      palmRings.push(ring);
    }
    const palmGeo = buildLofted(
      palmRings,
      new THREE.Vector3(0, 1.03, 0),
      new THREE.Vector3(0, 0.45, 0)
    );
    addPart(handRoot, palmGeo);

    // 3. Smooth Continuous Sculpted Fingers + Fingernails
    const buildOrganicFinger = (
      start: THREE.Vector3,
      dirZ: number,
      length: number,
      baseR: number,
      curlX: number,
      splayZ: number
    ) => {
      const lenSteps = 22;
      const radSegs = 18;
      const rings: THREE.Vector3[][] = [];
      const spine: THREE.Vector3[] = [];

      for (let i = 0; i <= lenSteps; i++) {
        const t = i / lenSteps;
        const y = start.y - t * length;
        const x = start.x + Math.pow(t, 1.65) * curlX;
        const z = start.z + t * splayZ + dirZ * 0.004 * Math.sin(t * Math.PI);
        spine.push(new THREE.Vector3(x, y, z));
      }

      for (let i = 0; i <= lenSteps; i++) {
        const t = i / lenSteps;
        const p = spine[i];
        const prev = spine[Math.max(0, i - 1)];
        const next = spine[Math.min(lenSteps, i + 1)];
        const tang = next.clone().sub(prev).normalize();

        // Build right-handed orthonormal frame where normalX x normalZ = +tang
        const upRef = new THREE.Vector3(0, 0, 1);
        const normalX = new THREE.Vector3().crossVectors(upRef, tang).normalize();
        const normalZ = new THREE.Vector3().crossVectors(tang, normalX).normalize();

        // Organic finger contour: MCP knuckle swell -> subtle PIP & DIP swells -> rounded dome tip
        const jointSwell =
          Math.exp(-Math.pow((t - 0.36) / 0.075, 2)) * 0.06 +
          Math.exp(-Math.pow((t - 0.68) / 0.07, 2)) * 0.05;
        const taper = 1 - t * 0.24 + jointSwell;
        const tipRound = t > 0.87 ? Math.sqrt(Math.max(0.02, 1 - Math.pow((t - 0.87) / 0.13, 2))) : 1;
        const rx = baseR * 0.94 * taper * tipRound;
        const rz = baseR * 1.04 * taper * tipRound;

        const ring: THREE.Vector3[] = [];
        for (let s = 0; s < radSegs; s++) {
          const a = (s / radSegs) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          // Slightly fuller volar finger pad on palm side (+X direction)
          const padBoost = ca > 0 && t > 0.12 && t < 0.88 ? 1 + ca * 0.08 : 1;
          const v = p
            .clone()
            .addScaledVector(normalX, ca * rx * padBoost)
            .addScaledVector(normalZ, sa * rz);
          ring.push(v);
        }
        rings.push(ring);
      }

      const tipCap = spine[spine.length - 1]
        .clone()
        .add(new THREE.Vector3(curlX * 0.03, -0.008, 0));
      const fingerGeo = buildLofted(rings, spine[0].clone(), tipCap);
      addPart(handRoot, fingerGeo);

      // Subtle dorsal fingernail nestled neatly on tip (-X back of hand side)
      const nailTip = spine[Math.floor(lenSteps * 0.88)];
      const nailGeo = new THREE.SphereGeometry(baseR * 0.72, 12, 10);
      nailGeo.scale(0.32, 1.35, 0.88);
      const nail = addPart(handRoot, nailGeo, this.nailMat);
      nail.position.set(
        nailTip.x - baseR * 0.56,
        nailTip.y,
        nailTip.z
      );
      nail.rotation.z = -curlX * 0.7;
    };

    // Index, middle, ring, pinky with realistic proportions and gentle natural spacing
    buildOrganicFinger(new THREE.Vector3(-0.005, 0.51, -0.265), -1, 0.45, 0.056, 0.035, -0.045);
    buildOrganicFinger(new THREE.Vector3(-0.008, 0.50, -0.085), -1, 0.51, 0.059, 0.038, -0.01);
    buildOrganicFinger(new THREE.Vector3(-0.006, 0.51, 0.095), 1, 0.47, 0.056, 0.042, 0.015);
    buildOrganicFinger(new THREE.Vector3(0.0, 0.54, 0.27), 1, 0.37, 0.049, 0.048, 0.032);

    // 4. Sculpted Smooth Thumb seamlessly curving out from the thenar pad
    const thumbSteps = 20;
    const thumbRadSegs = 18;
    const thumbSpine: THREE.Vector3[] = [];
    for (let i = 0; i <= thumbSteps; i++) {
      const t = i / thumbSteps;
      // Smooth Bezier-like curve from palm base outward toward -Z and forward +X
      const u = 1 - t;
      const p0 = new THREE.Vector3(0.025, 0.88, -0.17);
      const p1 = new THREE.Vector3(0.055, 0.74, -0.39);
      const p2 = new THREE.Vector3(0.06, 0.52, -0.58);
      const pt = new THREE.Vector3()
        .addScaledVector(p0, u * u)
        .addScaledVector(p1, 2 * u * t)
        .addScaledVector(p2, t * t);
      thumbSpine.push(pt);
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
        (1.38 * (1 - t * 0.44) + jointSwell) *
        (t > 0.86 ? Math.sqrt(Math.max(0.02, 1 - Math.pow((t - 0.86) / 0.14, 2))) : 1);
      const rBase = 0.062 * radiusScale;

      const ring: THREE.Vector3[] = [];
      for (let s = 0; s < thumbRadSegs; s++) {
        const a = (s / thumbRadSegs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const v = p
          .clone()
          .addScaledVector(nx, ca * rBase * 0.96)
          .addScaledVector(nz, sa * rBase * 1.06);
        ring.push(v);
      }
      thumbRings.push(ring);
    }
    const thumbCap = thumbSpine[thumbSpine.length - 1]
      .clone()
      .add(new THREE.Vector3(0.002, -0.01, -0.008));
    addPart(handRoot, buildLofted(thumbRings, thumbSpine[0].clone(), thumbCap));

    // Thumbnail on outer-dorsal thumb tip
    const tNailPt = thumbSpine[Math.floor(thumbSteps * 0.87)];
    const tNailGeo = new THREE.SphereGeometry(0.042, 12, 10);
    tNailGeo.scale(0.34, 1.25, 0.9);
    const tNail = addPart(handRoot, tNailGeo, this.nailMat);
    tNail.position.set(tNailPt.x - 0.032, tNailPt.y + 0.008, tNailPt.z - 0.018);
    tNail.rotation.x = 0.65;

    // Lay horizontally on its pinky side:
    // +Z forearm backward, -Z fingers forward, +X open palm facing inward
    handRoot.rotation.x = Math.PI / 2;
    handRoot.position.set(0, 0.36, -1.16);

    if (sideSign < 0) {
      handRoot.scale.x = -1;
    }

    // Clamp exact resting height on the floor using computed world bounding box
    handRoot.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(handRoot);
    if (Number.isFinite(box.min.y)) {
      handRoot.position.y += 0.006 - box.min.y;
    }

    g.add(handRoot);
    return g;
  }

  public getWallBoxes(x: number, z: number, rotY: number, twoHands: boolean): HandWallBox[] {
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    const offset = twoHands ? this.corridorHalfWidth + this.wallThick * 0.5 : 0;

    if (!twoHands) {
      return [
        {
          centerX: x,
          centerZ: z,
          halfLen: this.wallLen * 0.5,
          halfThick: this.wallThick * 0.5,
          rotY,
        },
      ];
    }

    // Left and right hand walls offset perpendicular to forward (-Z) direction
    return [
      {
        centerX: x - cos * offset,
        centerZ: z + sin * offset,
        halfLen: this.wallLen * 0.5,
        halfThick: this.wallThick * 0.5,
        rotY,
      },
      {
        centerX: x + cos * offset,
        centerZ: z - sin * offset,
        halfLen: this.wallLen * 0.5,
        halfThick: this.wallThick * 0.5,
        rotY,
      },
    ];
  }

  /**
   * Ensures the hand barrier NEVER touches, overlaps, or collides with any cap on the board.
   */
  public validatePlacement(
    x: number,
    z: number,
    rotY: number,
    twoHands: boolean,
    caps: CeperCap[],
    arenaRadius: number
  ): { valid: boolean; reason: string | null } {
    if (Math.hypot(x, z) > arenaRadius + 0.6) {
      return { valid: false, reason: 'Letakkan tangan di dalam kawasan gelanggang.' };
    }

    const boxes = this.getWallBoxes(x, z, rotY, twoHands);
    const minClearance = CAP_RADIUS + 0.08;

    for (const cap of caps) {
      const cp = cap.body.translation();
      for (const box of boxes) {
        const dx = cp.x - box.centerX;
        const dz = cp.z - box.centerZ;
        // Transform cap center into box local space (rotated by rotY around Y)
        const cos = Math.cos(-box.rotY);
        const sin = Math.sin(-box.rotY);
        const localX = dx * cos + dz * sin;
        const localZ = -dx * sin + dz * cos;

        // Closest point on box AABB in local space
        const clampedX = Math.max(-box.halfThick, Math.min(box.halfThick, localX));
        const clampedZ = Math.max(-box.halfLen, Math.min(box.halfLen, localZ));
        const dist = Math.hypot(localX - clampedX, localZ - clampedZ);

        if (dist < minClearance) {
          return {
            valid: false,
            reason: 'Tangan tidak boleh melanggar atau menyentuh ceper lain!',
          };
        }
      }
    }

    return { valid: true, reason: null };
  }

  public updatePreview(
    x: number,
    z: number,
    rotY: number,
    twoHands: boolean,
    isValid: boolean
  ): void {
    this.isPreviewing = true;
    this.posX = x;
    this.posZ = z;
    this.rotY = rotY;
    this.twoHandsMode = twoHands;

    this.rootGroup.visible = true;
    this.rootGroup.position.set(x, 0, z);
    this.rootGroup.rotation.y = rotY;

    const offset = twoHands ? this.corridorHalfWidth + this.wallThick * 0.5 : 0;
    this.leftHandMesh.visible = true;
    this.leftHandMesh.position.set(-offset, 0, 0);

    this.rightHandMesh.visible = twoHands;
    this.rightHandMesh.position.set(offset, 0, 0);

    this.laneGuideMesh.visible = true;
    this.laneGuideMesh.position.set(
      twoHands ? 0 : this.corridorHalfWidth * 0.9,
      0.013,
      0
    );

    this.previewMat.color.setHex(isValid ? 0x10b981 : 0xf43f5e);
    (this.laneGuideMesh.material as THREE.MeshBasicMaterial).color.setHex(
      isValid ? 0x22d3ee : 0xf43f5e
    );
    this.setMeshMaterial(this.previewMat);
  }

  public commitPlacement(x: number, z: number, rotY: number, twoHands: boolean): void {
    this.removePhysicalColliders();

    this.isPreviewing = false;
    this.isPlaced = true;
    this.posX = x;
    this.posZ = z;
    this.rotY = rotY;
    this.twoHandsMode = twoHands;

    this.rootGroup.visible = true;
    this.rootGroup.position.set(x, 0, z);
    this.rootGroup.rotation.y = rotY;

    const offset = twoHands ? this.corridorHalfWidth + this.wallThick * 0.5 : 0;
    this.leftHandMesh.visible = true;
    this.leftHandMesh.position.set(-offset, 0, 0);
    this.rightHandMesh.visible = twoHands;
    this.rightHandMesh.position.set(offset, 0, 0);

    this.laneGuideMesh.visible = true;
    this.laneGuideMesh.position.set(
      twoHands ? 0 : this.corridorHalfWidth * 0.9,
      0.013,
      0
    );
    (this.laneGuideMesh.material as THREE.MeshBasicMaterial).color.setHex(0x22d3ee);
    this.setMeshMaterial(null);

    // Build Rapier fixed rigid body and collider(s)
    const RAPIER = getRapier();
    const halfY = Math.sin(rotY * 0.5);
    const w = Math.cos(rotY * 0.5);
    const bodyDesc = RAPIER.RigidBodyDesc.fixed()
      .setTranslation(x, 0, z)
      .setRotation({ x: 0, y: halfY, z: 0, w });
    this.body = this.physics.world.createRigidBody(bodyDesc);

    const offsets = twoHands ? [-offset, offset] : [0];
    offsets.forEach((ox, idx) => {
      const colDesc = RAPIER.ColliderDesc.cuboid(
        this.wallThick * 0.5,
        this.wallHeight * 0.5,
        this.wallLen * 0.5
      )
        .setTranslation(ox, this.wallHeight * 0.5, 0)
        .setFriction(0.04) // Low tangential drag so caps deflect briskly
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
        .setRestitution(0.88) // High elasticity so caps bounce easily off the hand!
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

      const col = this.physics.world.createCollider(colDesc, this.body!);
      this.physics.registerHandCollider(col.handle, `hand_${idx}`);
      this.colliders.push(col);
    });
  }

  private setMeshMaterial(mat: THREE.Material | null): void {
    [this.leftHandMesh, this.rightHandMesh].forEach((hand) => {
      hand.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.material = mat ?? (obj.userData.baseMat as THREE.Material) ?? this.skinMat;
        }
      });
    });
  }

  private removePhysicalColliders(): void {
    for (const col of this.colliders) {
      this.physics.unregisterCollider(col.handle);
    }
    this.colliders = [];
    if (this.body) {
      this.physics.world.removeRigidBody(this.body);
      this.body = null;
    }
  }

  public clearHand(): void {
    this.removePhysicalColliders();
    this.isPlaced = false;
    this.isPreviewing = false;
    this.rootGroup.visible = false;
  }
}
