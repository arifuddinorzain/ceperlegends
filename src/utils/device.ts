/**
 * Detects mobile / touch viewports safely (returns false in SSR/Node tests).
 */
export function isMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const touch =
    'ontouchstart' in window ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
  const mobileUa =
    typeof navigator !== 'undefined' &&
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  return (
    mobileUa ||
    (coarse && Math.min(window.innerWidth, window.innerHeight) <= 1024) ||
    (touch && Math.min(window.innerWidth, window.innerHeight) <= 820)
  );
}

/**
 * Returns true when the app is currently CSS-rotated into landscape while a mobile device
 * is held in portrait orientation (iOS Safari fallback or prior to OS orientation lock).
 */
export function isAutoLandscapeActive(): boolean {
  if (typeof document === 'undefined') return false;
  return document.body?.classList.contains('mobile-auto-landscape') ?? false;
}

/**
 * Toggles `body.mobile-auto-landscape` whenever a mobile device viewport is portrait so the
 * game always presents in landscape automatically even without hardware orientation lock.
 */
export function updateAutoLandscapeClass(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return false;
  }
  const active = isMobileDevice() && window.innerHeight > window.innerWidth;
  document.body.classList.toggle('mobile-auto-landscape', active);
  return active;
}

/**
 * Returns the effective landscape width & height used by Three.js renderer and camera.
 */
export function getEffectiveViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1280, height: 720 };
  if (isAutoLandscapeActive()) {
    return {
      width: Math.max(1, window.innerHeight),
      height: Math.max(1, window.innerWidth),
    };
  }
  return {
    width: Math.max(1, window.innerWidth),
    height: Math.max(1, window.innerHeight),
  };
}

/**
 * Maps physical pointer `clientX` / `clientY` into Three.js NDC (`[-1, 1]`),
 * compensating automatically when `mobile-auto-landscape` rotates `#app` 90° clockwise.
 */
export function mapClientPointToViewportNdc(
  clientX: number,
  clientY: number,
  dom: { getBoundingClientRect: () => DOMRect },
  autoRotated = isAutoLandscapeActive(),
  viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280,
  viewportH = typeof window !== 'undefined' ? window.innerHeight : 720
): { x: number; y: number } {
  if (autoRotated) {
    const w = Math.max(1, viewportW);
    const h = Math.max(1, viewportH);
    const localX = clientY;
    const localY = w - clientX;
    return {
      x: (localX / h) * 2 - 1,
      y: -(localY / w) * 2 + 1,
    };
  }
  const rect = dom.getBoundingClientRect();
  return {
    x: ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
    y: -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
  };
}

/**
 * Maps a physical screen drag delta `(dx, dy)` into the rotated landscape coordinate frame.
 */
export function mapClientDeltaToViewport(
  dx: number,
  dy: number,
  autoRotated = isAutoLandscapeActive()
): { dx: number; dy: number } {
  return autoRotated ? { dx: dy, dy: -dx } : { dx, dy };
}

let activeUiScale = 1;

/**
 * Computes uniform UI scale so Mobile & Tablet render the exact Desktop UI layout proportionally.
 */
export function computeUiScale(
  viewW: number,
  viewH: number,
  targetW = 1160,
  targetH = 740
): number {
  return Math.min(1, Math.max(0.25, Math.min(viewW / targetW, viewH / targetH)));
}

/**
 * Returns the active uniform scale applied to `#ui-root`.
 */
export function getUiScale(): number {
  return activeUiScale;
}

/**
 * Scales `#ui-root` proportionally on smaller mobile/tablet viewports so the full Desktop layout
 * renders identically across Desktop, Tablet, and Mobile without reflowing or hiding UI elements.
 */
export function applyUiRootScale(
  uiRoot: HTMLElement | null,
  viewW: number,
  viewH: number
): number {
  const scale = computeUiScale(viewW, viewH);
  activeUiScale = scale;
  const isTouchHud = isMobileDevice() || scale < 0.999;
  const isMobileLayout = isMobileDevice() || scale < 0.72;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('is-touch-hud', isTouchHud);
    document.body.classList.toggle('is-mobile-layout', isMobileLayout);
  }
  if (!uiRoot) return scale;

  if (isTouchHud) {
    const hudTouchScale = Math.min(1.58, Math.max(1.3, 0.86 / Math.max(0.25, scale)));
    uiRoot.style.setProperty('--hud-touch-scale', hudTouchScale.toFixed(3));
  } else {
    uiRoot.style.removeProperty('--hud-touch-scale');
  }

  if (scale < 0.999) {
    const virtualW = viewW / scale;
    const virtualH = viewH / scale;
    uiRoot.style.width = `${virtualW.toFixed(2)}px`;
    uiRoot.style.height = `${virtualH.toFixed(2)}px`;
    uiRoot.style.transformOrigin = 'top left';
    uiRoot.style.transform = `scale(${scale.toFixed(5)})`;
    uiRoot.style.setProperty('--ui-vw', `${(virtualW / 100).toFixed(3)}px`);
    uiRoot.style.setProperty('--ui-vh', `${(virtualH / 100).toFixed(3)}px`);
  } else {
    uiRoot.style.width = '';
    uiRoot.style.height = '';
    uiRoot.style.transformOrigin = '';
    uiRoot.style.transform = '';
    uiRoot.style.removeProperty('--ui-vw');
    uiRoot.style.removeProperty('--ui-vh');
  }
  return scale;
}

/**
 * Converts physical viewport `(clientX, clientY)` into `#ui-root`-local coordinates for FX overlays.
 */
export function mapClientPointToHost(
  clientX: number,
  clientY: number,
  autoRotated = isAutoLandscapeActive(),
  viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280,
  uiScale = activeUiScale
): { x: number; y: number } {
  const base = autoRotated ? { x: clientY, y: viewportW - clientX } : { x: clientX, y: clientY };
  const s = Math.max(0.1, uiScale);
  return { x: base.x / s, y: base.y / s };
}

/**
 * Requests OS-level fullscreen + landscape orientation lock on supported mobile browsers (Android Chrome).
 */
export async function requestMobileLandscapeLock(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !isMobileDevice()) {
    return;
  }
  try {
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const isFs = Boolean(
      document.fullscreenElement ||
        (document as unknown as { webkitFullscreenElement?: Element | null }).webkitFullscreenElement
    );
    if (!isFs) {
      if (docEl.requestFullscreen) {
        await docEl.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions).catch(() => {});
      } else if (docEl.webkitRequestFullscreen) {
        await Promise.resolve(docEl.webkitRequestFullscreen()).catch(() => {});
      }
    }
  } catch {
    // Fullscreen may be blocked on iOS Safari; CSS auto-landscape handles it seamlessly
  }
  try {
    const orientation = (
      screen as unknown as { orientation?: { lock?: (mode: string) => Promise<void> } }
    ).orientation;
    if (orientation?.lock) {
      await orientation.lock('landscape');
    }
  } catch {
    // Ignore NotSupportedError on desktop / iOS Safari; CSS fallback handles rotation
  }
}

