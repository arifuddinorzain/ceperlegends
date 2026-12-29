import * as THREE from 'three';
import { getArena } from '../data/environments';
import { getCapSkin } from '../data/caps';
import { CAP_HEIGHT, CAP_RADIUS, createBottleCapGeometry } from './BottleCapGeometry';
import { EnvironmentManager } from './EnvironmentManager';
import { MenimbangController } from './MenimbangController';
import { getCapTextures } from './ProceduralTextures';
import { ArenaId, CapSkinDefinition, PracticeVariant } from '../types/game';

export type PlayModeKind = 'vs_komputer' | 'vs_tournament' | 'vs_online';

interface SnapshotSpec<K extends string> {
  kind: K;
  arenaId: ArenaId;
  camPos: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
  populate: (scene: THREE.Scene) => void;
}

interface SnapshotHelpers {
  createCapProp: (
    scene: THREE.Scene,
    skin: CapSkinDefinition,
    pos: [number, number, number],
    options?: {
      rotY?: number;
      tiltX?: number;
      tiltZ?: number;
      ringColor?: number;
      ringOpacity?: number;
      beacon?: boolean;
    }
  ) => THREE.Group;
  addAimTrajectory: (
    scene: THREE.Scene,
    from: THREE.Vector3,
    to: THREE.Vector3,
    arcLift: number,
    color: number
  ) => void;
}

function renderSnapshotBatch<K extends string>(
  renderer: THREE.WebGLRenderer,
  buildSpecs: (helpers: SnapshotHelpers) => Array<SnapshotSpec<K>>
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  const origSize = new THREE.Vector2();
  renderer.getSize(origSize);
  const origPixelRatio = renderer.getPixelRatio();

  const w = 420;
  const h = 500;
  const sharedGeo = createBottleCapGeometry();
  const ringGeo = new THREE.RingGeometry(CAP_RADIUS * 1.18, CAP_RADIUS * 1.46, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const shadowGeo = new THREE.CircleGeometry(CAP_RADIUS * 1.06, 24);
  shadowGeo.rotateX(-Math.PI / 2);

  const disposableGeos: THREE.BufferGeometry[] = [sharedGeo.shell, sharedGeo.liner, ringGeo, shadowGeo];
  const disposableMats: THREE.Material[] = [];

  const createCapProp: SnapshotHelpers['createCapProp'] = (scene, skin, pos, options = {}) => {
    const tex = getCapTextures(skin);
    const shellMat = new THREE.MeshStandardMaterial({
      map: tex.map,
      roughnessMap: tex.roughnessMap,
      metalnessMap: tex.metalnessMap,
      bumpMap: tex.bumpMap,
      bumpScale: 0.012,
      roughness: 1.0,
      metalness: 1.0,
      envMapIntensity: 1.45,
      side: THREE.DoubleSide,
    });
    const linerMat = new THREE.MeshStandardMaterial({
      color: skin.linerColor,
      roughness: 0.85,
      metalness: 0.05,
    });
    disposableMats.push(shellMat, linerMat);

    const group = new THREE.Group();
    const shellMesh = new THREE.Mesh(sharedGeo.shell, shellMat);
    shellMesh.castShadow = true;
    shellMesh.receiveShadow = true;

    const linerMesh = new THREE.Mesh(sharedGeo.liner, linerMat);
    linerMesh.castShadow = true;
    linerMesh.receiveShadow = true;
    group.add(shellMesh, linerMesh);

    group.position.set(...pos);
    group.rotation.set(options.tiltX ?? 0, options.rotY ?? 0, options.tiltZ ?? 0);
    scene.add(group);

    const shMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    disposableMats.push(shMat);
    const sh = new THREE.Mesh(shadowGeo, shMat);
    sh.position.set(pos[0], 0.006, pos[2]);
    scene.add(sh);

    if (options.ringColor !== undefined) {
      const rMat = new THREE.MeshBasicMaterial({
        color: options.ringColor,
        transparent: true,
        opacity: options.ringOpacity ?? 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      disposableMats.push(rMat);
      const ring = new THREE.Mesh(ringGeo, rMat);
      ring.position.set(pos[0], 0.012, pos[2]);
      scene.add(ring);
    }

    if (options.beacon) {
      const dGeo = new THREE.OctahedronGeometry(0.11, 0);
      const dMat = new THREE.MeshStandardMaterial({
        color: 0xfacc15,
        emissive: 0xf59e0b,
        emissiveIntensity: 1.0,
        metalness: 0.4,
        roughness: 0.2,
      });
      disposableGeos.push(dGeo);
      disposableMats.push(dMat);
      const diamond = new THREE.Mesh(dGeo, dMat);
      diamond.position.set(pos[0], pos[1] + 0.42, pos[2]);
      diamond.rotation.y = 0.5;
      scene.add(diamond);
    }

    return group;
  };

  const addAimTrajectory: SnapshotHelpers['addAimTrajectory'] = (scene, from, to, arcLift, color) => {
    const dotGeo = new THREE.SphereGeometry(0.032, 10, 8);
    const dotMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
    });
    disposableGeos.push(dotGeo);
    disposableMats.push(dotMat);

    const steps = 11;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const p = new THREE.Vector3().lerpVectors(from, to, t);
      p.y += Math.sin(t * Math.PI) * arcLift;
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.copy(p);
      const s = 1 - t * 0.25;
      dot.scale.set(s, s * 0.55, s);
      scene.add(dot);
    }
  };

  try {
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);

    const specs = buildSpecs({ createCapProp, addAimTrajectory });
    for (const s of specs) {
      const snapScene = new THREE.Scene();
      const snapEnv = new EnvironmentManager(snapScene, renderer);
      snapEnv.loadArena(getArena(s.arenaId));
      s.populate(snapScene);

      const cam = new THREE.PerspectiveCamera(s.fov, w / h, 0.08, 120);
      cam.position.set(...s.camPos);
      cam.lookAt(...s.lookAt);
      cam.updateMatrixWorld();

      renderer.render(snapScene, cam);
      result[s.kind] = renderer.domElement.toDataURL('image/webp', 0.92);

      snapEnv.dispose();
    }
  } finally {
    disposableGeos.forEach((g) => g.dispose());
    disposableMats.forEach((m) => m.dispose());
    renderer.setPixelRatio(origPixelRatio);
    renderer.setSize(origSize.x, origSize.y, false);
  }

  return result;
}

