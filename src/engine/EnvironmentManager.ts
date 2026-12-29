import * as THREE from 'three';
import { ArenaDefinition, ArenaId } from '../types/game';
import { getGroundTextures } from './ProceduralTextures';
import { isMobileDevice } from '../utils/device';

export class EnvironmentManager {
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private envGroup = new THREE.Group();

  private dirLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.PointLight;
  private envRtCache = new Map<ArenaId, THREE.WebGLRenderTarget>();
  private pmrem: THREE.PMREMGenerator;
  private fireflyMesh: THREE.InstancedMesh | null = null;
  private fireflyDummy = new THREE.Object3D();
  private fireflyAccum = 0;
  private currentQuality: 'high' | 'medium' | 'low' = isMobileDevice() ? 'medium' : 'high';
  private decorativeLights: Array<{ light: THREE.PointLight; baseIntensity: number }> = [];
  private fireflyData: Array<{
    baseX: number;
    baseY: number;
    baseZ: number;
    phase: number;
    speed: number;
    radius: number;
  }> = [];
  private senjaTime = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.8);
    this.scene.add(this.hemiLight);

    const initialShadowSize = isMobileDevice() ? 512 : 2048;
    this.dirLight = new THREE.DirectionalLight(0xfff5e4, 2.9);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(initialShadowSize, initialShadowSize);
    this.dirLight.shadow.camera.near = 1;
    this.dirLight.shadow.camera.far = 48;
    const d = 11;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.dirLight.shadow.bias = -0.00045;
    this.scene.add(this.dirLight);

    this.rimLight = new THREE.PointLight(0xffa94d, 4.2, 30);
    this.rimLight.position.set(-7, 6.5, -7);
    this.scene.add(this.rimLight);

    this.scene.add(this.envGroup);
  }

  public setGraphicsQuality(quality: 'high' | 'medium' | 'low'): void {
    this.currentQuality = quality;
    const mobile = isMobileDevice();

    if (quality === 'low') {
      this.renderer.setPixelRatio(1);
      this.renderer.shadowMap.enabled = false;
      this.dirLight.castShadow = false;
      this.dirLight.shadow.map?.dispose();
      this.dirLight.shadow.map = null;
      this.renderer.shadowMap.needsUpdate = true;
      this.applyLightingTier();
      return;
    }

    const size = quality === 'high' ? (mobile ? 1024 : 2048) : mobile ? 512 : 1024;
    const maxDpr = quality === 'high' ? (mobile ? 1.25 : 2) : mobile ? 1 : 1.5;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type =
      quality === 'high' && !mobile ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.dirLight.castShadow = true;
    if (this.dirLight.shadow.mapSize.x !== size) {
      this.dirLight.shadow.mapSize.set(size, size);
      this.dirLight.shadow.map?.dispose();
      this.dirLight.shadow.map = null;
    }
    this.renderer.shadowMap.needsUpdate = true;
    this.applyLightingTier();
  }

  private applyLightingTier(): void {
    const mobile = isMobileDevice();
    const disableDecorLights =
      this.currentQuality === 'low' || (mobile && this.currentQuality === 'medium');

    this.rimLight.intensity = disableDecorLights ? 0 : mobile ? 2.8 : 4.2;
    for (const item of this.decorativeLights) {
      item.light.intensity = disableDecorLights
        ? 0
        : mobile
          ? item.baseIntensity * 0.72
          : item.baseIntensity;
    }
    if (this.fireflyMesh) {
      this.fireflyMesh.visible = this.currentQuality !== 'low';
    }
  }

  private registerDecorativeLight(light: THREE.PointLight, baseIntensity: number): void {
    this.decorativeLights.push({ light, baseIntensity });
  }

  public setShadowQuality(high: boolean): void {
    this.setGraphicsQuality(high ? 'high' : 'medium');
  }

  public loadArena(arena: ArenaDefinition): void {
    this.fireflyMesh = null;
    this.fireflyData = [];
    this.decorativeLights = [];
    this.clearGroup(this.envGroup);

    this.scene.background = new THREE.Color(arena.fogColor);
    this.scene.fog = new THREE.FogExp2(arena.fogColor, arena.id === 'kelas' ? 0.0045 : 0.0175);

    this.dirLight.color.set(arena.sunColor);
    this.dirLight.intensity = arena.sunIntensity;
    this.dirLight.position.set(...arena.sunPosition);

    this.hemiLight.color.set(arena.skyTopColor);
    this.hemiLight.groundColor.set(arena.ambientColor);
    this.hemiLight.intensity = arena.ambientIntensity;

    this.rimLight.color.set(arena.id === 'kelas' ? 0xdbeafe : 0xffa94d);
    this.rimLight.intensity = arena.id === 'kelas' ? 1.8 : 4.2;

    this.updateEnvMap(arena);
    if (arena.id !== 'kelas') {
      this.buildSunsetSkyDome(arena);
    }

    const textures = getGroundTextures(arena.id);
    const groundGeo = new THREE.PlaneGeometry(60, 60);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({
      map: textures.map,
      roughnessMap: textures.roughnessMap,
      bumpMap: textures.bumpMap,
      bumpScale: arena.id === 'simen' ? 0.015 : arena.id === 'kelas' ? 0.018 : 0.028,
      roughness: arena.id === 'simen' ? 0.52 : arena.id === 'kelas' ? 0.84 : 0.92,
      metalness: 0.02,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.receiveShadow = true;
    this.envGroup.add(ground);

    // Subtle uneven outer terrain ring around the fair playing circle for organic realism
    if (arena.id === 'kampung' || arena.id === 'tanah_lapang') {
      this.buildUnevenOuterTerrain(arena);
    }

    this.buildArenaBoundary(arena);
    if (arena.id !== 'kelas') {
      this.buildDistantHorizon(arena);
    }

    if (arena.id === 'kampung') {
      this.buildKampungProps(arena.arenaRadius);
    } else if (arena.id === 'sekolah') {
      this.buildSekolahProps(arena.arenaRadius);
    } else if (arena.id === 'tanah_lapang') {
      this.buildTanahLapangProps(arena.arenaRadius);
    } else if (arena.id === 'kelas') {
      this.buildKelasProps(arena.arenaRadius);
    } else {
      this.buildSimenProps(arena.arenaRadius);
    }

    if (arena.id !== 'kelas') {
      this.buildFireflies(arena.arenaRadius);
    }
    this.applyLightingTier();
  }

  /** Pre-compiles WebGL shaders for the loaded arena while hidden behind a transition screen. */
  public warmupShaders(camera: THREE.Camera): void {
    this.renderer.compile(this.scene, camera);
  }

  public update(dt: number): void {
    if (!this.fireflyMesh || !this.fireflyMesh.visible || this.fireflyData.length === 0) return;
    const clampedDt = Math.min(dt, 0.05);
    this.senjaTime += clampedDt;
    if (isMobileDevice()) {
      this.fireflyAccum += clampedDt;
      if (this.fireflyAccum < 0.04) return;
      this.fireflyAccum = 0;
    }
    const dummy = this.fireflyDummy;
    for (let i = 0; i < this.fireflyData.length; i++) {
      const f = this.fireflyData[i];
      const t = this.senjaTime * f.speed + f.phase;
      dummy.position.set(
        f.baseX + Math.cos(t) * f.radius,
        f.baseY + Math.sin(t * 1.45) * 0.28,
        f.baseZ + Math.sin(t * 0.85) * f.radius
      );
      const pulse = 0.65 + 0.5 * Math.sin(t * 2.8 + i);
      dummy.scale.setScalar(Math.max(0.25, pulse));
      dummy.updateMatrix();
      this.fireflyMesh.setMatrixAt(i, dummy.matrix);
    }
    this.fireflyMesh.instanceMatrix.needsUpdate = true;
  }

  private buildUnevenOuterTerrain(arena: ArenaDefinition): void {
    const startR = arena.arenaRadius + 2.4;
    const outerGeo = new THREE.RingGeometry(startR, 22, 64, 10);
    outerGeo.rotateX(-Math.PI / 2);
    const pos = outerGeo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const dist = Math.hypot(x, z);
      const fade = Math.min(1, Math.max(0, (dist - (startR + 0.5)) / 3.5));
      const bump =
        (Math.sin(x * 0.7) * Math.cos(z * 0.65) * 0.16 +
          Math.sin(x * 1.9 + z * 1.4) * 0.06) *
        fade;
      pos.setY(i, Math.max(-0.02, bump));
    }
    outerGeo.computeVertexNormals();

    const textures = getGroundTextures(arena.id);
    const mat = new THREE.MeshStandardMaterial({
      map: textures.map,
      roughnessMap: textures.roughnessMap,
      bumpMap: textures.bumpMap,
      bumpScale: 0.03,
      roughness: 0.95,
    });
    const mesh = new THREE.Mesh(outerGeo, mat);
    mesh.receiveShadow = true;
    this.envGroup.add(mesh);
  }

  private updateEnvMap(arena: ArenaDefinition): void {
    const cached = this.envRtCache.get(arena.id);
    if (cached) {
      this.scene.environment = cached.texture;
      return;
    }

    const texSize = isMobileDevice() || this.currentQuality === 'low' ? 64 : 128;
    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(20, 20, 14);
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = texSize;
    skyCanvas.height = texSize;
    const ctx = skyCanvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 0, texSize);
    grad.addColorStop(0, arena.skyTopColor);
    grad.addColorStop(0.32, '#7c3a58');
    grad.addColorStop(0.56, arena.skyBottomColor);
    grad.addColorStop(0.74, '#fed7aa');
    grad.addColorStop(1, '#292028');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, texSize, texSize);

    ctx.fillStyle = '#fff3d6';
    ctx.beginPath();
    ctx.arc(texSize * 0.5, texSize * 0.45, texSize * 0.095, 0, Math.PI * 2);
    ctx.fill();

    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyMesh = new THREE.Mesh(
      skyGeo,
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide })
    );
    envScene.add(skyMesh);

    const nextRt = this.pmrem.fromScene(envScene, 0.03);
    this.envRtCache.set(arena.id, nextRt);
    this.scene.environment = nextRt.texture;
    skyGeo.dispose();
    skyTex.dispose();
  }

  private buildSunsetSkyDome(arena: ArenaDefinition): void {
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 512;
    skyCanvas.height = 256;
    const ctx = skyCanvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, arena.skyTopColor);
    grad.addColorStop(0.28, '#6d355a');
    grad.addColorStop(0.46, '#c2594a');
    grad.addColorStop(0.56, arena.skyBottomColor);
    grad.addColorStop(0.64, '#fde68a');
    grad.addColorStop(1, arena.fogColor);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    // Subtle upper twilight stars
    for (let i = 0; i < 65; i++) {
      const sx = ((i * 97) % 500) + 6;
      const sy = ((i * 43) % 72) + 8;
      const alpha = 0.28 + ((i * 19) % 45) / 100;
      ctx.fillStyle = `rgba(255, 244, 214, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (i % 3 === 0 ? 1.3 : 0.8), 0, Math.PI * 2);
      ctx.fill();
    }

    // Soft rose-gold dusk clouds near horizon
    for (let i = 0; i < 18; i++) {
      const cx = ((i * 73) % 480) + 16;
      const cy = 96 + (i % 5) * 10;
      const w = 44 + (i % 4) * 18;
      const h = 7 + (i % 3) * 3;
      const cloudGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, w);
      cloudGrad.addColorStop(0, 'rgba(254, 215, 170, 0.32)');
      cloudGrad.addColorStop(0.5, 'rgba(251, 146, 60, 0.16)');
      cloudGrad.addColorStop(1, 'rgba(251, 146, 60, 0)');
      ctx.fillStyle = cloudGrad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, w, h, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const skyMat = new THREE.MeshBasicMaterial({
      map: skyTex,
      side: THREE.BackSide,
      fog: false,
      depthWrite: false,
    });
    skyMat.userData.disposeMap = true;
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(52, 32, 20), skyMat);
    this.envGroup.add(skyDome);

    // Warm setting sun disc and dusk halo aligned with directional light angle
    const sunDir = new THREE.Vector3(...arena.sunPosition).normalize();
    const sunPos = sunDir.clone().multiplyScalar(43);
    sunPos.y = Math.max(8.5, sunPos.y * 0.85);

    const sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(2.8, 32),
      new THREE.MeshBasicMaterial({
        color: 0xffedd5,
        fog: false,
        transparent: true,
        opacity: 0.96,
      })
    );
    sunDisc.position.copy(sunPos);
    sunDisc.lookAt(0, 0, 0);
    this.envGroup.add(sunDisc);

    const halo = new THREE.Mesh(
      new THREE.CircleGeometry(6.4, 32),
      new THREE.MeshBasicMaterial({
        color: 0xfb923c,
        fog: false,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      })
    );
    halo.position.copy(sunPos).multiplyScalar(0.99);
    halo.lookAt(0, 0, 0);
    this.envGroup.add(halo);
  }

  private buildDistantHorizon(arena: ArenaDefinition): void {
    const hillMat = new THREE.MeshStandardMaterial({
      color: arena.id === 'sekolah' ? 0x2d2a3d : 0x2b232a,
      roughness: 0.96,
    });
    const bushMat = new THREE.MeshStandardMaterial({
      color: arena.id === 'simen' ? 0x3b2f2f : 0x29381f,
      roughness: 0.95,
    });

    const hillCount = 16;
    for (let i = 0; i < hillCount; i++) {
      const a = (i / hillCount) * Math.PI * 2 + 0.14;
      const dist = 25 + (i % 3) * 3.5;
      const r = 4.2 + (i % 4) * 1.4;
      const hill = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), hillMat);
      hill.position.set(Math.cos(a) * dist, -0.6, Math.sin(a) * dist);
      hill.scale.set(1.4, 0.42 + (i % 3) * 0.14, 1.2);
      this.envGroup.add(hill);
    }

    const bushCount = 26;
    for (let i = 0; i < bushCount; i++) {
      const a = (i / bushCount) * Math.PI * 2;
      const dist = arena.arenaRadius + 7.2 + (i % 5) * 1.4;
      const sz = 0.75 + (i % 4) * 0.32;
      const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(sz, 1), bushMat);
      bush.position.set(Math.cos(a) * dist, sz * 0.42, Math.sin(a) * dist);
      bush.scale.set(1.25, 0.78, 1.15);
      bush.castShadow = true;
      bush.receiveShadow = true;
      this.envGroup.add(bush);
    }
  }

  private buildArenaBoundary(arena: ArenaDefinition): void {
    const r = arena.arenaRadius;
    const ringGeo = new THREE.RingGeometry(r - 0.065, r + 0.065, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const color =
      arena.id === 'kampung'
        ? 0xfef3c7
        : arena.id === 'sekolah'
          ? 0xf8fafc
          : arena.id === 'tanah_lapang'
            ? 0xfde68a
            : arena.id === 'kelas'
              ? 0xf59e0b
              : 0xf59e0b;

    const ringMat = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.008;
    ring.receiveShadow = true;
    this.envGroup.add(ring);

    const centerGeo = new THREE.RingGeometry(0.13, 0.19, 32);
    centerGeo.rotateX(-Math.PI / 2);
    const center = new THREE.Mesh(centerGeo, ringMat);
    center.position.y = 0.008;
    this.envGroup.add(center);
  }

  private addStonesAndGrass(radius: number, stoneCount: number, grassCount: number, grassColor: number): void {
    const lightweight = isMobileDevice() || this.currentQuality === 'low';
    const actualStones = lightweight ? Math.round(stoneCount * 0.5) : stoneCount;
    const actualGrass = lightweight ? Math.round(grassCount * 0.45) : grassCount;

    const stoneGeo = new THREE.DodecahedronGeometry(0.08, 0);
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x78716c, roughness: 0.9 });
    const stones = new THREE.InstancedMesh(stoneGeo, stoneMat, actualStones);
    stones.castShadow = !lightweight;
    stones.receiveShadow = true;
    const dummy = new THREE.Object3D();

    for (let i = 0; i < actualStones; i++) {
      const a = (i / actualStones) * Math.PI * 2 + Math.sin(i * 3.1) * 0.3;
      const dist = radius + 0.4 + (i % 9) * 0.52;
      dummy.position.set(Math.cos(a) * dist, 0.03, Math.sin(a) * dist);
      dummy.rotation.set(i * 0.7, i * 1.3, 0);
      const s = 0.55 + (i % 5) * 0.24;
      dummy.scale.set(s * 1.25, s * 0.6, s);
      dummy.updateMatrix();
      stones.setMatrixAt(i, dummy.matrix);
    }
    this.envGroup.add(stones);

    const grassGeo = new THREE.ConeGeometry(0.055, 0.44, 4);
    grassGeo.translate(0, 0.22, 0);
    const grassMat = new THREE.MeshStandardMaterial({ color: grassColor, roughness: 0.86 });
    const grass = new THREE.InstancedMesh(grassGeo, grassMat, actualGrass);
    grass.castShadow = !lightweight;
    for (let i = 0; i < actualGrass; i++) {
      const a = (i / actualGrass) * Math.PI * 2 + Math.cos(i) * 0.25;
      const dist = radius + 0.65 + (i % 11) * 0.62;
      dummy.position.set(Math.cos(a) * dist, 0, Math.sin(a) * dist);
      dummy.rotation.set((Math.sin(i) - 0.5) * 0.28, i * 0.9, (Math.cos(i) - 0.5) * 0.28);
      const s = 0.75 + (i % 4) * 0.28;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      grass.setMatrixAt(i, dummy.matrix);
    }
    this.envGroup.add(grass);
  }

  private addCozyDuskLanterns(
    positions: Array<[number, number]>,
    poleHeight: number,
    lightIndices: number[]
  ): void {
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
    const capMat = new THREE.MeshStandardMaterial({ color: 0x3b2314, roughness: 0.78 });
    const glowMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xff9f1c,
      emissiveIntensity: 2.3,
      roughness: 0.25,
    });

    positions.forEach(([lx, lz], idx) => {
      const group = new THREE.Group();
      group.position.set(lx, 0, lz);

      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.055, 0.075, poleHeight, 8),
        woodMat
      );
      post.position.y = poleHeight * 0.5;
      post.castShadow = true;
      group.add(post);

      const globe = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.1, 0.24, 8), glowMat);
      globe.position.y = poleHeight + 0.08;
      group.add(globe);

      const roof = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.15, 8), capMat);
      roof.position.y = poleHeight + 0.26;
      roof.castShadow = true;
      group.add(roof);

      if (lightIndices.includes(idx)) {
        const pt = new THREE.PointLight(0xffa43b, 4.6, 13, 1.45);
        pt.position.y = poleHeight + 0.1;
        this.registerDecorativeLight(pt, 4.6);
        group.add(pt);
      }

      this.envGroup.add(group);
    });
  }

  private buildCoconutPalm(
    x: number,
    z: number,
    scale = 1,
    lean = 0.22,
    rotY = 0
  ): void {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = rotY;
    group.scale.setScalar(scale);

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4c35, roughness: 0.92 });
    const leafMat = new THREE.MeshStandardMaterial({
      color: 0x3f6212,
      roughness: 0.82,
      side: THREE.DoubleSide,
    });
    const nutMat = new THREE.MeshStandardMaterial({ color: 0x4d341f, roughness: 0.85 });

    const segments = 6;
    let curY = 0;
    let curX = 0;
    for (let i = 0; i < segments; i++) {
      const rBot = 0.22 - i * 0.02;
      const rTop = 0.2 - i * 0.02;
      const segLen = 0.72;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, segLen, 7), trunkMat);
      const tilt = lean * (i * 0.22);
      curX += Math.sin(tilt) * segLen * 0.5;
      curY += Math.cos(tilt) * segLen * 0.5;
      seg.position.set(curX, curY, 0);
      seg.rotation.z = -tilt;
      seg.castShadow = true;
      group.add(seg);
      curX += Math.sin(tilt) * segLen * 0.5;
      curY += Math.cos(tilt) * segLen * 0.5;
    }

    const crown = new THREE.Group();
    crown.position.set(curX, curY, 0);
    for (let c = 0; c < 3; c++) {
      const ca = (c / 3) * Math.PI * 2;
      const nut = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), nutMat);
      nut.position.set(Math.cos(ca) * 0.2, -0.14, Math.sin(ca) * 0.2);
      crown.add(nut);
    }

    const frondCount = 7;
    for (let f = 0; f < frondCount; f++) {
      const fa = (f / frondCount) * Math.PI * 2 + 0.2;
      const frondGroup = new THREE.Group();
      frondGroup.rotation.y = fa;

      const inner = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.05, 0.42), leafMat);
      inner.position.set(0.62, 0.14, 0);
      inner.rotation.z = 0.18;
      inner.castShadow = true;
      frondGroup.add(inner);

      const outer = new THREE.Mesh(new THREE.ConeGeometry(0.28, 1.35, 4), leafMat);
      outer.rotation.z = -Math.PI / 2 - 0.35;
      outer.position.set(1.55, -0.08, 0);
      outer.scale.set(0.35, 1, 1.15);
      outer.castShadow = true;
      frondGroup.add(outer);

      crown.add(frondGroup);
    }

    group.add(crown);
    this.envGroup.add(group);
  }

  private buildRumahKampung(x: number, z: number, rotY: number): void {
    const house = new THREE.Group();
    house.position.set(x, 0, z);
    house.rotation.y = rotY;

    const timberDark = new THREE.MeshStandardMaterial({ color: 0x4b2e1b, roughness: 0.9 });
    const plankWarm = new THREE.MeshStandardMaterial({ color: 0x7c4a2d, roughness: 0.86 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x7c2d12, roughness: 0.78 });
    const windowGlow = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xffa73b,
      emissiveIntensity: 1.85,
      roughness: 0.3,
    });

    // Wooden stilts (tiang)
    for (const sx of [-2.1, 0, 2.1]) {
      for (const sz of [-1.45, 1.45]) {
        const stilt = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.1, 0.22), timberDark);
        stilt.position.set(sx, 0.55, sz);
        stilt.castShadow = true;
        house.add(stilt);
      }
    }

    // Floor deck & body
    const deck = new THREE.Mesh(new THREE.BoxGeometry(5.1, 0.18, 3.6), timberDark);
    deck.position.set(0, 1.12, 0.15);
    deck.castShadow = true;
    deck.receiveShadow = true;
    house.add(deck);

    const body = new THREE.Mesh(new THREE.BoxGeometry(4.6, 2.1, 3.0), plankWarm);
    body.position.set(0, 2.25, -0.1);
    body.castShadow = true;
    body.receiveShadow = true;
    house.add(body);

    // Pitched attap/zinc bumbung
    const leftSlope = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.14, 2.4), roofMat);
    leftSlope.position.set(0, 3.72, -0.95);
    leftSlope.rotation.x = -0.45;
    leftSlope.castShadow = true;
    house.add(leftSlope);

    const rightSlope = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.14, 2.4), roofMat);
    rightSlope.position.set(0, 3.72, 0.85);
    rightSlope.rotation.x = 0.45;
    rightSlope.castShadow = true;
    house.add(rightSlope);

    // Glowing cozy front windows & veranda lantern
    for (const wx of [-1.3, 1.3]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.92, 0.08), windowGlow);
      win.position.set(wx, 2.35, 1.41);
      house.add(win);
    }

    const door = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.45, 0.08), timberDark);
    door.position.set(0, 2.05, 1.41);
    house.add(door);

    const stepMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.88 });
    for (let s = 0; s < 3; s++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.14, 0.36), stepMat);
      step.position.set(0, 0.25 + s * 0.3, 2.35 - s * 0.26);
      step.castShadow = true;
      house.add(step);
    }

    const verandaLight = new THREE.PointLight(0xffaa44, 5.2, 14, 1.4);
    verandaLight.position.set(0, 2.55, 2.1);
    this.registerDecorativeLight(verandaLight, 5.2);
    house.add(verandaLight);

    this.envGroup.add(house);
  }

  private buildFireflies(radius: number): void {
    const count = isMobileDevice() ? 16 : 34;
    const geo = new THREE.SphereGeometry(0.042, 6, 6);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.88,
    });
    this.fireflyMesh = new THREE.InstancedMesh(geo, mat, count);
    this.fireflyData = [];
    const dummy = new THREE.Object3D();

    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.sin(i * 2.1) * 0.4;
      const dist = radius + 1.3 + (i % 7) * 1.05;
      const item = {
        baseX: Math.cos(a) * dist,
        baseY: 0.45 + (i % 5) * 0.42,
        baseZ: Math.sin(a) * dist,
        phase: i * 0.91,
        speed: 0.55 + (i % 4) * 0.18,
        radius: 0.35 + (i % 3) * 0.22,
      };
      this.fireflyData.push(item);
      dummy.position.set(item.baseX, item.baseY, item.baseZ);
      dummy.updateMatrix();
      this.fireflyMesh.setMatrixAt(i, dummy.matrix);
    }
    this.envGroup.add(this.fireflyMesh);
  }

  private buildKampungProps(radius: number): void {
    this.addStonesAndGrass(radius, 80, 170, 0x3f6212);

    const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.92 });
    for (let i = -3; i <= 3; i++) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 2.05, 8), woodMat);
      post.position.set(i * 3.1, 1.02, -10.8);
      post.castShadow = true;
      post.receiveShadow = true;
      this.envGroup.add(post);
    }
    for (const ry of [0.85, 1.48]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(20.5, 0.13, 0.11), woodMat);
      rail.position.set(0, ry, -10.7);
      rail.castShadow = true;
      this.envGroup.add(rail);
    }

    // Cozy Rumah Kampung & surrounding palms + dusk bamboo pelita
    this.buildRumahKampung(-radius - 4.6, -radius - 4.8, 0.58);
    this.buildCoconutPalm(radius + 3.8, -radius - 2.6, 1.05, 0.24, -0.5);
    this.buildCoconutPalm(radius + 5.2, 2.8, 0.92, 0.28, -1.9);
    this.buildCoconutPalm(-radius - 4.2, 4.4, 0.98, 0.2, 1.1);
    this.buildCoconutPalm(4.6, -radius - 5.2, 1.12, 0.22, -2.4);

    this.addCozyDuskLanterns(
      [
        [-radius - 2.1, -radius - 1.5],
        [radius + 2.1, -radius - 1.4],
        [-radius - 2.4, 3.2],
        [radius + 2.4, 3.1],
      ],
      1.35,
      [0, 1]
    );
  }

  private buildSekolahProps(radius: number): void {
    this.addStonesAndGrass(radius + 1.8, 35, 95, 0x4d7c0f);

    const curbMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.85 });
    const curb = new THREE.Mesh(new THREE.BoxGeometry(17, 0.26, 0.45), curbMat);
    curb.position.set(0, 0.13, -(radius + 2.8));
    curb.castShadow = true;
    curb.receiveShadow = true;
    this.envGroup.add(curb);

    const lineMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.75 });
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(16, 0.15), lineMat);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(0, 0.006, -(radius + 1.2));
    this.envGroup.add(stripe);

    // Cozy low-poly school corridor block in background with glowing evening lights
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xe7e5e4, roughness: 0.88 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x9a3412, roughness: 0.75 });
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.82 });
    const winGlow = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xffb347,
      emissiveIntensity: 1.75,
      roughness: 0.3,
    });

    const block = new THREE.Group();
    block.position.set(0, 0, -(radius + 6.4));
    const wall = new THREE.Mesh(new THREE.BoxGeometry(13.5, 3.1, 2.4), wallMat);
    wall.position.y = 1.55;
    wall.castShadow = true;
    wall.receiveShadow = true;
    block.add(wall);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(14.4, 0.35, 3.5), roofMat);
    roof.position.set(0, 3.25, 0.25);
    roof.rotation.x = 0.18;
    roof.castShadow = true;
    block.add(roof);

    for (let wx = -4.6; wx <= 4.6; wx += 2.3) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.1, 0.08), winGlow);
      win.position.set(wx, 1.85, 1.22);
      block.add(win);
    }

    for (const px of [-6.0, -2.0, 2.0, 6.0]) {
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.1, 0.22), pillarMat);
      pillar.position.set(px, 1.55, 1.72);
      pillar.castShadow = true;
      block.add(pillar);
    }

    const corridorGlow = new THREE.PointLight(0xffb347, 4.5, 14, 1.4);
    corridorGlow.position.set(0, 2.4, 2.2);
    this.registerDecorativeLight(corridorGlow, 4.5);
    block.add(corridorGlow);
    this.envGroup.add(block);

    // Courtyard trees & dusk lamp posts
    this.buildCoconutPalm(-radius - 4.0, -2.5, 0.96, 0.16, 0.6);
    this.buildCoconutPalm(radius + 4.2, -2.2, 1.0, 0.18, -1.2);
    this.addCozyDuskLanterns(
      [
        [-radius - 2.3, -radius - 1.8],
        [radius + 2.3, -radius - 1.8],
      ],
      2.2,
      [0, 1]
    );
  }

  private buildTanahLapangProps(radius: number): void {
    this.addStonesAndGrass(radius, 95, 210, 0x365314);

    // Natural field boulders outside the boundary
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x57534e, roughness: 0.94 });
    const rockOffsets: Array<[number, number, number]> = [
      [-radius - 2.2, 0.22, -3.5],
      [radius + 2.5, 0.18, -2.0],
      [-radius - 1.8, 0.16, 4.1],
    ];
    for (const [rx, ry, rz] of rockOffsets) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.45, 1), rockMat);
      rock.position.set(rx, ry, rz);
      rock.scale.set(1.3, 0.75, 1.1);
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.envGroup.add(rock);
    }

    // Scenic sunset palm grove + warm bamboo pelita around the field
    this.buildCoconutPalm(-radius - 4.2, -radius - 3.0, 1.15, 0.24, 0.4);
    this.buildCoconutPalm(radius + 4.4, -radius - 3.4, 1.05, 0.26, -0.9);
    this.buildCoconutPalm(radius + 5.0, 3.8, 0.94, 0.2, -2.2);
    this.buildCoconutPalm(-radius - 4.6, 4.5, 1.0, 0.22, 1.6);

    this.addCozyDuskLanterns(
      [
        [-radius - 2.0, -radius - 1.6],
        [radius + 2.0, -radius - 1.6],
        [-radius - 2.6, 2.8],
        [radius + 2.6, 2.8],
      ],
      1.25,
      [0, 1]
    );
  }

  private buildSimenProps(radius: number): void {
    const benchWood = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.65 });
    const metalLeg = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.7 });
    const awningMat = new THREE.MeshStandardMaterial({ color: 0x9a3412, roughness: 0.72 });

    for (const x of [-(radius + 2.8), radius + 2.8]) {
      const plank = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.12, 8.2), benchWood);
      plank.position.set(x, 0.9, 0);
      plank.castShadow = true;
      plank.receiveShadow = true;
      this.envGroup.add(plank);

      for (const lz of [-3.0, 3.0]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.85, 0.12), metalLeg);
        leg.position.set(x, 0.425, lz);
        leg.castShadow = true;
        this.envGroup.add(leg);
      }
    }

    // Cozy canteen veranda awning at back edge with warm dusk lanterns
    const awningGroup = new THREE.Group();
    awningGroup.position.set(0, 0, -(radius + 3.9));
    for (const px of [-4.8, 0, 4.8]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 3.1, 8), metalLeg);
      pole.position.set(px, 1.55, 0);
      pole.castShadow = true;
      awningGroup.add(pole);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.14, 2.8), awningMat);
    roof.position.set(0, 3.12, -0.35);
    roof.rotation.x = 0.2;
    roof.castShadow = true;
    awningGroup.add(roof);
    this.envGroup.add(awningGroup);

    this.buildCoconutPalm(-radius - 4.4, -radius - 2.6, 0.9, 0.18, 0.5);
    this.buildCoconutPalm(radius + 4.4, -radius - 2.6, 0.92, 0.2, -0.8);

    this.addCozyDuskLanterns(
      [
        [-radius - 2.2, -radius - 1.5],
        [radius + 2.2, -radius - 1.5],
        [0, -(radius + 3.6)],
      ],
      2.15,
      [0, 1, 2]
    );
  }

  private buildKelasProps(radius: number): void {
    // True macro classroom proportions: bottle caps (~0.68 wide) sit tiny on the floor amidst life-sized furniture!
    const wallDist = radius + 8.6;
    const wallSpan = wallDist * 2 + 0.6;
    const wallHeight = 11.2;
    const dadoHeight = 3.8;

    const creamWallMat = new THREE.MeshStandardMaterial({ color: 0xe6dcc8, roughness: 0.9 });
    const dadoGreenMat = new THREE.MeshStandardMaterial({ color: 0x356452, roughness: 0.88 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a4923, roughness: 0.68 });
    const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x4a2912, roughness: 0.74 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.48, metalness: 0.65 });
    const deskTopMat = new THREE.MeshStandardMaterial({ color: 0xb7824a, roughness: 0.62 });

    const buildWallPanel = (length: number, pos: [number, number, number], rotY: number) => {
      const grp = new THREE.Group();
      grp.position.set(...pos);
      grp.rotation.y = rotY;

      const upper = new THREE.Mesh(
        new THREE.BoxGeometry(length, wallHeight - dadoHeight, 0.45),
        creamWallMat
      );
      upper.position.y = dadoHeight + (wallHeight - dadoHeight) * 0.5;
      upper.receiveShadow = true;
      grp.add(upper);

      const lower = new THREE.Mesh(new THREE.BoxGeometry(length, dadoHeight, 0.48), dadoGreenMat);
      lower.position.y = dadoHeight * 0.5;
      lower.receiveShadow = true;
      grp.add(lower);

      const rail = new THREE.Mesh(new THREE.BoxGeometry(length, 0.22, 0.54), woodMat);
      rail.position.y = dadoHeight + 0.04;
      grp.add(rail);

      const skirt = new THREE.Mesh(new THREE.BoxGeometry(length, 0.32, 0.54), darkWoodMat);
      skirt.position.y = 0.16;
      grp.add(skirt);

      for (let px = -length * 0.44; px <= length * 0.44 + 0.1; px += length * 0.22) {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(0.62, wallHeight, 0.64), creamWallMat);
        pil.position.set(px, wallHeight * 0.5, 0.06);
        pil.castShadow = true;
        grp.add(pil);
      }

      this.envGroup.add(grp);
    };

    // Back wall (-Z), Left wall (-X), Right wall (+X); front (+Z) remains open for camera clarity
    buildWallPanel(wallSpan, [0, 0, -wallDist], 0);
    buildWallPanel(wallSpan, [-wallDist, 0, 0], Math.PI / 2);
    buildWallPanel(wallSpan, [wallDist, 0, 0], -Math.PI / 2);

    // Large Front Chalkboard (Papan Hitam) towering on the back wall
    const boardGroup = new THREE.Group();
    boardGroup.position.set(-2.2, 6.2, -(wallDist - 0.32));

    const chalkCanvas = document.createElement('canvas');
    chalkCanvas.width = 512;
    chalkCanvas.height = 192;
    const cCtx = chalkCanvas.getContext('2d')!;
    cCtx.fillStyle = '#183d2e';
    cCtx.fillRect(0, 0, 512, 192);
    for (let i = 0; i < 420; i++) {
      cCtx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.06)';
      cCtx.fillRect((i * 73) % 512, (i * 41) % 192, 6, 3);
    }
    cCtx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
    cCtx.fillStyle = 'rgba(248, 250, 252, 0.86)';
    cCtx.font = 'bold 26px Georgia, serif';
    cCtx.fillText('KELAS 5 BESTARI • CEPER 1v1', 34, 52);
    cCtx.fillStyle = 'rgba(253, 224, 71, 0.84)';
    cCtx.font = '18px Georgia, serif';
    cCtx.fillText('Jentik • Menimpang • Menimbang', 34, 88);
    cCtx.beginPath();
    cCtx.moveTo(395, 148);
    cCtx.lineTo(440, 74);
    cCtx.lineTo(475, 148);
    cCtx.closePath();
    cCtx.stroke();

    const boardTex = new THREE.CanvasTexture(chalkCanvas);
    boardTex.colorSpace = THREE.SRGBColorSpace;
    const boardFaceMat = new THREE.MeshStandardMaterial({
      map: boardTex,
      roughness: 0.9,
      userData: { disposeMap: true },
    });
    const boardFace = new THREE.Mesh(new THREE.BoxGeometry(12.6, 4.1, 0.14), boardFaceMat);
    boardGroup.add(boardFace);

    const frameTop = new THREE.Mesh(new THREE.BoxGeometry(13.1, 0.26, 0.24), woodMat);
    frameTop.position.y = 2.15;
    const frameBot = new THREE.Mesh(new THREE.BoxGeometry(13.2, 0.28, 0.42), woodMat);
    frameBot.position.set(0, -2.15, 0.08);
    const frameL = new THREE.Mesh(new THREE.BoxGeometry(0.26, 4.5, 0.24), woodMat);
    frameL.position.x = -6.42;
    const frameR = new THREE.Mesh(new THREE.BoxGeometry(0.26, 4.5, 0.24), woodMat);
    frameR.position.x = 6.42;
    boardGroup.add(frameTop, frameBot, frameL, frameR);

    const duster = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.2, 0.26), darkWoodMat);
    duster.position.set(-3.4, -1.94, 0.18);
    const chalk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.34, 8),
      new THREE.MeshStandardMaterial({ color: 0xfef9c3, roughness: 0.9 })
    );
    chalk.rotation.z = Math.PI / 2;
    chalk.position.set(-1.9, -1.96, 0.18);
    boardGroup.add(duster, chalk);
    this.envGroup.add(boardGroup);

    // Wall clock above chalkboard
    const clock = new THREE.Group();
    clock.position.set(-2.2, 9.5, -(wallDist - 0.3));
    const clockRim = new THREE.Mesh(
      new THREE.CylinderGeometry(0.92, 0.92, 0.18, 24),
      darkWoodMat
    );
    clockRim.rotation.x = Math.PI / 2;
    const clockFace = new THREE.Mesh(
      new THREE.CylinderGeometry(0.76, 0.76, 0.2, 24),
      new THREE.MeshStandardMaterial({ color: 0xfefce8, roughness: 0.5 })
    );
    clockFace.rotation.x = Math.PI / 2;
    clock.add(clockRim, clockFace);
    this.envGroup.add(clock);

    // Notice board (Papan Kenyataan) beside chalkboard
    const pinGroup = new THREE.Group();
    pinGroup.position.set(8.2, 6.2, -(wallDist - 0.32));
    const corkBoard = new THREE.Mesh(
      new THREE.BoxGeometry(6.0, 3.6, 0.14),
      new THREE.MeshStandardMaterial({ color: 0xa16207, roughness: 0.92 })
    );
    const corkFrame = new THREE.Mesh(new THREE.BoxGeometry(6.4, 4.0, 0.1), woodMat);
    corkFrame.position.z = -0.05;
    pinGroup.add(corkFrame, corkBoard);
    const noteColors = [0xfef08a, 0xbae6fd, 0xfecdd3, 0xbbf7d0];
    for (let ni = 0; ni < 4; ni++) {
      const note = new THREE.Mesh(
        new THREE.BoxGeometry(1.12, 1.32, 0.04),
        new THREE.MeshStandardMaterial({ color: noteColors[ni], roughness: 0.8 })
      );
      note.position.set(-1.95 + ni * 1.3, ni % 2 === 0 ? 0.6 : -0.55, 0.09);
      note.rotation.z = (ni % 2 === 0 ? -1 : 1) * 0.05;
      pinGroup.add(note);
    }
    this.envGroup.add(pinGroup);

    // Tall sunlit classroom windows on Left wall (-X)
    const winGlassMat = new THREE.MeshStandardMaterial({
      color: 0xfef9c3,
      emissive: 0xffd584,
      emissiveIntensity: 1.15,
      roughness: 0.25,
    });
    for (const wz of [-8.2, 0, 8.2]) {
      const winGrp = new THREE.Group();
      winGrp.position.set(-(wallDist - 0.3), 6.5, wz);
      const glass = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.9, 5.8), winGlassMat);
      const sill = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.2, 6.2), woodMat);
      sill.position.y = -2.02;
      winGrp.add(glass, sill);
      for (const barZ of [-1.9, 0, 1.9]) {
        const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.22, 4.0, 0.14), darkWoodMat);
        mullion.position.z = barZ;
        winGrp.add(mullion);
      }
      this.envGroup.add(winGrp);
    }

    // Large wooden bookshelf against Right wall (+X)
    const shelf = new THREE.Group();
    shelf.position.set(wallDist - 1.15, 0, -4.5);
    const shelfBack = new THREE.Mesh(new THREE.BoxGeometry(1.4, 5.1, 6.0), darkWoodMat);
    shelfBack.position.y = 2.55;
    shelfBack.castShadow = true;
    shelf.add(shelfBack);
    const bookColors = [0xef4444, 0x3b82f6, 0x10b981, 0xf59e0b, 0x8b5cf6];
    for (let bi = 0; bi < 8; bi++) {
      const book = new THREE.Mesh(
        new THREE.BoxGeometry(0.85, 0.95, 0.34),
        new THREE.MeshStandardMaterial({ color: bookColors[bi % bookColors.length], roughness: 0.75 })
      );
      book.position.set(-0.2, 5.55, -2.05 + bi * 0.56);
      shelf.add(book);
    }
    this.envGroup.add(shelf);

    // Life-sized student wooden desks & chairs towering far above the tiny 0.68-wide bottle caps
    const spawnStudentDesk = (x: number, z: number, bagColor?: number) => {
      const dGrp = new THREE.Group();
      dGrp.position.set(x, 0, z);

      const deskTop = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.18, 2.3), deskTopMat);
      deskTop.position.y = 3.15;
      deskTop.castShadow = true;
      deskTop.receiveShadow = true;
      dGrp.add(deskTop);

      const drawer = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.42, 1.9), woodMat);
      drawer.position.y = 2.84;
      dGrp.add(drawer);

      for (const lx of [-1.46, 1.46]) {
        for (const lz of [-0.95, 0.95]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 3.05, 0.15), steelMat);
          leg.position.set(lx, 1.525, lz);
          leg.castShadow = true;
          dGrp.add(leg);
        }
      }

      // Chair positioned slightly behind desk (+Z)
      const seat = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.16, 1.65), deskTopMat);
      seat.position.set(0, 1.9, 1.85);
      seat.castShadow = true;
      const chairBack = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.35, 0.14), deskTopMat);
      chairBack.position.set(0, 3.05, 2.6);
      chairBack.castShadow = true;
      dGrp.add(seat, chairBack);

      for (const cx of [-0.72, 0.72]) {
        const cLegF = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.86, 0.12), steelMat);
        cLegF.position.set(cx, 0.93, 1.15);
        const cLegB = new THREE.Mesh(new THREE.BoxGeometry(0.12, 3.25, 0.12), steelMat);
        cLegB.position.set(cx, 1.625, 2.6);
        dGrp.add(cLegF, cLegB);
      }

      if (typeof bagColor === 'number') {
        const bag = new THREE.Mesh(
          new THREE.BoxGeometry(0.95, 1.55, 1.25),
          new THREE.MeshStandardMaterial({ color: bagColor, roughness: 0.78 })
        );
        bag.position.set(1.65, 0.82, 1.5);
        bag.castShadow = true;
        dGrp.add(bag);
      }

      this.envGroup.add(dGrp);
    };

    // Place desks along outer classroom perimeter safely clear of the floor arena circle
    const sideX = radius + 4.3;
    spawnStudentDesk(-sideX, -4.6, 0x2563eb);
    spawnStudentDesk(-sideX, 1.6, 0xe11d48);
    spawnStudentDesk(sideX, -0.6, 0x16a34a);
    spawnStudentDesk(sideX, 5.4);

    // Large teacher's desk near front-right corner
    const tDesk = new THREE.Group();
    tDesk.position.set(radius + 3.8, 0, -(radius + 4.8));
    const tTop = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.24, 2.7), woodMat);
    tTop.position.y = 3.35;
    tTop.castShadow = true;
    tTop.receiveShadow = true;
    tDesk.add(tTop);
    for (const tx of [-2.25, 2.25]) {
      for (const tz of [-1.1, 1.1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.25, 0.22), darkWoodMat);
        leg.position.set(tx, 1.625, tz);
        leg.castShadow = true;
        tDesk.add(leg);
      }
    }
    const bookStack = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.45, 0.82),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.7 })
    );
    bookStack.position.set(-1.3, 3.7, 0.15);
    tDesk.add(bookStack);
    this.envGroup.add(tDesk);

    // Balanced indoor classroom ceiling lights (warm without washing out dark-grey floor)
    const lampLeft = new THREE.PointLight(0xfff1d6, 3.2, 26, 1.35);
    lampLeft.position.set(-3.2, 6.2, -3.5);
    this.registerDecorativeLight(lampLeft, 3.2);
    this.envGroup.add(lampLeft);

    const lampRight = new THREE.PointLight(0xfff1d6, 3.0, 26, 1.35);
    lampRight.position.set(3.2, 6.2, -3.5);
    this.registerDecorativeLight(lampRight, 3.0);
    this.envGroup.add(lampRight);
  }

  public dispose(): void {
    this.clearGroup(this.envGroup);
    for (const rt of this.envRtCache.values()) {
      rt.dispose();
    }
    this.envRtCache.clear();
    this.pmrem.dispose();
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            if (obj.material.userData?.disposeMap && 'map' in obj.material && obj.material.map) {
              (obj.material.map as THREE.Texture).dispose();
            }
            obj.material.dispose();
          }
        }
      });
    }
  }
}
