import * as THREE from 'three';
import { ArenaId, CapSkinDefinition } from '../types/game';
import { isMobileDevice } from '../utils/device';

export interface CapTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface GroundTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

function createSeededRng(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const capTextureCache = new Map<string, CapTextureSet>();
const capThumbnailCache = new Map<string, string>();
const groundTextureCache = new Map<ArenaId, GroundTextureSet>();

const GRAFFITI_ART_URL = '/assets/caps/online-graffiti.jpg';
let graffitiArtworkImg: HTMLImageElement | null = null;
let graffitiArtworkPromise: Promise<void> | null = null;
const pendingGraffitiTextures = new Map<string, { skin: CapSkinDefinition; set: CapTextureSet }>();

export function preloadOnlineGraffitiArtwork(): Promise<void> {
  if (typeof Image === 'undefined') return Promise.resolve();
  if (graffitiArtworkImg?.complete && graffitiArtworkImg.naturalWidth > 0) {
    return Promise.resolve();
  }
  if (graffitiArtworkPromise) return graffitiArtworkPromise;

  graffitiArtworkPromise = new Promise<void>((resolve) => {
    const img = new Image();
    graffitiArtworkImg = img;
    const finish = () => {
      if (img.complete && img.naturalWidth > 0) {
        pendingGraffitiTextures.forEach(({ skin, set }) => {
          const canvas = set.map.image as HTMLCanvasElement;
          const cCtx = canvas.getContext('2d');
          if (cCtx) {
            const rng = createSeededRng(hashString(skin.id) + 1337);
            const scale = canvas.width / 512;
            cCtx.setTransform(scale, 0, 0, scale, 0, 0);
            renderCapAlbedoToContext(cCtx, skin, 512, rng, true);
            set.map.needsUpdate = true;
          }
        });
        pendingGraffitiTextures.clear();
        for (const key of Array.from(capThumbnailCache.keys())) {
          if (key.startsWith('online_graffiti')) {
            capThumbnailCache.delete(key);
          }
        }
      }
      resolve();
    };
    img.addEventListener('load', finish, { once: true });
    img.addEventListener('error', () => resolve(), { once: true });
    img.src = GRAFFITI_ART_URL;
  });

  return graffitiArtworkPromise;
}

let sharedThumbCanvas: HTMLCanvasElement | null = null;
let sharedThumbCtx: CanvasRenderingContext2D | null = null;

function renderCapAlbedoToContext(
  ctx: CanvasRenderingContext2D,
  skin: CapSkinDefinition,
  size: number,
  rng: () => number,
  includeUndersidePatch: boolean
): number {
  const cx = size / 2;
  const cy = size / 2;

  ctx.fillStyle = skin.baseColor;
  ctx.fillRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx - 40, cy - 40, 20, cx, cy, size * 0.52);
  grad.addColorStop(0, 'rgba(255,255,255,0.16)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  drawCapPattern(ctx, skin, size, rng);

  const rimWearCount = Math.floor(42 + skin.wearLevel * 90);
  for (let i = 0; i < rimWearCount; i++) {
    const angle = rng() * Math.PI * 2;
    const rad = size * (0.43 + rng() * 0.065);
    const px = cx + Math.cos(angle) * rad;
    const py = cy + Math.sin(angle) * rad;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);
    ctx.fillStyle = `rgba(215, 222, 230, ${0.35 + rng() * 0.5})`;
    ctx.fillRect(-3 - rng() * 6, -2, 6 + rng() * 14, 3 + rng() * 4);
    ctx.restore();
  }

  const scratchCount = Math.floor(18 + skin.wearLevel * 65);
  for (let i = 0; i < scratchCount; i++) {
    const x1 = cx + (rng() - 0.5) * size * 0.8;
    const y1 = cy + (rng() - 0.5) * size * 0.8;
    const angle = rng() * Math.PI * 2;
    const len = 10 + rng() * 55;
    ctx.strokeStyle =
      rng() > 0.35
        ? `rgba(210, 218, 226, ${0.25 + skin.wearLevel * 0.5})`
        : `rgba(30, 30, 35, ${0.15 + skin.wearLevel * 0.25})`;
    ctx.lineWidth = 0.8 + rng() * 1.6;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 + Math.cos(angle) * len, y1 + Math.sin(angle) * len);
    ctx.stroke();
  }

  if (includeUndersidePatch) {
    ctx.fillStyle = '#adb5bd';
    ctx.fillRect(0, size - 70, 90, 70);
  }

  return scratchCount;
}

