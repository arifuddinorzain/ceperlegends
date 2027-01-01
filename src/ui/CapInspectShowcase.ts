import * as THREE from 'three';
import { CAP_RADIUS, createBottleCapGeometry } from '../engine/BottleCapGeometry';
import { getCapTextures } from '../engine/ProceduralTextures';
import { CapSkinDefinition } from '../types/game';
import { isMobileDevice, mapClientDeltaToViewport } from '../utils/device';

export interface CapShowcaseOptions {
  skin: CapSkinDefinition;
  host?: HTMLElement;
  onClose?: () => void;
}

const RARITY_ACCENT: Record<CapSkinDefinition['rarity'], string> = {
  biasa: '#fbbf24',
  jarang: '#38bdf8',
  epik: '#c084fc',
  lagenda: '#f97316',
};

/**
 * Displays an interactive 3D showcase overlay for a newly purchased bottle cap:
 * drops 1 cap from top to center while spinning rapidly, decelerates to a clean stop,
 * lets the user freely drag-rotate it 360° in all directions, and provides a "Tutup" button.
 */
export function showNewCap3dShowcase({ skin, host: customHost, onClose }: CapShowcaseOptions): void {
  if (typeof document === 'undefined') return;

  document.querySelectorAll('.cap-unlock-overlay').forEach((el) => el.remove());

  const accent = RARITY_ACCENT[skin.rarity] ?? '#fbbf24';
  const overlay = document.createElement('div');
  overlay.className = 'cap-unlock-overlay';
  overlay.innerHTML = `
    <div class="cap-unlock-stage-card is-${skin.rarity}">
      <div class="cap-unlock-canvas-wrap" id="cap-unlock-stage">
        <div class="cap-unlock-aura" style="--unlock-accent:${accent};"></div>
        <canvas id="cap-unlock-canvas" class="cap-unlock-canvas"></canvas>
      </div>

      <div class="cap-unlock-info">
        <span class="rarity-tag rarity-${skin.rarity}">${skin.rarity === 'lagenda' ? '🔥 ' + skin.rarity : skin.rarity}</span>
        <h3 class="cap-unlock-name">${skin.name}</h3>
        <p class="cap-unlock-sub">${skin.subtitle}</p>
      </div>

      <button id="cap-showcase-close" class="btn-trad btn-trad-primary cap-unlock-close-btn" type="button">
        <span>Tutup</span>
      </button>
    </div>
  `;

  const host = customHost ?? document.getElementById('ui-root') ?? document.body;
  host.appendChild(overlay);

  const stageEl = overlay.querySelector('#cap-unlock-stage') as HTMLElement;
  const canvasEl = overlay.querySelector('#cap-unlock-canvas') as HTMLCanvasElement;
  const closeBtn = overlay.querySelector('#cap-showcase-close') as HTMLButtonElement;

  let rafId = 0;
  let closed = false;
  let cleanupFns: Array<() => void> = [];

  const closeShowcase = () => {
    if (closed) return;
    closed = true;
    if (rafId) cancelAnimationFrame(rafId);
    cleanupFns.forEach((fn) => fn());
    cleanupFns = [];
    overlay.classList.add('is-closing');
    window.setTimeout(() => overlay.remove(), 180);
    onClose?.();
  };

  closeBtn.addEventListener('click', closeShowcase);

  // Initialize isolated 3D Three.js stage
  let renderer: THREE.WebGLRenderer | null = null;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: canvasEl,
      alpha: true,
      antialias: !isMobileDevice(),
      powerPreference: 'high-performance',
    });
  } catch {
    renderer = null;
  }

  if (!renderer) return;

  const isMobile = isMobileDevice();
  const initW = Math.max(240, Math.round(stageEl.clientWidth || stageEl.getBoundingClientRect().width || 420));
  const initH = Math.max(220, Math.round(stageEl.clientHeight || stageEl.getBoundingClientRect().height || 340));

  renderer.setPixelRatio(
    isMobile ? Math.min(window.devicePixelRatio || 1, 1.15) : Math.min(window.devicePixelRatio || 1, 1.75)
  );
  renderer.setSize(initW, initH, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = isMobile ? 1.24 : 1.15;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, initW / initH, 0.1, 30);
  camera.position.set(0, 0.35, 3.05);
  camera.lookAt(0, 0, 0);

  // Desktop uses baked studio PMREM environment; mobile uses lightweight direct multi-light
  // specular rig to avoid WebGL shader/FBO compilation hitches when opening the showcase.
  let envTarget: THREE.WebGLRenderTarget | null = null;
  if (!isMobile) {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const studioScene = new THREE.Scene();
      studioScene.background = new THREE.Color(0x1b120d);

      const lightPanelGeo = new THREE.PlaneGeometry(8, 8);
      const topPanel = new THREE.Mesh(
        lightPanelGeo,
        new THREE.MeshBasicMaterial({ color: 0xfff3d6, side: THREE.DoubleSide })
      );
      topPanel.position.set(0, 5, 1.5);
      topPanel.rotation.x = Math.PI / 2;

      const sideWarm = new THREE.Mesh(
        lightPanelGeo,
        new THREE.MeshBasicMaterial({ color: 0xffb347, side: THREE.DoubleSide })
      );
      sideWarm.position.set(-5, 1.5, 2);
      sideWarm.lookAt(0, 0, 0);

      const sideCool = new THREE.Mesh(
        lightPanelGeo,
        new THREE.MeshBasicMaterial({ color: 0x93c5fd, side: THREE.DoubleSide })
      );
      sideCool.position.set(5, 1.2, -1);
      sideCool.lookAt(0, 0, 0);

      studioScene.add(topPanel, sideWarm, sideCool);
      envTarget = pmrem.fromScene(studioScene, 0.04);
      scene.environment = envTarget.texture;
      lightPanelGeo.dispose();
      (topPanel.material as THREE.Material).dispose();
      (sideWarm.material as THREE.Material).dispose();
      (sideCool.material as THREE.Material).dispose();
      pmrem.dispose();
    } catch {
      // Non-fatal if PMREM is unavailable
    }
  }

  const hemi = new THREE.HemisphereLight(0xfff7ed, 0x29150b, isMobile ? 1.75 : 1.35);
  const keyLight = new THREE.DirectionalLight(0xfffbeb, isMobile ? 2.8 : 2.4);
  keyLight.position.set(2.4, 3.8, 3.2);
  const fillLight = new THREE.DirectionalLight(0xfde68a, isMobile ? 1.25 : 0.55);
  fillLight.position.set(-2.0, 2.2, 2.8);
  const rimLight = new THREE.DirectionalLight(new THREE.Color(accent), isMobile ? 1.9 : 1.65);
  rimLight.position.set(-2.8, -1.2, -2.4);
  scene.add(hemi, keyLight, fillLight, rimLight);

  // Build real 21-crimp 3D Bottle Cap with chosen skin textures
  const geo = createBottleCapGeometry();
  const tex = getCapTextures(skin);
  const shellMat = new THREE.MeshStandardMaterial({
    map: tex.map,
    roughnessMap: tex.roughnessMap,
    metalnessMap: isMobile ? undefined : tex.metalnessMap,
    bumpMap: tex.bumpMap,
    bumpScale: 0.012,
    roughness: isMobile ? 0.36 : 1.0,
    metalness: isMobile ? 0.58 : 1.0,
    envMapIntensity: isMobile ? 0.0 : 1.55,
    side: THREE.DoubleSide,
  });
  const linerMat = new THREE.MeshStandardMaterial({
    color: skin.linerColor,
    roughness: 0.85,
    metalness: 0.05,
  });

  const capGroup = new THREE.Group();
  const shellMesh = new THREE.Mesh(geo.shell, shellMat);
  const linerMesh = new THREE.Mesh(geo.liner, linerMat);
  capGroup.add(shellMesh, linerMesh);

  // Scale slightly larger so user can admire fine skin artwork & crimp ridges closely
  const scaleFactor = 0.72 / CAP_RADIUS;
  capGroup.scale.setScalar(scaleFactor);

  // Target showcase orientation matching upright tilted front-3/4 view (readable text + crimped skirt)
  const TARGET_TILT_X = 0.88;
  const TARGET_ROLL_Z = 0.0;
  const TARGET_SPIN_Y = -0.2;
  const REVOLUTIONS = 3;
  const START_SPIN_Y = TARGET_SPIN_Y - Math.PI * 2 * REVOLUTIONS;

  const worldTiltQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(TARGET_TILT_X, 0, TARGET_ROLL_Z, 'XYZ')
  );
  const localSpinAxis = new THREE.Vector3(0, 1, 0);
  const spinQuat = new THREE.Quaternion();

  const applyShowcasePose = (spinY: number) => {
    spinQuat.setFromAxisAngle(localSpinAxis, spinY);
    capGroup.quaternion.copy(worldTiltQuat).multiply(spinQuat).normalize();
  };

  applyShowcasePose(START_SPIN_Y);
  capGroup.position.set(0, 2.45, 0);
  scene.add(capGroup);

  // Grand backdrop effect placed strictly behind the cap (z = -0.88 < -0.72 max radius)
  // so it always frames the cap from behind without ever slicing across the front.
  const isLagenda = skin.rarity === 'lagenda';
  const auraGeo = new THREE.PlaneGeometry(2.36, 2.36);
  const auraMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAccent: { value: new THREE.Color(accent) },
      uIsLagenda: { value: isLagenda ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uAccent;
      uniform float uIsLagenda;
      varying vec2 vUv;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float dist = length(p);
        if (dist > 1.0) discard;

        float angle = atan(p.y, p.x);
        float edgeFade = 1.0 - smoothstep(0.42, 1.0, dist);
        float innerCore = exp(-dist * 2.75);

        if (uIsLagenda > 0.5) {
          vec2 swirl = vec2(cos(angle) * 3.2, sin(angle) * 3.2) + vec2(uTime * 0.6, dist * 3.6 - uTime * 2.2);
          float n = noise(swirl);
          float flame = smoothstep(0.24 + dist * 0.42, 0.84, n) * edgeFade;
          vec3 obsidian = vec3(0.08, 0.02, 0.14);
          vec3 crimson = vec3(0.86, 0.08, 0.18);
          vec3 ember = vec3(1.0, 0.48, 0.08);
          vec3 col = mix(obsidian, crimson, smoothstep(0.2, 0.68, n));
          col = mix(col, ember, clamp(innerCore * 1.15 + flame * 0.35, 0.0, 1.0));
          float alpha = clamp(max(flame * 0.92, innerCore * 0.85) * edgeFade, 0.0, 0.92);
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(col, alpha);
        } else {
          float rays1 = 0.5 + 0.5 * sin(angle * 10.0 + uTime * 0.85);
          float rays2 = 0.5 + 0.5 * sin(angle * 6.0 - uTime * 0.55);
          float beam = mix(rays2, rays1, 0.6) * smoothstep(0.18, 0.55, dist) * edgeFade;
          float ring = exp(-pow((dist - 0.56) * 8.5, 2.0)) * 0.55;
          vec3 col = mix(uAccent * 0.85, vec3(1.0, 0.96, 0.82), clamp(innerCore * 0.85 + ring * 0.5, 0.0, 1.0));
          float alpha = clamp((innerCore * 0.72 + beam * 0.46 + ring) * edgeFade, 0.0, 0.88);
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(col, alpha);
        }
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  const auraMesh = new THREE.Mesh(auraGeo, auraMat);
  auraMesh.position.set(0, capGroup.position.y, -0.88);
  auraMesh.renderOrder = -1;
  scene.add(auraMesh);

  // Drop + spin + deterministic stop state
  let elapsed = 0;
  const DROP_DUR = 0.92;
  const SPIN_DUR = 1.65;
  const START_Y = 2.45;
  let introPlaying = true;
  let isDragging = false;
  let activePointerId: number | null = null;
  let prevX = 0;
  let prevY = 0;
  let velYaw = 0;
  let velPitch = 0;

  const upAxis = new THREE.Vector3(0, 1, 0);
  const rightAxis = new THREE.Vector3(1, 0, 0);
  const tmpQuat = new THREE.Quaternion();

  const applyOrbitDelta = (dYaw: number, dPitch: number) => {
    tmpQuat.setFromAxisAngle(upAxis, dYaw);
    capGroup.quaternion.premultiply(tmpQuat);
    tmpQuat.setFromAxisAngle(rightAxis, dPitch);
    capGroup.quaternion.premultiply(tmpQuat);
    capGroup.quaternion.normalize();
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (closed) return;
    introPlaying = false;
    isDragging = true;
    activePointerId = ev.pointerId;
    prevX = ev.clientX;
    prevY = ev.clientY;
    velYaw = 0;
    velPitch = 0;
    canvasEl.setPointerCapture?.(ev.pointerId);
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!isDragging || ev.pointerId !== activePointerId) return;
    const rawDx = ev.clientX - prevX;
    const rawDy = ev.clientY - prevY;
    prevX = ev.clientX;
    prevY = ev.clientY;

    const { dx, dy } = mapClientDeltaToViewport(rawDx, rawDy);
    const rotYaw = dx * 0.012;
    const rotPitch = dy * 0.012;
    applyOrbitDelta(rotYaw, rotPitch);

    velYaw = THREE.MathUtils.clamp(rotYaw * 52, -16, 16);
    velPitch = THREE.MathUtils.clamp(rotPitch * 52, -16, 16);
  };

  const endDrag = (ev: PointerEvent) => {
    if (!isDragging || ev.pointerId !== activePointerId) return;
    isDragging = false;
    activePointerId = null;
    try {
      canvasEl.releasePointerCapture?.(ev.pointerId);
    } catch {
      // Ignore if capture already released
    }
  };

  canvasEl.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  const onResize = () => {
    if (!renderer || closed) return;
    const w = Math.max(240, Math.round(stageEl.clientWidth || stageEl.getBoundingClientRect().width || 420));
    const h = Math.max(220, Math.round(stageEl.clientHeight || stageEl.getBoundingClientRect().height || 340));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', onResize);

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') closeShowcase();
  };
  window.addEventListener('keydown', onKeyDown);

  cleanupFns.push(() => {
    canvasEl.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeyDown);
    auraGeo.dispose();
    auraMat.dispose();
    geo.shell.dispose();
    geo.liner.dispose();
    shellMat.dispose();
    linerMat.dispose();
    envTarget?.dispose();
    try {
      renderer?.dispose();
      renderer?.forceContextLoss();
    } catch {
      // Ignore disposal errors
    }
    renderer = null;
  });

  let lastNow = performance.now();
  const tick = (now: number) => {
    if (closed || !renderer) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    elapsed += dt;

    // 1. Vertical drop with eased landing bounce to center (y = 0)
    if (elapsed < DROP_DUR) {
      const t = elapsed / DROP_DUR;
      let yNorm: number;
      if (t < 0.72) {
        const g = t / 0.72;
        yNorm = 1 - g * g; // Accelerating drop
      } else if (t < 0.88) {
        const b = (t - 0.72) / 0.16;
        yNorm = Math.sin(b * Math.PI) * 0.085; // Small crisp rebound bounce
      } else {
        const b2 = (t - 0.88) / 0.12;
        yNorm = Math.sin(b2 * Math.PI) * 0.02;
      }
      capGroup.position.y = START_Y * yNorm;
    } else {
      capGroup.position.y = 0;
    }

    // 2. Spin while dropping and decelerate smoothly to the exact front-facing showcase pose,
    //    or coast cleanly with user drag inertia after touch interaction.
    if (introPlaying) {
      const u = Math.min(1, elapsed / SPIN_DUR);
      const easedSpin = 1 - Math.pow(1 - u, 3);
      const spinY = START_SPIN_Y + (TARGET_SPIN_Y - START_SPIN_Y) * easedSpin;
      applyShowcasePose(spinY);
      if (u >= 1) {
        introPlaying = false;
      }
    } else if (!isDragging) {
      if (Math.abs(velYaw) > 0.015 || Math.abs(velPitch) > 0.015) {
        applyOrbitDelta(velYaw * dt, velPitch * dt);
        const decay = Math.exp(-3.2 * dt);
        velYaw *= decay;
        velPitch *= decay;
        if (Math.abs(velYaw) <= 0.015) velYaw = 0;
        if (Math.abs(velPitch) <= 0.015) velPitch = 0;
      }
    }

    auraMat.uniforms.uTime.value = elapsed;
    auraMesh.position.y = capGroup.position.y * 0.85;

    renderer.render(scene, camera);
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
}