/**
 * Captures high-craft in-game 3D renders from cinematic low-angle camera viewpoints
 * using the actual game engine's Three.js environment, senja lighting, and 21-crimp bottle caps.
 */
export function capturePlayModePosters(
  renderer: THREE.WebGLRenderer
): Partial<Record<PlayModeKind, string>> {
  const halfH = CAP_HEIGHT * 0.5 + 0.004;
  return renderSnapshotBatch<PlayModeKind>(renderer, ({ createCapProp, addAimTrajectory }) => [
      {
        kind: 'vs_komputer',
        arenaId: 'kampung',
        camPos: [0.16, 0.74, 2.22],
        lookAt: [0.06, 0.24, -0.35],
        fov: 42,
        populate: (scene) => {
          // Framed center-right so the 3D Pixar Robot stands clearly on the left side
          createCapProp(scene, getCapSkin('classic_wave'), [0.32, halfH + 0.01, 0.62], {
            rotY: -0.25,
            tiltX: 0.06,
            ringColor: 0x22d3ee,
            ringOpacity: 0.9,
          });
          createCapProp(scene, getCapSkin('vintage_cola'), [0.38, halfH, -0.45], {
            rotY: -0.25,
            ringColor: 0xf43f5e,
            ringOpacity: 0.88,
            beacon: true,
          });
          createCapProp(scene, getCapSkin('retro_oren'), [0.95, halfH, 0.05], { rotY: 0.8 });
          createCapProp(scene, getCapSkin('kampung_sarsi'), [-0.55, halfH, -0.22], { rotY: -0.6 });
          createCapProp(scene, getCapSkin('jade_dragon'), [0.78, halfH, -1.05], { rotY: 0.4 });
          addAimTrajectory(
            scene,
            new THREE.Vector3(0.32, 0.06, 0.48),
            new THREE.Vector3(0.38, 0.08, -0.45),
            0.22,
            0x22d3ee
          );
        },
      },
      {
        kind: 'vs_tournament',
        arenaId: 'tanah_lapang',
        camPos: [0.16, 0.72, 2.18],
        lookAt: [0.06, 0.26, -0.35],
        fov: 42,
        populate: (scene) => {
          // Position Jamban tower & gold 24K caps cleanly center-right so Along Dani stands on left
          createCapProp(scene, getCapSkin('championship_gold'), [0.34, halfH, 0.62], {
            rotY: -0.25,
            ringColor: 0xfacc15,
            ringOpacity: 0.94,
          });
          createCapProp(scene, getCapSkin('vintage_cola'), [0.22, halfH, -0.38], {
            rotY: -0.3,
            ringColor: 0xf97316,
            ringOpacity: 0.6,
          });
          createCapProp(scene, getCapSkin('jade_dragon'), [0.58, halfH, -0.44], {
            rotY: 0.65,
            ringColor: 0xf97316,
            ringOpacity: 0.6,
          });
          createCapProp(scene, getCapSkin('retro_oren'), [0.4, halfH + CAP_HEIGHT * 0.95, -0.4], {
            rotY: 0.15,
            tiltX: 0.06,
            tiltZ: -0.05,
            beacon: true,
          });
          createCapProp(scene, getCapSkin('classic_wave'), [1.02, halfH, -0.92], {
            rotY: -0.4,
            ringColor: 0x38bdf8,
            ringOpacity: 0.74,
          });
          addAimTrajectory(
            scene,
            new THREE.Vector3(0.34, 0.06, 0.48),
            new THREE.Vector3(0.4, 0.22, -0.4),
            0.28,
            0xfacc15
          );
        },
      },
      {
        kind: 'vs_online',
        arenaId: 'simen',
        camPos: [0.22, 0.78, 2.2],
        lookAt: [0.06, 0.24, -0.35],
        fov: 42,
        populate: (scene) => {
          // Framed center-right so the Unknown Challenger stands cleanly on the left side
          createCapProp(scene, getCapSkin('cyber_kopi'), [0.34, halfH, 0.6], {
            rotY: -0.15,
            ringColor: 0x818cf8,
            ringOpacity: 0.9,
          });
          createCapProp(scene, getCapSkin('merdeka_batik'), [0.92, halfH, 0.08], {
            rotY: -0.5,
            ringColor: 0x38bdf8,
            ringOpacity: 0.62,
          });
          createCapProp(scene, getCapSkin('championship_gold'), [-0.45, halfH, -0.15], { rotY: 0.9 });
          createCapProp(scene, getCapSkin('jade_dragon'), [0.32, halfH, -0.48], {
            rotY: -0.25,
            ringColor: 0xec4899,
            ringOpacity: 0.78,
            beacon: true,
          });
          createCapProp(scene, getCapSkin('vintage_cola'), [0.85, halfH, -0.92], { rotY: 0.45 });
          addAimTrajectory(
            scene,
            new THREE.Vector3(0.34, 0.06, 0.46),
            new THREE.Vector3(0.32, 0.08, -0.48),
            0.18,
            0x818cf8
          );
        },
      },
    ]);
}