export function hasCapThumbnail(skinId: string): boolean {
  return capThumbnailCache.has(skinId);
}

/**
 * Generates and permanently caches a compact 120px UI thumbnail for collection previews.
 * Avoids building 4x512px WebGL PBR maps for skins not yet spawned in the 3D world.
 */
export function getCapThumbnailUrl(skin: CapSkinDefinition): string {
  const cached = capThumbnailCache.get(skin.id);
  if (cached) return cached;

  const existing3D = capTextureCache.get(skin.id);
  const thumbSize = 120;

  if (!sharedThumbCanvas) {
    sharedThumbCanvas = document.createElement('canvas');
    sharedThumbCanvas.width = thumbSize;
    sharedThumbCanvas.height = thumbSize;
    sharedThumbCtx = sharedThumbCanvas.getContext('2d')!;
  }

  const ctx = sharedThumbCtx!;
  ctx.clearRect(0, 0, thumbSize, thumbSize);

  if (existing3D) {
    ctx.drawImage(existing3D.map.image as HTMLCanvasElement, 0, 0, thumbSize, thumbSize);
  } else {
    const rng = createSeededRng(hashString(skin.id) + 1337);
    ctx.save();
    ctx.scale(thumbSize / 512, thumbSize / 512);
    renderCapAlbedoToContext(ctx, skin, 512, rng, false);
    ctx.restore();
  }

  const url = sharedThumbCanvas.toDataURL('image/webp', 0.86);
  capThumbnailCache.set(skin.id, url);
  return url;
}

/**
 * Preloads UI thumbnails in small animation-frame chunks so the main thread never stutters.
 */
export async function preloadCapThumbnails(
  skins: CapSkinDefinition[],
  onProgress?: (done: number, total: number) => void,
  batchSize = 5
): Promise<void> {
  const total = skins.length;
  let done = 0;

  const yieldFrame = () =>
    new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 0);
      }
    });

  while (done < total) {
    const end = Math.min(total, done + batchSize);
    for (let i = done; i < end; i++) {
      getCapThumbnailUrl(skins[i]);
    }
    done = end;
    onProgress?.(done, total);
    if (done < total) {
      await yieldFrame();
    }
  }
}

