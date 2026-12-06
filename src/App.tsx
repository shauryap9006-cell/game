import { useEffect, useMemo, useRef, useState } from 'react';
import { createEmptyMaterials } from './core/inventory';
import {
  BIOME_LABELS,
  BlueprintKind,
  DEFAULT_SETTINGS,
  GameMode,
  GameSettings,
  HERO_OPTIONS,
  HeroId,
  HotbarSlotId,
  HudSnapshot,
  LoadingProgress,
} from './core/types';
import { GameEngine } from './engine/GameEngine';
import { GameHud } from './ui/GameHud';
import { InventoryModal } from './ui/InventoryModal';
import { LoadingScreen } from './ui/LoadingScreen';
import { ParchmentMapModal } from './ui/ParchmentMapModal';
import { PauseModal } from './ui/PauseModal';
import { PhotoModeOverlay } from './ui/PhotoModeOverlay';
import { TitleOverlay } from './ui/TitleOverlay';

const INITIAL_HUD: HudSnapshot = {
  headingDeg: 0,
  timeOfDay: DEFAULT_SETTINGS.timeOfDay,
  timeLabel: '11:00 · Morning',
  dayCount: 1,
  isNight: false,
  biome: 'meadow',
  biomeLabel: BIOME_LABELS.meadow,
  orbsCollected: 0,
  orbsTotal: 24,
  discoveredLandmarks: ['elder_tree'],
  totalLandmarks: 12,
  isGliding: false,
  isCrouching: false,
  inUpdraft: false,
  nearbyPrompt: null,
  pointerLocked: false,
  heroX: 0,
  heroZ: 26,
  heroSpeed: 0,
  hp: 100,
  maxHp: 100,
  stamina: 100,
  maxStamina: 100,
  inSanctuary: false,
  activeSlot: 1,
  activeBlueprint: 'cottage',
  materials: createEmptyMaterials(),
  stash: createEmptyMaterials(),
  tonics: 1,
  bladeTier: 0,
  armorTier: 0,
  hasCharm: false,
  missions: [],
  activeMissionText: null,
  activeWaveText: null,
  nearbyMonsters: 0,
  playerStructures: [],
  nearStation: null,
  inventoryOpen: false,
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [mode, setMode] = useState<GameMode>('loading');
  const [progress, setProgress] = useState<LoadingProgress>({
    percent: 4,
    stage: 'Stretching canvas...',
  });
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [settings, setSettings] = useState<GameSettings>({ ...DEFAULT_SETTINGS });
  const [mapOpen, setMapOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    document.body.dataset.state = 'loading';
    const params = new URLSearchParams(window.location.search);
    const autostart = params.get('autostart') === '1';
    const heroParam = params.get('hero') as HeroId | null;

    const engine = new GameEngine(mount, {
      onProgress: (p) => setProgress(p),
      onModeChange: (nextMode) => setMode(nextMode),
      onHudUpdate: (snapshot) => setHud(snapshot),
      onSettingsChange: (nextSettings) => setSettings(nextSettings),
      onMapOpenChange: (open) => setMapOpen(open),
      onToast: (msg) => {
        setToast(msg);
        if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
      },
    });
    engineRef.current = engine;

    if (heroParam && HERO_OPTIONS.some((h) => h.id === heroParam)) {
      engine.updateSettings({ hero: heroParam });
    }

    engine.init(autostart).catch((err) => {
      console.error('Failed to initialize Verdantia engine:', err);
    });

    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleStart = () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    engineRef.current?.startGame(true);
  };

  const hudCallbacks = useMemo(
    () => ({
      onTouchMove: (x: number, z: number, sprint: boolean) => engineRef.current?.setTouchMovement(x, z, sprint),
      onTouchLook: (dx: number, dy: number) => engineRef.current?.addTouchLook(dx, dy),
      onTouchJump: (pressed: boolean) => engineRef.current?.triggerTouchJump(pressed),
      onTouchInteract: () => engineRef.current?.triggerTouchInteract(),
      onTouchAttack: () => engineRef.current?.triggerTouchAttack(),
      onSelectSlot: (s: HotbarSlotId) => engineRef.current?.selectHotbarSlot(s),
      onSelectBlueprint: (k: BlueprintKind) => engineRef.current?.selectBlueprint(k),
      onRotateBlueprint: () => engineRef.current?.rotateGhost(),
      onToggleInventory: () => engineRef.current?.toggleInventoryModal(),
      onUseTonic: () => engineRef.current?.useHealingTonic(),
      onCycleHero: () => engineRef.current?.cycleHero(),
      onToggleMute: () => engineRef.current?.toggleMute(),
      onOpenMap: () => engineRef.current?.toggleWorldMap(),
      onEnterPhotoMode: () => engineRef.current?.togglePhotoMode(),
      onPause: () => engineRef.current?.pauseGame(),
    }),
    []
  );

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#182032]">
      <div ref={canvasMountRef} className="absolute inset-0 h-full w-full" />

      {mode === 'loading' && <LoadingScreen progress={progress} />}

      {mode === 'title' && (
        <TitleOverlay
          settings={settings}
          onStart={handleStart}
          onUpdateSettings={(partial) => engineRef.current?.updateSettings(partial)}
        />
      )}

      {mode === 'playing' && (
        <GameHud
          hud={hud}
          heroId={settings.hero}
          muted={settings.muted}
          toast={toast}
          {...hudCallbacks}
        />
      )}

      {mode === 'playing' && hud.inventoryOpen && (
        <InventoryModal
          hud={hud}
          onCraft={(id) => engineRef.current?.craftRecipe(id)}
          onUseTonic={() => engineRef.current?.useHealingTonic()}
          onDepositStash={(key) => engineRef.current?.depositToStash(key)}
          onWithdrawStash={(key) => engineRef.current?.withdrawFromStash(key)}
          onSelectBlueprint={(kind) => engineRef.current?.selectBlueprint(kind)}
          onClose={() => engineRef.current?.toggleInventoryModal(false)}
        />
      )}

      {mode === 'playing' && mapOpen && (
        <ParchmentMapModal hud={hud} onClose={() => engineRef.current?.toggleWorldMap(false)} />
      )}

      {mode === 'paused' && (
        <PauseModal
          settings={settings}
          orbsCollected={hud.orbsCollected}
          orbsTotal={hud.orbsTotal}
          onUpdateSettings={(partial) => engineRef.current?.updateSettings(partial)}
          onResume={() => engineRef.current?.resumeGame()}
          onResetPosition={() => {
            engineRef.current?.resetHeroPosition();
            engineRef.current?.resumeGame();
          }}
          onReturnToTitle={() => engineRef.current?.returnToTitle()}
        />
      )}

      {mode === 'photo' && (
        <PhotoModeOverlay
          timeOfDay={settings.timeOfDay}
          painterlyIntensity={settings.painterlyIntensity}
          onChangeTime={(h) => engineRef.current?.updateSettings({ timeOfDay: h, autoDayCycle: false })}
          onChangeFov={(f) => engineRef.current?.setPhotoFov(f)}
          onChangePainterly={(v) => engineRef.current?.updateSettings({ painterlyIntensity: v })}
          onCapture={() => engineRef.current?.capturePhotoPng()}
          onExit={() => engineRef.current?.togglePhotoMode()}
        />
      )}
    </main>
  );
}