/**
 * Captures real 3D in-game renders for all 4 Mod Latihan cards.
 */
export function capturePracticePosters(
  renderer: THREE.WebGLRenderer
): Partial<Record<PracticeVariant, string>> {
  const halfH = CAP_HEIGHT * 0.5 + 0.004;
  return renderSnapshotBatch<PracticeVariant>(renderer, ({ createCapProp, addAimTrajectory }) => [
    {
      kind: 'biasa',
      arenaId: 'kampung',
      camPos: [-0.28, 0.82, 2.28],
      lookAt: [0.0, 0.22, -0.35],
      fov: 42,
      populate: (scene) => {
        createCapProp(scene, getCapSkin('classic_wave'), [-0.18, halfH, 0.66], {
          rotY: 0.3,
          ringColor: 0x22d3ee,
          ringOpacity: 0.9,
        });
        createCapProp(scene, getCapSkin('vintage_cola'), [0.22, halfH, -0.44], {
          rotY: -0.25,
          ringColor: 0xf43f5e,
          ringOpacity: 0.86,
          beacon: true,
        });
        createCapProp(scene, getCapSkin('kampung_sarsi'), [-0.88, halfH, -0.05], { rotY: 0.7 });
        createCapProp(scene, getCapSkin('jade_dragon'), [0.92, halfH, 0.14], { rotY: -0.5 });
        createCapProp(scene, getCapSkin('retro_oren'), [0.55, halfH, -1.08], { rotY: 0.2 });
        addAimTrajectory(
          scene,
          new THREE.Vector3(-0.18, 0.06, 0.5),
          new THREE.Vector3(0.22, 0.08, -0.44),
          0.22,
          0x22d3ee
        );
      },
    },
    {
      kind: 'jamban',
      arenaId: 'tanah_lapang',
      camPos: [-0.32, 0.68, 2.15],
      lookAt: [0.04, 0.26, -0.35],
      fov: 41,
      populate: (scene) => {
        createCapProp(scene, getCapSkin('championship_gold'), [-0.15, halfH, 0.68], {
          rotY: 0.2,
          ringColor: 0xfacc15,
          ringOpacity: 0.92,
        });
        // Tight center 3-cap Jamban stack
        createCapProp(scene, getCapSkin('vintage_cola'), [-0.14, halfH, -0.34], {
          rotY: -0.3,
          ringColor: 0xf97316,
          ringOpacity: 0.62,
        });
        createCapProp(scene, getCapSkin('jade_dragon'), [0.24, halfH, -0.38], {
          rotY: 0.6,
          ringColor: 0xf97316,
          ringOpacity: 0.62,
        });
        createCapProp(scene, getCapSkin('retro_oren'), [0.05, halfH + CAP_HEIGHT * 0.95, -0.36], {
          rotY: 0.1,
          tiltX: 0.05,
          tiltZ: -0.05,
          beacon: true,
        });
        createCapProp(scene, getCapSkin('classic_wave'), [0.78, halfH, -0.95], {
          rotY: -0.4,
          ringColor: 0x38bdf8,
          ringOpacity: 0.75,
        });
        addAimTrajectory(
          scene,
          new THREE.Vector3(-0.15, 0.06, 0.54),
          new THREE.Vector3(0.05, 0.22, -0.36),
          0.28,
          0xfacc15
        );
      },
    },
    {
      kind: 'dekat',
      arenaId: 'simen',
      camPos: [-0.22, 0.66, 1.82],
      lookAt: [0.02, 0.18, -0.22],
      fov: 40,
      populate: (scene) => {
        createCapProp(scene, getCapSkin('classic_wave'), [-0.14, halfH, 0.42], {
          rotY: 0.25,
          ringColor: 0x2dd4bf,
          ringOpacity: 0.92,
        });
        createCapProp(scene, getCapSkin('championship_gold'), [0.18, halfH, -0.18], {
          rotY: -0.2,
          ringColor: 0xf43f5e,
          ringOpacity: 0.88,
          beacon: true,
        });
        createCapProp(scene, getCapSkin('vintage_cola'), [-0.48, halfH, -0.08], { rotY: 0.5 });
        createCapProp(scene, getCapSkin('jade_dragon'), [0.54, halfH, 0.12], { rotY: -0.6 });
        createCapProp(scene, getCapSkin('cyber_kopi'), [-0.18, halfH, -0.66], { rotY: 0.8 });
        addAimTrajectory(
          scene,
          new THREE.Vector3(-0.14, 0.06, 0.28),
          new THREE.Vector3(0.18, 0.08, -0.18),
          0.14,
          0x2dd4bf
        );
      },
    },
    {
      kind: 'jauh',
      arenaId: 'kampung',
      camPos: [-0.45, 0.92, 2.55],
      lookAt: [0.08, 0.22, -0.55],
      fov: 42,
      populate: (scene) => {
        createCapProp(scene, getCapSkin('classic_wave'), [-0.36, halfH, 0.86], {
          rotY: 0.35,
          ringColor: 0x22d3ee,
          ringOpacity: 0.9,
        });
        createCapProp(scene, getCapSkin('vintage_cola'), [0.42, halfH, -1.45], {
          rotY: -0.2,
          ringColor: 0xf43f5e,
          ringOpacity: 0.92,
          beacon: true,
        });
        createCapProp(scene, getCapSkin('retro_oren'), [-1.18, halfH, -0.38], { rotY: 0.6 });
        createCapProp(scene, getCapSkin('kampung_sarsi'), [1.05, halfH, -0.18], { rotY: -0.4 });
        createCapProp(scene, getCapSkin('championship_gold'), [-0.62, halfH, -1.62], { rotY: 0.1 });
      addAimTrajectory(
        scene,
        new THREE.Vector3(-0.36, 0.06, 0.72),
        new THREE.Vector3(0.42, 0.08, -1.45),
        0.34,
        0xfb7185
      );
    },
  },
  {
    kind: 'menimbang',
    arenaId: 'kampung',
    camPos: [0.35, 1.85, 3.05],
    lookAt: [0.0, 1.05, -0.15],
    fov: 44,
    populate: (scene) => {
      const skinMat = new THREE.MeshPhysicalMaterial({
        color: 0xf2c29d,
        roughness: 0.65,
        metalness: 0.0,
        sheen: 0.25,
        sheenColor: new THREE.Color(0xffb494),
      });
      const nailMat = new THREE.MeshPhysicalMaterial({
        color: 0xf7ded1,
        roughness: 0.24,
        metalness: 0.02,
      });
      const palm = MenimbangController.buildOpenPalmGroup(skinMat, nailMat);
      palm.scale.set(2.3, 1.9, 2.3);
      palm.position.set(0, 0.72, 0.15);
      scene.add(palm);

      // 2 caught caps sitting in palm + 3 tossed caps arcing above
      createCapProp(scene, getCapSkin('classic_wave'), [-0.04, 0.78, 0.12], { rotY: 0.2 });
      createCapProp(scene, getCapSkin('vintage_cola'), [0.04, 0.91, 0.16], { rotY: -0.35 });
      createCapProp(scene, getCapSkin('championship_gold'), [-0.42, 1.65, -0.12], {
        rotY: 0.6,
        tiltX: 0.42,
        tiltZ: -0.25,
        beacon: true,
      });
      createCapProp(scene, getCapSkin('jade_dragon'), [0.22, 1.92, -0.22], {
        rotY: -0.5,
        tiltX: -0.3,
        tiltZ: 0.35,
      });
      createCapProp(scene, getCapSkin('retro_oren'), [0.56, 1.48, 0.08], {
        rotY: 0.9,
        tiltX: 0.25,
        tiltZ: 0.4,
      });
      addAimTrajectory(
        scene,
        new THREE.Vector3(0, 0.88, 0.12),
        new THREE.Vector3(0.22, 1.88, -0.22),
        0.35,
        0xc084fc
      );
    },
  },
  ]);
}