export function getCapTextures(skin: CapSkinDefinition): CapTextureSet {
  const cached = capTextureCache.get(skin.id);
  if (cached) return cached;

  const mobile = isMobileDevice();
  const canvasSize = mobile ? 256 : 512;
  const texScale = canvasSize / 512;
  const size = 512;
  const rng = createSeededRng(hashString(skin.id) + 1337);

  // 1. Albedo Canvas
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = canvasSize;
  albedoCanvas.height = canvasSize;
  const ctx = albedoCanvas.getContext('2d')!;
  ctx.scale(texScale, texScale);

  const cx = size / 2;
  const cy = size / 2;

  const scratchCount = renderCapAlbedoToContext(ctx, skin, size, rng, true);

  // 2. Roughness & Metalness & Bump maps
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = canvasSize;
  roughCanvas.height = canvasSize;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.scale(texScale, texScale);

  const metalCanvas = document.createElement('canvas');
  metalCanvas.width = canvasSize;
  metalCanvas.height = canvasSize;
  const mCtx = metalCanvas.getContext('2d')!;
  mCtx.scale(texScale, texScale);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = canvasSize;
  bumpCanvas.height = canvasSize;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.scale(texScale, texScale);

  const baseRoughVal = Math.round(skin.roughness * 255);
  rCtx.fillStyle = `rgb(${baseRoughVal},${baseRoughVal},${baseRoughVal})`;
  rCtx.fillRect(0, 0, size, size);

  const baseMetalVal = Math.round(skin.metalness * 255);
  mCtx.fillStyle = `rgb(${baseMetalVal},${baseMetalVal},${baseMetalVal})`;
  mCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = 'rgb(128,128,128)';
  bCtx.fillRect(0, 0, size, size);

  // Subtle embossed ring on bump map
  bCtx.strokeStyle = 'rgb(175,175,175)';
  bCtx.lineWidth = 8;
  bCtx.beginPath();
  bCtx.arc(cx, cy, size * 0.36, 0, Math.PI * 2);
  bCtx.stroke();

  // Radial brushed streaks in roughness + bump
  for (let i = 0; i < 160; i++) {
    const angle = rng() * Math.PI * 2;
    const r0 = rng() * size * 0.45;
    const r1 = r0 + 18 + rng() * 45;
    const v = rng() > 0.5 ? 148 : 108;
    bCtx.strokeStyle = `rgba(${v},${v},${v},0.35)`;
    bCtx.lineWidth = 1.2;
    bCtx.beginPath();
    bCtx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
    bCtx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
    bCtx.stroke();

    const rv = Math.min(255, Math.max(20, baseRoughVal + (rng() - 0.5) * 70));
    rCtx.strokeStyle = `rgba(${rv},${rv},${rv},0.4)`;
    rCtx.beginPath();
    rCtx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0);
    rCtx.lineTo(cx + Math.cos(angle) * r1, cy + Math.sin(angle) * r1);
    rCtx.stroke();
  }

  // Scratches expose shinier bare metal & carve grooves in bump
  const scratchRng = createSeededRng(hashString(skin.id) + 1337);
  for (let i = 0; i < scratchCount; i++) {
    const x1 = cx + (scratchRng() - 0.5) * size * 0.8;
    const y1 = cy + (scratchRng() - 0.5) * size * 0.8;
    const angle = scratchRng() * Math.PI * 2;
    const len = 10 + scratchRng() * 55;
    bCtx.strokeStyle = 'rgba(70,70,70,0.65)';
    bCtx.lineWidth = 1.5;
    bCtx.beginPath();
    bCtx.moveTo(x1, y1);
    bCtx.lineTo(x1 + Math.cos(angle) * len, y1 + Math.sin(angle) * len);
    bCtx.stroke();

    mCtx.strokeStyle = 'rgba(245,245,245,0.85)';
    mCtx.lineWidth = 1.5;
    mCtx.beginPath();
    mCtx.moveTo(x1, y1);
    mCtx.lineTo(x1 + Math.cos(angle) * len, y1 + Math.sin(angle) * len);
    mCtx.stroke();
  }

  // Small realistic dents on bump map
  const dentCount = Math.floor(2 + skin.wearLevel * 6);
  for (let i = 0; i < dentCount; i++) {
    const dx = cx + (rng() - 0.5) * size * 0.65;
    const dy = cy + (rng() - 0.5) * size * 0.65;
    const dr = 10 + rng() * 20;
    const dGrad = bCtx.createRadialGradient(dx, dy, 1, dx, dy, dr);
    dGrad.addColorStop(0, 'rgba(65,65,65,0.65)');
    dGrad.addColorStop(1, 'rgba(128,128,128,0)');
    bCtx.fillStyle = dGrad;
    bCtx.beginPath();
    bCtx.arc(dx, dy, dr, 0, Math.PI * 2);
    bCtx.fill();
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = mobile ? 2 : 8;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = mobile ? 1 : 4;

  const metalnessMap = new THREE.CanvasTexture(metalCanvas);
  metalnessMap.anisotropy = mobile ? 1 : 4;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = mobile ? 1 : 4;

  const result = { map, roughnessMap, metalnessMap, bumpMap };
  capTextureCache.set(skin.id, result);
  if (
    skin.pattern === 'graffiti' &&
    !(graffitiArtworkImg?.complete && graffitiArtworkImg.naturalWidth > 0)
  ) {
    pendingGraffitiTextures.set(skin.id, { skin, set: result });
    void preloadOnlineGraffitiArtwork();
  }
  return result;
}

