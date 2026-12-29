import * as THREE from 'three';
import { CAP_HEIGHT, CAP_RADIUS } from './BottleCapGeometry';

const FLAME_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FLAME_CROWN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p *= 2.05;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    // Seamless wrap around cylinder U [0..1]
    float angle = vUv.x * 6.2831853;
    vec2 swirl = vec2(cos(angle) * 2.2 + sin(vUv.y * 5.0 - uTime * 3.2) * 0.35, sin(angle) * 2.2);
    float n1 = fbm(swirl + vec2(uSeed, vUv.y * 3.8 - uTime * 2.6));
    float n2 = fbm(swirl * 1.8 - vec2(uSeed * 0.7, vUv.y * 5.4 - uTime * 3.8));
    float n = n1 * 0.62 + n2 * 0.38;

    // Jagged flame tongues rising up and fading cleanly at top
    float edgeFade = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.52, 1.0, vUv.y));
    float flameMask = smoothstep(0.26 + vUv.y * 0.44, 0.78, n) * edgeFade;

    if (flameMask < 0.03) discard;

    // Dark fierce fire ramp: glowing molten crimson core -> dark purple/blood red -> obsidian black tips
    vec3 coreEmber = vec3(1.0, 0.28, 0.04);
    vec3 bloodCrimson = vec3(0.76, 0.04, 0.14);
    vec3 darkViolet = vec3(0.26, 0.03, 0.36);
    vec3 obsidianSmoke = vec3(0.03, 0.01, 0.04);

    float heat = clamp((1.0 - vUv.y * 1.15) * n * 1.45, 0.0, 1.0);
    vec3 col = mix(obsidianSmoke, darkViolet, smoothstep(0.22, 0.52, heat));
    col = mix(col, bloodCrimson, smoothstep(0.45, 0.76, heat));
    col = mix(col, coreEmber, smoothstep(0.78, 0.98, heat));

    float alpha = clamp(flameMask * 0.92, 0.0, 0.88);
    gl_FragColor = vec4(col, alpha);
  }
`;

const FLAME_HALO_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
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
    vec2 centered = vUv - 0.5;
    float dist = length(centered) * 2.0; // 0 center -> 1 outer edge
    if (dist < 0.36 || dist > 1.0) discard;

    float radial = (dist - 0.36) / 0.64;
    float angle = atan(centered.y, centered.x);
    vec2 samplePos = vec2(cos(angle) * 3.0, sin(angle) * 3.0) + vec2(uSeed, radial * 3.2 - uTime * 2.3);
    float n = noise(samplePos) * 0.65 + noise(samplePos * 2.1 + uTime * 1.4) * 0.35;

    float tendril = smoothstep(0.32 + radial * 0.45, 0.82, n) * (1.0 - smoothstep(0.55, 1.0, radial));
    float innerGlow = (1.0 - smoothstep(0.0, 0.32, radial)) * 0.85;
    float alpha = clamp(max(tendril * 0.85, innerGlow * 0.72), 0.0, 0.85);
    if (alpha < 0.03) discard;

    vec3 obsidian = vec3(0.03, 0.01, 0.04);
    vec3 crimson = vec3(0.82, 0.05, 0.14);
    vec3 ember = vec3(1.0, 0.35, 0.05);

    vec3 col = mix(obsidian, crimson, smoothstep(0.25, 0.68, n * (1.0 - radial * 0.5)));
    col = mix(col, ember, innerGlow * 0.65);

    gl_FragColor = vec4(col, alpha);
  }
`;

let sharedCrownGeo: THREE.CylinderGeometry | null = null;
let sharedHaloGeo: THREE.PlaneGeometry | null = null;

function getSharedGeometries() {
  if (!sharedCrownGeo) {
    sharedCrownGeo = new THREE.CylinderGeometry(
      CAP_RADIUS * 1.24,
      CAP_RADIUS * 0.98,
      0.34,
      36,
      1,
      true
    );
    sharedCrownGeo.translate(0, 0.11, 0);
  }
  if (!sharedHaloGeo) {
    const size = CAP_RADIUS * 3.7;
    sharedHaloGeo = new THREE.PlaneGeometry(size, size);
    sharedHaloGeo.rotateX(-Math.PI / 2);
  }
  return { crown: sharedCrownGeo, halo: sharedHaloGeo };
}

export interface DarkFlameAura {
  group: THREE.Group;
  update: (x: number, y: number, z: number, time: number, visible: boolean) => void;
  dispose: () => void;
}

/**
 * Creates a world-upright dark flame aura (swirling obsidian-crimson flame crown +
 * scorched ground tendrils) for Lagenda-rarity bottle caps.
 */
export function createDarkFlameAura(seed: number): DarkFlameAura {
  const { crown, halo } = getSharedGeometries();
  const group = new THREE.Group();

  const crownMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
    },
    vertexShader: FLAME_VERTEX_SHADER,
    fragmentShader: FLAME_CROWN_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const haloMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed + 1.7 },
    },
    vertexShader: FLAME_VERTEX_SHADER,
    fragmentShader: FLAME_HALO_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
  });

  const crownMesh = new THREE.Mesh(crown, crownMat);
  const haloMesh = new THREE.Mesh(halo, haloMat);
  haloMesh.position.y = -CAP_HEIGHT * 0.5 + 0.011;

  group.add(haloMesh, crownMesh);

  return {
    group,
    update(x, y, z, time, visible) {
      group.visible = visible;
      if (!visible) return;
      group.position.set(x, y, z);
      haloMesh.position.y = Math.max(-y + 0.011, -CAP_HEIGHT * 0.5 + 0.011);
      crownMat.uniforms.uTime.value = time;
      haloMat.uniforms.uTime.value = time;
    },
    dispose() {
      crownMat.dispose();
      haloMat.dispose();
    },
  };
}