/**
 * Captures pure scenic 3D renders of all 4 arenas (without bottle caps) for Pilih Arena & Stage previews.
 */
export function captureArenaPosters(
  renderer: THREE.WebGLRenderer
): Partial<Record<ArenaId, string>> {
  return renderSnapshotBatch<ArenaId>(renderer, () => [
    {
      kind: 'kampung',
      arenaId: 'kampung',
      camPos: [0.35, 1.32, 4.35],
      lookAt: [-1.8, 0.95, -6.5],
      fov: 45,
      populate: () => {},
    },
    {
      kind: 'sekolah',
      arenaId: 'sekolah',
      camPos: [-0.35, 1.32, 4.35],
      lookAt: [0.0, 1.05, -6.8],
      fov: 45,
      populate: () => {},
    },
    {
      kind: 'tanah_lapang',
      arenaId: 'tanah_lapang',
      camPos: [-0.3, 1.25, 4.35],
      lookAt: [0.3, 0.95, -6.8],
      fov: 45,
      populate: () => {},
    },
    {
      kind: 'simen',
      arenaId: 'simen',
      camPos: [0.28, 1.28, 4.25],
      lookAt: [0.0, 1.0, -6.5],
      fov: 45,
      populate: () => {},
    },
    {
      kind: 'kelas',
      arenaId: 'kelas',
      camPos: [0.6, 2.2, 5.2],
      lookAt: [-1.0, 2.8, -11.5],
      fov: 48,
      populate: () => {},
    },
  ]);
}