function drawCapPattern(
  ctx: CanvasRenderingContext2D,
  skin: CapSkinDefinition,
  size: number,
  rng: () => number
): void {
  const cx = size / 2;
  const cy = size / 2;

  ctx.save();
  // Outer decorative ring
  ctx.strokeStyle = skin.accentColor;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.37, 0, Math.PI * 2);
  ctx.stroke();

  if (skin.pattern === 'cola') {
    // Classic red & white flowing ribbon
    ctx.strokeStyle = skin.accentColor;
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(cx - 170, cy + 45);
    ctx.bezierCurveTo(cx - 60, cy + 90, cx + 60, cy - 90, cx + 170, cy - 45);
    ctx.stroke();
  } else if (skin.pattern === 'wave') {
    // Split red/white/blue yin-yang style wave
    ctx.fillStyle = skin.secondaryColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.34, Math.PI * 0.1, Math.PI * 0.95);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = skin.accentColor;
    ctx.beginPath();
    ctx.moveTo(cx - 170, cy + 12);
    ctx.bezierCurveTo(cx - 50, cy - 55, cx + 50, cy + 55, cx + 170, cy - 12);
    ctx.lineTo(cx + 170, cy + 28);
    ctx.bezierCurveTo(cx + 50, cy + 85, cx - 50, cy - 25, cx - 170, cy + 42);
    ctx.closePath();
    ctx.fill();
  } else if (skin.pattern === 'star') {
    // Vintage star emblem
    ctx.fillStyle = skin.accentColor;
    drawStar(ctx, cx, cy - 10, 5, 105, 44);
    ctx.fill();
  } else if (skin.pattern === 'stripes') {
    ctx.fillStyle = skin.secondaryColor;
    for (let i = -3; i <= 3; i++) {
      ctx.fillRect(cx - 190, cy + i * 44 - 8, 380, 14);
    }
    ctx.fillStyle = skin.baseColor;
    ctx.beginPath();
    ctx.arc(cx, cy, 108, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = skin.accentColor;
    ctx.lineWidth = 6;
    ctx.stroke();
  } else if (skin.pattern === 'silver' || skin.pattern === 'gold') {
    // Concentric machined rings
    for (let r = 45; r <= 170; r += 28) {
      ctx.strokeStyle = skin.accentColor;
      ctx.lineWidth = 2.5;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (skin.pattern === 'gold') {
      ctx.fillStyle = skin.accentColor;
      drawStar(ctx, cx, cy - 42, 8, 36, 16);
      ctx.fill();
    }
  } else if (skin.pattern === 'batik') {
    // Heritage batik petals
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      ctx.fillStyle = i % 2 === 0 ? skin.accentColor : skin.secondaryColor;
      ctx.beginPath();
      ctx.ellipse(0, -110, 22, 46, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = skin.baseColor;
    ctx.beginPath();
    ctx.arc(cx, cy, 78, 0, Math.PI * 2);
    ctx.fill();
  } else if (skin.pattern === 'dragon') {
    // Scales + gold ring
    ctx.strokeStyle = skin.secondaryColor;
    ctx.lineWidth = 3;
    for (let ring = 40; ring < 175; ring += 26) {
      const count = Math.floor((ring * Math.PI * 2) / 36);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * ring, cy + Math.sin(a) * ring, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  } else if (skin.pattern === 'neon') {
    ctx.strokeStyle = skin.secondaryColor;
    ctx.lineWidth = 5;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 55, cy + Math.sin(a) * 55);
      ctx.lineTo(cx + Math.cos(a) * 168, cy + Math.sin(a) * 168);
      ctx.stroke();
    }
    // Subtle random dots
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = i % 2 === 0 ? skin.accentColor : skin.secondaryColor;
      ctx.beginPath();
      ctx.arc(cx + (rng() - 0.5) * 240, cy + (rng() - 0.5) * 240, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (skin.pattern === 'spider') {
    // Bold split/duo backdrop rim + radial spiderweb + stylized spider emblem
    ctx.fillStyle = skin.secondaryColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.36, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = skin.baseColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.3, 0, Math.PI * 2);
    ctx.fill();

    // Radial web spokes & curved concentric web threads
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.52)';
    ctx.lineWidth = 3;
    const spokes = 12;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * size * 0.36, cy + Math.sin(a) * size * 0.36);
      ctx.stroke();
    }
    for (const ringR of [58, 98, 140]) {
      ctx.beginPath();
      for (let i = 0; i < spokes; i++) {
        const a0 = (i / spokes) * Math.PI * 2;
        const a1 = ((i + 1) / spokes) * Math.PI * 2;
        const am = (a0 + a1) * 0.5;
        const x0 = cx + Math.cos(a0) * ringR;
        const y0 = cy + Math.sin(a0) * ringR;
        const x1 = cx + Math.cos(a1) * ringR;
        const y1 = cy + Math.sin(a1) * ringR;
        const xm = cx + Math.cos(am) * (ringR * 0.86);
        const ym = cy + Math.sin(am) * (ringR * 0.86);
        if (i === 0) ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(xm, ym, x1, y1);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Minimalist Spider emblem behind text
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.beginPath();
    ctx.ellipse(cx, cy - 38, 14, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy - 64, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
    ctx.lineWidth = 4.5;
    for (const side of [-1, 1]) {
      for (const leg of [
        [8, -56, 40, -96],
        [11, -46, 54, -64],
        [11, -34, 52, -12],
        [8, -24, 36, 12],
      ]) {
        ctx.beginPath();
        ctx.moveTo(cx + side * leg[0], cy + leg[1]);
        ctx.lineTo(cx + side * leg[2], cy + leg[3]);
        ctx.stroke();
      }
    }
  } else if (skin.pattern === 'avengers') {
    // Bold metallic shield rings + heroic A-chevron ring emblem
    ctx.fillStyle = skin.secondaryColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.34, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = skin.baseColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.25, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = skin.accentColor;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.295, 0, Math.PI * 2);
    ctx.stroke();

    // Bold stylized 'A' hero crest & diagonal arrow streak
    ctx.strokeStyle = skin.accentColor;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 46, cy + 16);
    ctx.lineTo(cx + 8, cy - 86);
    ctx.lineTo(cx + 38, cy + 16);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy - 26);
    ctx.lineTo(cx + 42, cy - 26);
    ctx.stroke();
  } else if (skin.pattern === 'graffiti') {
    // Street-pop graffiti edition exclusive to Online 1v1 & VS Friends
    ctx.fillStyle = skin.secondaryColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
    ctx.fill();

    // Bold black comic outline & vivid street-art rim band
    ctx.fillStyle = '#09090b';
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.368, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = skin.baseColor;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.352, 0, Math.PI * 2);
    ctx.fill();

    // Clip inner cap face and stamp distinct region from user's graffiti artwork
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.335, 0, Math.PI * 2);
    ctx.clip();

    const img = graffitiArtworkImg;
    if (img && img.complete && img.naturalWidth > 0) {
      const crops: Record<string, { fx: number; fy: number; fw: number }> = {
        GANG_DUCK: { fx: 0.5, fy: 0.39, fw: 0.62 },
        SKULL_EYE: { fx: 0.68, fy: 0.67, fw: 0.56 },
        CASH_SMILE: { fx: 0.28, fy: 0.66, fw: 0.58 },
        EIGHT_SPRAY: { fx: 0.72, fy: 0.17, fw: 0.58 },
        ALIEN_HAND: { fx: 0.3, fy: 0.19, fw: 0.58 },
      };
      const spec = crops[skin.textLabel] ?? crops.GANG_DUCK;
      const sidePx = img.naturalWidth * spec.fw;
      const sx = Math.max(0, Math.min(img.naturalWidth - sidePx, img.naturalWidth * spec.fx - sidePx * 0.5));
      const sy = Math.max(0, Math.min(img.naturalHeight - sidePx, img.naturalHeight * spec.fy - sidePx * 0.5));
      const rPx = size * 0.34;
      ctx.drawImage(img, sx, sy, sidePx, sidePx, cx - rPx, cy - rPx, rPx * 2, rPx * 2);
    } else {
      // Crisp procedural street-graffiti fallback (Node tests or before image finishes loading)
      ctx.fillStyle = '#09090b';
      ctx.fillRect(cx - size * 0.34, cy - size * 0.34, size * 0.68, size * 0.68);
      for (let i = 0; i < 18; i++) {
        ctx.fillStyle = i % 3 === 0 ? skin.baseColor : i % 3 === 1 ? skin.secondaryColor : '#4ade80';
        ctx.beginPath();
        ctx.arc(cx + (rng() - 0.5) * 230, cy + (rng() - 0.5) * 230, 14 + rng() * 28, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#09090b';
      ctx.lineWidth = 7;
      ctx.font = '900 112px "Outfit", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeText('$', cx, cy + 4);
      ctx.fillText('$', cx, cy + 4);
    }
    ctx.restore();

    // Inner comic ink border + glossy specular highlight
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.335, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.315, -Math.PI * 0.82, -Math.PI * 0.25);
    ctx.stroke();

    ctx.restore();
    return;
  }

  // Center stamped label
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.font = '900 36px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(skin.textLabel, cx + 2, cy + 3);

  ctx.fillStyle = skin.accentColor;
  ctx.fillText(skin.textLabel, cx, cy);

  // Small vintage year mark
  ctx.font = '700 15px "Space Grotesk", monospace';
  ctx.globalAlpha = 0.85;
  ctx.fillText('MALAYSIA • CEPER', cx, cy + 44);
  ctx.restore();
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerRadius: number,
  innerRadius: number
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerRadius);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outerRadius, cy + Math.sin(rot) * outerRadius);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * innerRadius, cy + Math.sin(rot) * innerRadius);
    rot += step;
  }
  ctx.closePath();
}

