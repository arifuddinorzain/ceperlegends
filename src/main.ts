import * as THREE from 'three';
import './ui/styles.css';
import { CeperPhysics } from './engine/CeperPhysics';
import { CeperController } from './engine/CeperController';
import { TargetSelectionManager } from './engine/TargetSelectionManager';
import { MenimpangDetector } from './engine/MenimpangDetector';
import { ScoringManager } from './engine/ScoringManager';
import { EnvironmentManager } from './engine/EnvironmentManager';
import { ShootingController } from './engine/ShootingController';
import { CameraController } from './engine/CameraController';
import { AudioManager } from './engine/AudioManager';
import { ParticleSystem } from './engine/ParticleSystem';
import { HandBarrierController } from './engine/HandBarrierController';
import { MenimbangController } from './engine/MenimbangController';
import { GameStateManager } from './engine/GameStateManager';
import { UIManager } from './ui/UIManager';
import { getArena } from './data/environments';
import {
  applyUiRootScale,
  getEffectiveViewportSize,
  isMobileDevice,
  requestMobileLandscapeLock,
  updateAutoLandscapeClass,
} from './utils/device';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;
  const bootLoader = document.getElementById('boot-loader');
  const bootFill = document.getElementById('boot-progress-fill') as HTMLElement | null;
  const bootStatus = document.getElementById('boot-status');

  const setBootProgress = (pct: number, text: string) => {
    if (bootFill) bootFill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    if (bootStatus) bootStatus.textContent = text;
  };

  setBootProgress(20, 'Memuatkan enjin fizik 3D...');

  const isMobile = isMobileDevice();
  updateAutoLandscapeClass();
  const initialView = getEffectiveViewportSize();
  applyUiRootScale(uiRoot, initialView.width, initialView.height);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !isMobile,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(
    isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 2)
  );
  renderer.setSize(initialView.width, initialView.height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = isMobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();

  const initialArena = getArena('kampung');
  const cameraCtrl = new CameraController(initialView.width / initialView.height);
  const physics = new CeperPhysics();

  // Warm core avatar images while Rapier WASM chunk downloads & compiles
  if (typeof Image !== 'undefined') {
    for (const url of [
      '/assets/player-avatar.png?v=4',
      '/assets/modes/bot-character.png',
      '/assets/modes/online-character.png',
    ]) {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
    }
  }

  setBootProgress(38, 'Menyediakan enjin fizik 3D...');
  await physics.init(initialArena.surface, initialArena.arenaRadius + 1.0);

  setBootProgress(62, 'Menyediakan gelanggang kampung...');

  const audio = new AudioManager();
  const particles = new ParticleSystem(scene);
  const envMgr = new EnvironmentManager(scene, renderer);
  const ceperCtrl = new CeperController(scene, physics);
  const handCtrl = new HandBarrierController(scene, physics);
  const menimbangCtrl = new MenimbangController(scene, ceperCtrl);
  const targetMgr = new TargetSelectionManager();
  const menimpangDetector = new MenimpangDetector();
  const scoring = new ScoringManager();

  let gameMgr: GameStateManager;
  let uiMgr: UIManager;

  const shootCtrl = new ShootingController(canvas, cameraCtrl.camera, scene, {
    onSelectCap: (cap) => gameMgr.onSelectShooterCap(cap),
    onAimChange: (params, dragging) => gameMgr.onAimChange(params, dragging),
    onShoot: (cap, params) => gameMgr.executeShot(cap, params),
    onOrbitDrag: (dx, dy) => cameraCtrl.orbit(dx, dy),
  });

  gameMgr = new GameStateManager(
    physics,
    ceperCtrl,
    targetMgr,
    menimpangDetector,
    scoring,
    envMgr,
    shootCtrl,
    cameraCtrl,
    audio,
    particles,
    handCtrl,
    menimbangCtrl,
    (hud) => uiMgr.updateHud(hud),
    (summary) => uiMgr.showMatchEnd(summary)
  );

  uiMgr = new UIManager(uiRoot, gameMgr, cameraCtrl, audio);
  uiMgr.setSceneSnapshotCapture(() => {
    renderer.render(scene, cameraCtrl.camera);
    return canvas;
  });
  if (!isMobile) {
    try {
      const { capturePlayModePosters, capturePracticePosters } =
        await import('./engine/PlayModeSnapshot');
      const modePosters = capturePlayModePosters(renderer);
      uiMgr.setPlayModePosters(modePosters);
      const practicePosters = capturePracticePosters(renderer);
      uiMgr.setPracticePosters(practicePosters);
    } catch (err) {
      console.warn('Skipped 3D menu snapshots:', err);
    }
  }
  gameMgr.enterIdleMenu();

  try {
    if (isMobile) {
      setBootProgress(88, 'Menyediakan permainan...');
      uiMgr.preloadEssentialAssets();
    } else {
      await uiMgr.preloadAssets((done, total) => {
        const pct = 62 + Math.round((done / Math.max(1, total)) * 38);
        setBootProgress(pct, `Menyediakan koleksi & arena (${pct}%)...`);
      });
    }
  } finally {
    setBootProgress(100, 'Sedia dimainkan!');
    if (bootLoader) {
      bootLoader.classList.add('boot-loader-hidden');
      window.setTimeout(() => {
        bootLoader.remove();
        uiMgr.maybeShowDailyRewardOnLaunch();
      }, 220);
    } else {
      uiMgr.maybeShowDailyRewardOnLaunch();
    }
  }

  if (isMobile) {
    window.setTimeout(() => {
      void uiMgr.preloadAssetsInBackground(() => gameMgr.state === 'IDLE');
    }, 1800);
  }

  const syncViewport = () => {
    updateAutoLandscapeClass();
    const view = getEffectiveViewportSize();
    applyUiRootScale(uiRoot, view.width, view.height);
    renderer.setSize(view.width, view.height);
    cameraCtrl.setAspect(view.width / view.height);
  };

  // Start traditional Malay music & mobile landscape lock seamlessly on user's first interaction
  window.addEventListener(
    'pointerdown',
    () => {
      audio.unlock();
      if (isMobile) {
        void requestMobileLandscapeLock().then(syncViewport);
      }
    },
    { once: true }
  );

  canvas.addEventListener('pointermove', (e) => {
    gameMgr.handleCanvasPointerMove(e.clientX, e.clientY, canvas);
  });
  canvas.addEventListener('pointerdown', (e) => {
    gameMgr.handleCanvasPointerDown(e.clientX, e.clientY, e.button, canvas);
  });
  window.addEventListener('pointerup', () => {
    gameMgr.handleCanvasPointerUp();
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      cameraCtrl.zoom(e.deltaY);
    },
    { passive: false }
  );

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      gameMgr.togglePause();
    } else if (e.key === 'r' || e.key === 'R') {
      cameraCtrl.resetView();
    } else if (e.key === 'q' || e.key === 'Q') {
      gameMgr.rotateHand(-0.18);
    } else if (e.key === 'e' || e.key === 'E') {
      gameMgr.rotateHand(0.18);
    } else if (e.key === ' ') {
      gameMgr.triggerMenimbangToss();
    } else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
      gameMgr.nudgeMenimbangHand(-0.22, 0);
    } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
      gameMgr.nudgeMenimbangHand(0.22, 0);
    } else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
      gameMgr.nudgeMenimbangHand(0, -0.2);
    } else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
      gameMgr.nudgeMenimbangHand(0, 0.2);
    }
  });

  window.addEventListener('resize', syncViewport);
  window.addEventListener('orientationchange', () => {
    syncViewport();
    window.setTimeout(syncViewport, 180);
  });

  let lastTime = performance.now();
  function animate(now: number): void {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (gameMgr.state !== 'IDLE' || !uiMgr.isFullscreenModalOpen()) {
      gameMgr.update(dt);
      renderer.render(scene, cameraCtrl.camera);
    }
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);
}

void bootstrap();