/**
 * Renders a cute 3D stylized cartoon mesh portrait of the Malaysian kampung kid player
 * with spiky hair ("berambut pacak") holding a miniature ceper cap onto a transparent PNG.
 */
export function capturePlayerAvatarSnapshot(renderer: THREE.WebGLRenderer): string {
  const ssW = 520;
  const ssH = 720;
  const outW = 260;
  const outH = 360;

  const rt = new THREE.WebGLRenderTarget(ssW, ssH, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    depthBuffer: true,
  });

  const origTarget = renderer.getRenderTarget();
  const origClearColor = renderer.getClearColor(new THREE.Color());
  const origClearAlpha = renderer.getClearAlpha();

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const addGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const addMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  try {
    const scene = new THREE.Scene();

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x3b2618, 1.25);
    const key = new THREE.DirectionalLight(0xfff1dc, 2.55);
    key.position.set(2.2, 3.0, 3.6);
    const rimCyan = new THREE.DirectionalLight(0x38bdf8, 2.2);
    rimCyan.position.set(-2.8, 1.8, -2.0);
    const rimWarm = new THREE.DirectionalLight(0xfb923c, 1.5);
    rimWarm.position.set(2.8, 1.2, -2.4);
    scene.add(hemi, key, rimCyan, rimWarm);

    const skinMat = addMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xf4bfa0,
        roughness: 0.56,
        metalness: 0.0,
        clearcoat: 0.06,
        clearcoatRoughness: 0.7,
        sheen: 0.35,
        sheenRoughness: 0.75,
        sheenColor: new THREE.Color(0xff9f80),
      })
    );
    const blushMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xf58478, roughness: 0.72 })
    );
    const noseMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xec9e7d, roughness: 0.52 })
    );
    const earInnerMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xd9866c, roughness: 0.75 })
    );
    const hairMat = addMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x1b1522,
        roughness: 0.48,
        clearcoat: 0.22,
        clearcoatRoughness: 0.45,
      })
    );
    const scleraMat = addMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xfcfcfc,
        roughness: 0.14,
        clearcoat: 0.85,
      })
    );
    const irisMat = addMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x6b2f0b,
        roughness: 0.2,
        clearcoat: 0.9,
      })
    );
    const pupilMat = addMat(
      new THREE.MeshBasicMaterial({ color: 0x09070c })
    );
    const glintMat = addMat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const mouthCavityMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0x451218, roughness: 0.85 })
    );
    const toothMat = addMat(
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 0.5 })
    );
    const tongueMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.65 })
    );
    const shirtMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.74 })
    );
    const collarMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.58 })
    );

    const hero = new THREE.Group();
    hero.rotation.y = 0.22;

    const addPart = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number],
      scale: [number, number, number] = [1, 1, 1],
      rot: [number, number, number] = [0, 0, 0]
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(...pos);
      m.scale.set(...scale);
      m.rotation.set(...rot);
      parent.add(m);
      return m;
    };

    // 1. Torso, yellow collar & shoulders
    addPart(hero, addGeo(new THREE.CylinderGeometry(0.27, 0.34, 0.92, 24)), shirtMat, [0, -0.34, 0], [1.28, 1, 0.82]);
    addPart(hero, addGeo(new THREE.SphereGeometry(0.29, 24, 16)), shirtMat, [0, 0.06, 0], [1.24, 0.58, 0.82]);
    addPart(hero, addGeo(new THREE.TorusGeometry(0.185, 0.044, 14, 28)), collarMat, [0, 0.145, 0.02], [1, 1, 1], [Math.PI * 0.48, 0, 0]);
    addPart(hero, addGeo(new THREE.CylinderGeometry(0.115, 0.138, 0.26, 20)), skinMat, [0, 0.26, 0]);

    // 2. Left relaxed arm & right raised hand holding miniature ceper
    addPart(hero, addGeo(new THREE.SphereGeometry(0.13, 16, 14)), shirtMat, [-0.36, 0.04, 0], [1, 1.15, 0.95]);
    addPart(hero, addGeo(new THREE.CapsuleGeometry(0.088, 0.36, 8, 16)), shirtMat, [-0.41, -0.16, 0.03], [1, 1, 1], [0, 0, 0.16]);
    addPart(hero, addGeo(new THREE.CapsuleGeometry(0.065, 0.38, 8, 14)), skinMat, [-0.47, -0.46, 0.06], [1, 1, 1], [0.1, 0, 0.12]);

    addPart(hero, addGeo(new THREE.SphereGeometry(0.13, 16, 14)), shirtMat, [0.36, 0.04, 0.02], [1, 1.15, 0.95]);
    addPart(hero, addGeo(new THREE.CapsuleGeometry(0.088, 0.32, 8, 16)), shirtMat, [0.43, -0.12, 0.08], [1, 1, 1], [-0.45, 0, -0.24]);
    addPart(hero, addGeo(new THREE.CapsuleGeometry(0.062, 0.34, 8, 14)), skinMat, [0.51, 0.06, 0.28], [1, 1, 1], [-0.75, 0, 0.14]);
    addPart(hero, addGeo(new THREE.SphereGeometry(0.082, 16, 14)), skinMat, [0.48, 0.26, 0.42], [0.95, 1.1, 0.85]);

    const capTex = getCapTextures(getCapSkin('vintage_cola'));
    const capGeo = createBottleCapGeometry();
    addGeo(capGeo.shell);
    addGeo(capGeo.liner);
    const capShellMat = addMat(
      new THREE.MeshStandardMaterial({
        map: capTex.map,
        roughness: 0.38,
        metalness: 0.72,
        side: THREE.DoubleSide,
      })
    );
    const capLinerMat = addMat(
      new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.8 })
    );
    const miniCap = new THREE.Group();
    miniCap.add(new THREE.Mesh(capGeo.shell, capShellMat), new THREE.Mesh(capGeo.liner, capLinerMat));
    miniCap.position.set(0.45, 0.36, 0.47);
    miniCap.scale.setScalar(0.34);
    miniCap.rotation.set(1.22, -0.28, 0.18);
    hero.add(miniCap);

    // 3. Head, chubby cheeks, blush, nose, ears & cute big wide smile
    const head = new THREE.Group();
    head.position.set(0, 0.72, 0.02);
    hero.add(head);

    addPart(head, addGeo(new THREE.SphereGeometry(0.45, 36, 28)), skinMat, [0, 0.03, 0], [1.03, 1.05, 0.96]);
    addPart(head, addGeo(new THREE.SphereGeometry(0.38, 28, 20)), skinMat, [0, -0.14, 0.07], [1.08, 0.78, 0.92]);

    for (const s of [-1, 1] as const) {
      addPart(head, addGeo(new THREE.SphereGeometry(0.11, 20, 14)), blushMat, [s * 0.25, -0.12, 0.355], [1.18, 0.74, 0.35], [0, s * 0.38, 0]);
      addPart(head, addGeo(new THREE.SphereGeometry(0.11, 18, 14)), skinMat, [s * 0.45, -0.02, -0.02], [0.55, 1.12, 0.72], [0, -s * 0.22, s * 0.12]);
      addPart(head, addGeo(new THREE.SphereGeometry(0.068, 14, 12)), earInnerMat, [s * 0.435, -0.02, 0.015], [0.45, 0.95, 0.52]);
    }

    // Cute upturned button nose
    addPart(head, addGeo(new THREE.SphereGeometry(0.078, 20, 16)), noseMat, [0, -0.07, 0.44], [1.16, 0.88, 0.94]);

    // Expressive sparkling eyes & eyebrows
    const eyeSphereGeo = addGeo(new THREE.SphereGeometry(0.126, 24, 20));
    const irisGeo = addGeo(new THREE.SphereGeometry(0.084, 20, 16));
    const pupilGeo = addGeo(new THREE.SphereGeometry(0.05, 16, 14));
    const glintGeo1 = addGeo(new THREE.SphereGeometry(0.023, 12, 10));
    const glintGeo2 = addGeo(new THREE.SphereGeometry(0.012, 10, 8));
    const browGeo = addGeo(new THREE.CapsuleGeometry(0.022, 0.14, 6, 12));

    for (const s of [-1, 1] as const) {
      const ex = s * 0.165;
      addPart(head, eyeSphereGeo, scleraMat, [ex, 0.05, 0.365], [0.92, 1.14, 0.62], [0, s * 0.14, 0]);
      addPart(head, irisGeo, irisMat, [ex - s * 0.008, 0.05, 0.422], [0.94, 1.08, 0.42]);
      addPart(head, pupilGeo, pupilMat, [ex - s * 0.01, 0.05, 0.448], [0.94, 1.08, 0.38]);
      addPart(head, glintGeo1, glintMat, [ex + 0.032, 0.095, 0.465]);
      addPart(head, glintGeo2, glintMat, [ex - 0.03, 0.015, 0.462]);
      addPart(head, browGeo, hairMat, [ex, 0.215, 0.38], [1, 1, 0.85], [0.18, s * 0.18, Math.PI * 0.5 - s * 0.18]);
    }

    // Happy wide toothy grin
    addPart(head, addGeo(new THREE.SphereGeometry(0.155, 22, 16)), mouthCavityMat, [0, -0.225, 0.345], [1.24, 0.64, 0.45], [-0.15, 0, 0]);
    addPart(head, addGeo(new THREE.CapsuleGeometry(0.036, 0.18, 6, 12)), toothMat, [0, -0.185, 0.402], [1, 1, 0.55], [0, 0, Math.PI * 0.5]);
    addPart(head, addGeo(new THREE.SphereGeometry(0.072, 16, 12)), tongueMat, [0, -0.265, 0.388], [1.18, 0.48, 0.45]);

    // 4. Sculpted hair cap + dynamic spiky "rambut pacak" tufts
    addPart(head, addGeo(new THREE.SphereGeometry(0.468, 32, 24)), hairMat, [0, 0.08, -0.04], [1.04, 0.96, 1.0]);
    addPart(head, addGeo(new THREE.SphereGeometry(0.32, 20, 16)), hairMat, [0, 0.22, -0.18], [1.12, 0.88, 0.96]);

    const spikes: Array<{
      pos: [number, number, number];
      rot: [number, number, number];
      r: number;
      len: number;
    }> = [
      { pos: [0, 0.56, 0.12], rot: [0.35, 0, -0.06], r: 0.14, len: 0.52 },
      { pos: [-0.14, 0.54, 0.15], rot: [0.42, 0, 0.32], r: 0.13, len: 0.48 },
      { pos: [0.15, 0.53, 0.13], rot: [0.38, 0, -0.34], r: 0.13, len: 0.49 },
      { pos: [-0.26, 0.46, 0.14], rot: [0.46, 0, 0.62], r: 0.115, len: 0.42 },
      { pos: [0.27, 0.46, 0.11], rot: [0.42, 0, -0.64], r: 0.115, len: 0.43 },
      { pos: [-0.06, 0.59, -0.06], rot: [-0.1, 0, 0.16], r: 0.15, len: 0.56 },
      { pos: [0.1, 0.57, -0.08], rot: [-0.14, 0, -0.22], r: 0.14, len: 0.53 },
      { pos: [-0.25, 0.51, -0.06], rot: [-0.08, 0, 0.55], r: 0.13, len: 0.47 },
      { pos: [0.26, 0.49, -0.08], rot: [-0.12, 0, -0.58], r: 0.13, len: 0.46 },
      { pos: [0.02, 0.44, 0.3], rot: [0.76, 0, -0.14], r: 0.1, len: 0.34 },
      { pos: [-0.13, 0.41, 0.32], rot: [0.8, 0, 0.28], r: 0.095, len: 0.32 },
      { pos: [0.16, 0.4, 0.3], rot: [0.78, 0, -0.34], r: 0.095, len: 0.32 },
      { pos: [-0.36, 0.32, 0.06], rot: [0.12, 0, 1.05], r: 0.105, len: 0.36 },
      { pos: [0.36, 0.31, 0.05], rot: [0.12, 0, -1.05], r: 0.105, len: 0.36 },
      { pos: [0, 0.51, -0.26], rot: [-0.45, 0, 0], r: 0.14, len: 0.48 },
    ];
    for (const sp of spikes) {
      addPart(head, addGeo(new THREE.ConeGeometry(sp.r, sp.len, 12)), hairMat, sp.pos, [1, 1, 0.85], sp.rot);
    }

    // Cute sideburns
    for (const s of [-1, 1] as const) {
      addPart(head, addGeo(new THREE.ConeGeometry(0.055, 0.2, 8)), hairMat, [s * 0.41, 0.04, 0.12], [0.65, 1, 0.85], [0.22, 0, s * 2.85]);
    }

    scene.add(hero);

    const cam = new THREE.PerspectiveCamera(38, ssW / ssH, 0.1, 20);
    cam.position.set(0.0, 0.48, 3.65);
    cam.lookAt(0.06, 0.42, 0.0);
    cam.updateMatrixWorld();

    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(scene, cam);

    const raw = new Uint8Array(ssW * ssH * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, ssW, ssH, raw);

    const hiCanvas = document.createElement('canvas');
    hiCanvas.width = ssW;
    hiCanvas.height = ssH;
    const hiCtx = hiCanvas.getContext('2d')!;
    const imgData = hiCtx.createImageData(ssW, ssH);
    const dst = imgData.data;

    for (let y = 0; y < ssH; y++) {
      const srcRow = (ssH - 1 - y) * ssW * 4;
      const dstRow = y * ssW * 4;
      for (let x = 0; x < ssW; x++) {
        const s = srcRow + x * 4;
        const d = dstRow + x * 4;
        const a = raw[s + 3];
        if (a === 0) {
          dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0;
        } else {
          dst[d] = Math.min(255, Math.round(Math.pow(raw[s] / 255, 1 / 2.2) * 255));
          dst[d + 1] = Math.min(255, Math.round(Math.pow(raw[s + 1] / 255, 1 / 2.2) * 255));
          dst[d + 2] = Math.min(255, Math.round(Math.pow(raw[s + 2] / 255, 1 / 2.2) * 255));
          dst[d + 3] = a;
        }
      }
    }
    hiCtx.putImageData(imgData, 0, 0);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext('2d')!;
    outCtx.drawImage(hiCanvas, 0, 0, outW, outH);
    return outCanvas.toDataURL('image/png');
  } finally {
    renderer.setRenderTarget(origTarget);
    renderer.setClearColor(origClearColor, origClearAlpha);
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    rt.dispose();
  }
}