export function getGroundTextures(envId: ArenaId): GroundTextureSet {
  const cached = groundTextureCache.get(envId);
  if (cached) return cached;

  const mobile = isMobileDevice();
  const canvasSize = mobile ? 256 : 512;
  const texScale = canvasSize / 512;
  const size = 512;
  const rng = createSeededRng(hashString(envId) + 9001);

  const albedo = document.createElement('canvas');
  albedo.width = canvasSize;
  albedo.height = canvasSize;
  const ctx = albedo.getContext('2d')!;
  ctx.scale(texScale, texScale);

  const rough = document.createElement('canvas');
  rough.width = canvasSize;
  rough.height = canvasSize;
  const rCtx = rough.getContext('2d')!;
  rCtx.scale(texScale, texScale);

  const bump = document.createElement('canvas');
  bump.width = canvasSize;
  bump.height = canvasSize;
  const bCtx = bump.getContext('2d')!;
  bCtx.scale(texScale, texScale);

  if (envId === 'kampung') {
    ctx.fillStyle = '#bd9062';
    ctx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(236,236,236)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(128,128,128)';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 220; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 12 + rng() * 48;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(138, 92, 52, 0.16)' : 'rgba(228, 192, 142, 0.18)';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 3800; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 0.8 + rng() * 2.2;
      const light = rng() > 0.45;
      ctx.fillStyle = light ? 'rgba(238, 210, 170, 0.46)' : 'rgba(92, 60, 32, 0.46)';
      ctx.fillRect(x, y, r, r);
      const bv = light ? 178 : 84;
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(x, y, r + 0.5, r + 0.5);
    }
  } else if (envId === 'sekolah') {
    ctx.fillStyle = '#7e8791';
    ctx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(212,212,212)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(128,128,128)';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 150; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 18 + rng() * 65;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(205,212,220,0.08)' : 'rgba(55,65,75,0.1)';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 2900; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const s = 1 + rng() * 2;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(50,55,62,0.36)' : 'rgba(215,222,230,0.28)';
      ctx.fillRect(x, y, s, s);
      const bv = rng() > 0.5 ? 95 : 155;
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(x, y, s, s);
    }
    ctx.strokeStyle = 'rgba(42,48,56,0.45)';
    ctx.lineWidth = 4;
    ctx.strokeRect(1, 1, size - 2, size - 2);
    bCtx.strokeStyle = 'rgb(50,50,50)';
    bCtx.lineWidth = 4;
    bCtx.strokeRect(1, 1, size - 2, size - 2);
  } else if (envId === 'tanah_lapang') {
    // Rich red-brown laterite earth with subtle grass dust
    ctx.fillStyle = '#9a6844';
    ctx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(225,225,225)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(128,128,128)';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 180; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 14 + rng() * 52;
      ctx.fillStyle =
        rng() > 0.65
          ? 'rgba(84, 118, 48, 0.14)'
          : rng() > 0.4
            ? 'rgba(122, 68, 36, 0.2)'
            : 'rgba(196, 148, 104, 0.16)';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 3200; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const s = 1 + rng() * 2.2;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(72,42,24,0.42)' : 'rgba(210,165,120,0.34)';
      ctx.fillRect(x, y, s, s);
      const bv = rng() > 0.5 ? 90 : 165;
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(x, y, s, s);
    }
  } else if (envId === 'kelas') {
    // Classroom dark slate-grey matte concrete tiles so shooting & target guides pop clearly
    ctx.fillStyle = '#474d56';
    ctx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(202,202,202)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(128,128,128)';
    bCtx.fillRect(0, 0, size, size);

    // Subtle brushed stone patina
    for (let i = 0; i < 160; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 18 + rng() * 58;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(92, 100, 112, 0.14)' : 'rgba(34, 38, 46, 0.18)';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle aggregate speckles
    for (let i = 0; i < 2000; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 1 + rng() * 1.6;
      const light = rng() > 0.55;
      ctx.fillStyle = light ? 'rgba(116, 124, 138, 0.24)' : 'rgba(30, 34, 42, 0.34)';
      ctx.fillRect(x, y, r, r);
      const bv = light ? 140 : 114;
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(x, y, r, r);
    }

    // 3x3 larger tile grout grid proportional to macro classroom scale
    const step = size / 3;
    ctx.strokeStyle = 'rgba(24, 27, 34, 0.68)';
    ctx.lineWidth = 3.5;
    bCtx.strokeStyle = 'rgb(64,64,64)';
    bCtx.lineWidth = 4;
    for (let g = 0; g <= 3; g++) {
      const p = g * step;
      [ctx, bCtx].forEach((c) => {
        c.beginPath();
        c.moveTo(p, 0);
        c.lineTo(p, size);
        c.moveTo(0, p);
        c.lineTo(size, p);
        c.stroke();
      });
    }
  } else {
    // Lantai Simen: troweled smooth cement with faint square joints & sheen
    ctx.fillStyle = '#9ca3af';
    ctx.fillRect(0, 0, size, size);
    rCtx.fillStyle = 'rgb(126,126,126)';
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = 'rgb(134,134,134)';
    bCtx.fillRect(0, 0, size, size);

    for (let i = 0; i < 140; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const rad = 24 + rng() * 75;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(229,231,235,0.1)' : 'rgba(75,85,99,0.1)';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 1400; i++) {
      ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.12)' : 'rgba(55,65,81,0.14)';
      ctx.fillRect(rng() * size, rng() * size, 1.5, 1.5);
    }
    // Expansion joints (2x2 slabs)
    const half = size / 2;
    ctx.strokeStyle = 'rgba(55, 65, 81, 0.42)';
    ctx.lineWidth = 4;
    bCtx.strokeStyle = 'rgb(60,60,60)';
    bCtx.lineWidth = 5;
    [ctx, bCtx].forEach((c) => {
      c.beginPath();
      c.moveTo(half, 0);
      c.lineTo(half, size);
      c.moveTo(0, half);
      c.lineTo(size, half);
      c.stroke();
    });
  }

  const repeat = envId === 'simen' || envId === 'kelas' ? 5 : 6;

  const map = new THREE.CanvasTexture(albedo);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeat, repeat);
  map.anisotropy = mobile ? 2 : 8;

  const roughnessMap = new THREE.CanvasTexture(rough);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeat, repeat);

  const bumpMap = new THREE.CanvasTexture(bump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(repeat, repeat);

  const set = { map, roughnessMap, bumpMap };
  groundTextureCache.set(envId, set);
  return set;
}

