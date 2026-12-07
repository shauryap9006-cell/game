import type GUI from 'lil-gui';
import * as THREE from 'three';
import { ForestSoundscape } from '../audio/soundscape';
import { createIdleAnimState } from '../characters/hero';
import { CameraRig } from '../core/camera';
import { InputFrame, InputManager } from '../core/input';
import { CraftRecipeId, SurvivalInventory } from '../core/inventory';
import {
  attachPerfHarness,
  getBenchQueryConfig,
  installBenchRandomSeed,
  isBenchRequested,
} from '../bench/perfHarness';
import { PainterlyPostPipeline, WATER_RENDER_LAYER } from '../core/postprocess';
import { PERF_FLAGS } from '../core/perfFlags';
import {
  BIOME_LABELS,
  BlueprintKind,
  DEFAULT_SETTINGS,
  GameMode,
  GameSettings,
  HERO_OPTIONS,
  HeldItemVisualKind,
  HeroId,
  HotbarSlotId,
  HudSnapshot,
  LoadingProgress,
  QualityPreset,
  ResourceKey,
  SitPhase,
  SmartSeatAnchor,
} from '../core/types';
import { WindSystem } from '../core/wind';
import { HeroController } from '../physics/controller';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { BrushTextureSet, createBrushTextureSet } from '../textures/brushAtlas';
import { LAKE_CENTER_X, LAKE_CENTER_Z, WATER_LEVEL, WORLD_LANDMARKS, getStreamCenterX, getWalkableHeight, sampleTerrain } from '../utils/noise';
import { clamp, wrapAngle } from '../utils/random';
import { BLUEPRINT_CATALOG, BLUEPRINT_ORDER } from '../world/buildingCatalog';
import { isNightSpawnWindow } from '../world/monsters';
import { SkyAndLighting } from '../world/sky';
import { WorldScene } from './worldScene';

export interface GameEngineCallbacks {
  onProgress: (progress: LoadingProgress) => void;
  onModeChange: (mode: GameMode) => void;
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onSettingsChange: (settings: GameSettings) => void;
  onMapOpenChange?: (open: boolean) => void;
  onToast: (message: string) => void;
}

const FIXED_DT = 1 / 60;

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class GameEngine {
  public readonly isSoftwareGl: boolean;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly cameraRig: CameraRig;
  public readonly input = new InputManager();
  public readonly wind = new WindSystem();
  public readonly sound = new ForestSoundscape();
  public readonly settings: GameSettings = { ...DEFAULT_SETTINGS };
  public readonly inventory = new SurvivalInventory();

  private mode: GameMode = 'loading';
  private readonly callbacks: GameEngineCallbacks;
  private readonly mountEl: HTMLElement;
  private readonly shared: SharedPainterlyUniforms;
  private readonly world = new WorldScene();

  private brushes!: BrushTextureSet;
  private post!: PainterlyPostPipeline;
  private controller!: HeroController;

  private gui: GUI | null = null;
  private guiLoading = false;
  private guiVisible = false;
  private worldReady = false;
  private mapOpen = false;
  private inventoryOpen = false;

  private activeSlot: HotbarSlotId = 1;
  private activeBlueprint: BlueprintKind = 'cottage';
  private dayCount = 1;
  private attackCooldown = 0;
  private hitStopTimer = 0;
  private pendingSwing: {
    kind: 'chop' | 'slash';
    timer: number;
    dayFloat: number;
  } | null = null;
  private dodgeCooldown = 0;
  private dodgeIframes = 0;
  private sitState: {
    phase: SitPhase;
    seat: SmartSeatAnchor | null;
    kind: 'ground' | 'bench' | 'log' | 'pier' | 'step';
    timer: number;
    duration: number;
    startX: number;
    startY: number;
    startZ: number;
    startYaw: number;
    seatTopY: number;
  } = {
    phase: 'none',
    seat: null,
    kind: 'ground',
    timer: 0,
    duration: 0.45,
    startX: 0,
    startY: 0,
    startZ: 0,
    startYaw: 0,
    seatTopY: 0,
  };

  private frameId = 0;
  private disposed = false;
  private lastTimestamp = 0;
  private simTime = 0;
  private accumulator = 0;
  private hudThrottleTimer = 0;
  private autoQualityTimer = 0;
  private smoothFps = 60;
  private maxUserQuality: QualityPreset = 'high';
  private userShadowsPref = true;
  private lowFpsStreak = 0;
  private highFpsStreak = 0;
  private appliedRenderScale = -1;
  private appliedPostRenderScale = -1;
  private appliedWorldQuality: QualityPreset | null = null;
  private appliedPostQuality: QualityPreset | null = null;
  private appliedHero: HeroId | null = null;
  private appliedWorldShadows: boolean | null = null;
  private appliedRendererShadows: boolean | null = null;
  private appliedMuted: boolean | null = null;
  private orbsCollected = 0;
  private wasGliding = false;
  private swimRippleTimer = 0;
  private contextLost = false;
  private renderSeq = 0;
  private readonly benchMode = isBenchRequested();
  private benchPausedTick = false;
  private benchStartMs = 0;
  private resetBenchSeed: (s?: number) => void = () => {};

  private readonly _heroPos = new THREE.Vector3(0, 2.35, 26);
  private readonly _heroVel = new THREE.Vector3();
  private readonly _camDir = new THREE.Vector3();

  constructor(mountEl: HTMLElement, callbacks: GameEngineCallbacks) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;
    this.benchStartMs = performance.now();
    if (this.benchMode) {
      const bcfg = getBenchQueryConfig();
      this.resetBenchSeed = installBenchRandomSeed(bcfg.seed);
      if (bcfg.quality) this.settings.quality = bcfg.quality;
      if (bcfg.timeOfDay !== undefined) this.settings.timeOfDay = bcfg.timeOfDay;
    }
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, mountEl.clientWidth || window.innerWidth);
    const height = Math.max(1, mountEl.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.settings.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    if (PERF_FLAGS.opt_shadow_cull_cache) {
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.setPixelRatio(this.computePixelRatio());
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'game-canvas');
    mountEl.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2('#b4dce6', 0.0052);
    this.cameraRig = new CameraRig(width / height);
    if (PERF_FLAGS.feat_water_scene_copy) {
      this.cameraRig.camera.layers.enable(WATER_RENDER_LAYER);
    }

    this.shared = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.72, -0.45).normalize() },
      uSunColor: { value: new THREE.Color('#fff1cc') },
      uShadowTint: { value: new THREE.Color('#465b91') },
      uSkyColor: { value: new THREE.Color('#8ec7f0') },
      uFogColor: { value: new THREE.Color('#b4dce6') },
      uSunGlowColor: { value: new THREE.Color('#ffe49e') },
      uFogDensity: { value: 0.0052 },
      uWindDir: { value: new THREE.Vector2(0.84, 0.54) },
      uWindStrength: { value: 1.0 },
      uHeroPos: { value: new THREE.Vector3(0, 2.35, 26) },
      uNightFactor: { value: 0.0 },
      uShimmerStrength: { value: 0.78 },
      uShakePos: { value: new THREE.Vector3(0, -999, 0) },
      uShakeStrength: { value: 0.0 },
    };

    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer.domElement.addEventListener('click', this.handleCanvasClick);
    window.addEventListener('resize', this.handleResize);

    this.input.attach(this.renderer.domElement, () => {
      this.pushHudSnapshot();
    });
  }

  public async init(autostart: boolean): Promise<void> {
    const yieldFrame = () => new Promise<void>((resolve) => window.setTimeout(resolve, 16));

    this.callbacks.onProgress({ percent: 12, stage: 'Mixing oil-impasto brush atlases & paper grain...' });
    await yieldFrame();
    if (this.disposed) return;
    this.brushes = createBrushTextureSet(this.renderer);

    this.controller = new HeroController(0, 26);
    this._heroPos.set(this.controller.state.x, this.controller.state.y, this.controller.state.z);
    this.shared.uHeroPos.value.copy(this._heroPos);

    const built = await this.world.build(
      this.scene,
      this.shared,
      this.brushes,
      this.isSoftwareGl,
      this._heroPos,
      this.controller.state.yaw,
      this.settings.hero,
      this.callbacks.onProgress,
      () => this.disposed
    );
    if (!built || this.disposed) return;
    this.worldReady = true;
    this.syncEquippedToolVisual();

    this.callbacks.onProgress({ percent: 95, stage: 'Composing Anisotropic Kuwahara filter & forest ambience...' });
    await yieldFrame();
    if (this.disposed) return;

    const width = Math.max(1, this.mountEl.clientWidth || window.innerWidth);
    const height = Math.max(1, this.mountEl.clientHeight || window.innerHeight);
    this.post = new PainterlyPostPipeline(
      this.renderer,
      this.scene,
      this.cameraRig.camera,
      this.brushes,
      this.isSoftwareGl,
      width,
      height
    );
    if (PERF_FLAGS.feat_water_scene_copy) {
      this.world.water.setSharedWaterTargets(this.post.waterTargets);
    }
    this.applySettings(this.settings);

    if (!this.isSoftwareGl) {
      await this.renderer.compileAsync(this.scene, this.cameraRig.camera);
    }

    this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);
    this.callbacks.onProgress({ percent: 100, stage: 'The canvas awakens.' });

    if (this.benchMode) {
      attachPerfHarness(
        {
          isSoftwareGl: this.isSoftwareGl,
          renderer: this.renderer,
          scene: this.scene,
          world: this.world,
          cameraRig: this.cameraRig,
          controller: this.controller,
          input: this.input,
          sound: this.sound,
          post: this.post,
          inventory: this.inventory,
          settings: this.settings,
          engineLoadMs: performance.now() - this.benchStartMs,
          updateSettings: (p) => this.updateSettings(p),
          setPausedForBench: (paused) => {
            this.benchPausedTick = paused;
            if (!paused && !this.disposed) {
              this.lastTimestamp = performance.now();
              if (this.isSoftwareGl) this.afterDraw(this.tick);
              else this.frameId = requestAnimationFrame(this.tick);
            }
          },
          stepBenchFrame: (synInput) => {
            this.mode = 'playing';
            const polled = this.input.poll();
            Object.assign(polled, synInput);
            this.stepPlaying(FIXED_DT, polled);
            if (!this.contextLost) {
              this.syncWaterGraphics();
              if (PERF_FLAGS.opt_shadow_cull_cache && this.renderer.shadowMap.enabled && this.world?.sky?.consumeShadowNeedsUpdate(true)) {
                this.renderer.shadowMap.needsUpdate = true;
              }
              this.post.render(this.renderer, this.scene, this.cameraRig.camera, this.simTime);
              this.renderSeq += 1;
              if (typeof document !== 'undefined' && this.world?.hero) {
                document.body.dataset.heroRendered = this.world.hero.displayedHeroId;
                document.body.dataset.renderSeq = String(this.renderSeq);
              }
            }
          },
          scheduleNextBenchFrame: (cb) => {
            if (this.disposed) return;
            if (this.isSoftwareGl) this.afterDraw(cb);
            else this.frameId = requestAnimationFrame(cb);
          },
          setHeroPositionDirect: (x, y, z, yaw) => {
            this.controller.state.x = x;
            this.controller.state.y = y;
            this.controller.state.z = z;
            this.controller.state.vx = 0;
            this.controller.state.vy = 0;
            this.controller.state.vz = 0;
            this.controller.state.yaw = yaw;
            this._heroPos.set(x, y, z);
            this._heroVel.set(0, 0, 0);
            this.shared.uHeroPos.value.copy(this._heroPos);
          },
        },
        this.resetBenchSeed
      );
    }

    if (autostart) {
      this.startGame(false);
    } else {
      this.setMode('title');
    }

    if (import.meta.env.DEV && typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__verdantiaPhotoView = (
        camX: number,
        camY: number,
        camZ: number,
        targetX: number,
        targetY: number,
        targetZ: number,
        relativeToTerrain = true
      ): void => {
        if (this.mode !== 'photo') {
          this.setMode('photo');
        }
        this.cameraRig.setPhotoPose(camX, camY, camZ, targetX, targetY, targetZ, relativeToTerrain);
        this.world.sky?.invalidateShadows();
        this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);
        if (PERF_FLAGS.opt_shadow_cull_cache && this.renderer.shadowMap.enabled) {
          this.renderer.shadowMap.needsUpdate = true;
        }
      };

      (window as unknown as Record<string, unknown>).__verdantiaSim = {
        setTimeOfDay: (h: number) => this.updateSettings({ timeOfDay: h, autoDayCycle: false }),
        giveStarterPack: () => {
          this.inventory.addResource('wood', 30);
          this.inventory.addResource('thatch', 24);
          this.inventory.addResource('stone', 24);
          this.inventory.addResource('ore', 12);
          this.inventory.addResource('crystal', 6);
          this.inventory.addResource('bones', 8);
          this.pushHudSnapshot();
        },
        selectSlot: (s: HotbarSlotId) => this.selectHotbarSlot(s),
        selectBlueprint: (k: BlueprintKind) => this.selectBlueprint(k),
        spawnNightMonsterNearHero: () => {
          const forwardYaw = this.controller.state.yaw;
          const x = this._heroPos.x - Math.sin(forwardYaw + 0.25) * 4.8;
          const z = this._heroPos.z - Math.cos(forwardYaw + 0.25) * 4.8;
          this.world.monsters.spawnMonster('skeleton_warrior', x, z, null);
        },
        getAudit: () => ({
          hero: this.settings.hero,
          displayedHeroId: this.world.hero.displayedHeroId,
          heroAudit: this.world.hero.getLoadedHeroAudit(),
          monsterAudit: this.world.monsters.getDebugAudit(),
          activeMonsters: this.world.monsters.active.length,
          buildings: this.world.buildings.placed.length,
          materials: { ...this.inventory.materials },
        }),
      };
    }

    this.lastTimestamp = performance.now();
    this.tick();
  }

  public startGame(requestLock = true): void {
    this.sound.unlock();
    this.sound.setPaused(false);
    this.input.clearAll();
    this.cameraRig.snapToHero(this._heroPos, this.controller.state.yaw);
    this.setMode('playing');
    if (requestLock) {
      this.input.requestPointerLock();
    }
    this.pushHudSnapshot();
  }

  public pauseGame(): void {
    if (this.mode !== 'playing') return;
    if (this.mapOpen) this.toggleWorldMap(false);
    if (this.inventoryOpen) this.toggleInventoryModal(false);
    this.input.exitPointerLock();
    this.input.clearAll();
    this.sound.setPaused(true);
    this.callbacks.onSettingsChange({ ...this.settings });
    this.setMode('paused');
  }

  public toggleWorldMap(force?: boolean): void {
    if (this.mode !== 'playing') return;
    const next = force ?? !this.mapOpen;
    if (next === this.mapOpen) return;
    this.mapOpen = next;
    if (this.mapOpen) {
      this.inventoryOpen = false;
      this.input.exitPointerLock();
    }
    this.input.clearAll();
    this.callbacks.onMapOpenChange?.(this.mapOpen);
    this.pushHudSnapshot();
  }

  public toggleInventoryModal(force?: boolean): void {
    if (this.mode !== 'playing') return;
    const next = force ?? !this.inventoryOpen;
    if (next === this.inventoryOpen) return;
    this.inventoryOpen = next;
    if (this.inventoryOpen) {
      this.mapOpen = false;
      this.callbacks.onMapOpenChange?.(false);
      this.input.exitPointerLock();
    }
    this.input.clearAll();
    this.pushHudSnapshot();
  }

  public selectHotbarSlot(slot: HotbarSlotId): void {
    this.activeSlot = slot;
    this.attackCooldown = slot === 4 ? 0 : Math.min(this.attackCooldown, 0.08);
    this.syncEquippedToolVisual();
    const labels: Record<HotbarSlotId, string> = {
      1: this.settings.hero === 'knight' ? 'Blade & Axe' : 'Woodman Axe & Blade',
      2: 'Meadow Scythe',
      3: this.settings.hero === 'mage' ? 'Arcane Wand Bolt' : 'Torch & Fire Bolt',
      4: `Build Hammer (${BLUEPRINT_CATALOG[this.activeBlueprint].name})`,
    };
    this.callbacks.onToast(`Equipped [${slot}]: ${labels[slot]}`);
    this.pushHudSnapshot();
  }

  public selectBlueprint(kind: BlueprintKind): void {
    this.activeBlueprint = kind;
    this.activeSlot = 4;
    this.syncEquippedToolVisual();
    this.callbacks.onToast(`Blueprint: ${BLUEPRINT_CATALOG[kind].name}`);
    this.pushHudSnapshot();
  }

  public rotateGhost(): void {
    this.world.buildings.ghostYawOffset += Math.PI / 6;
    this.callbacks.onToast('Rotated building blueprint');
  }

  public useHealingTonic(): void {
    if (this.inventory.useTonic()) {
      this.sound.playOrbChime();
      this.world.vfx.spawnMagicBurst(this._heroPos.x, this._heroPos.y + 1.2, this._heroPos.z, 0x6ef79a, 14, 3.6);
      this.callbacks.onToast(`Drank Healing Tonic (+55 HP, ${this.inventory.tonics} left)`);
      this.pushHudSnapshot();
    } else if (this.inventory.tonics <= 0) {
      this.callbacks.onToast('No Healing Tonics left (craft one in Bag [B]).');
    } else {
      this.callbacks.onToast('Health is already full!');
    }
  }

  public craftRecipe(recipeId: CraftRecipeId): void {
    const station = this.worldReady ? this.world.buildings.getNearestStation(this._heroPos.x, this._heroPos.z) : null;
    const res = this.inventory.craft(recipeId, station === 'smithy');
    if (res.ok) this.sound.playBuildHammer();
    this.callbacks.onToast(res.message);
    this.pushHudSnapshot();
  }

  public depositToStash(key: ResourceKey): void {
    const moved = this.inventory.depositToStash(key, 5);
    if (moved > 0) this.callbacks.onToast(`Stored ${moved} ${key} in Oak Chest`);
    this.pushHudSnapshot();
  }

  public withdrawFromStash(key: ResourceKey): void {
    const moved = this.inventory.withdrawFromStash(key, 5);
    if (moved > 0) this.callbacks.onToast(`Withdrew ${moved} ${key} from Oak Chest`);
    this.pushHudSnapshot();
  }

  public triggerRestAtHearth(): void {
    if (!this.worldReady) return;
    const station = this.world.buildings.getNearestStation(this._heroPos.x, this._heroPos.z);
    if (station !== 'hearth' && station !== 'smithy') {
      this.callbacks.onToast('Build a Campfire or Stage 3 Cottage Hearth nearby to Rest (R).');
      return;
    }
    const isNight = isNightSpawnWindow(this.settings.timeOfDay) || this.settings.timeOfDay >= 18.0;
    if (isNight) {
      if (this.settings.timeOfDay >= 18.0) this.dayCount += 1;
      this.settings.timeOfDay = 6.6;
      this.callbacks.onToast(`Rested until Golden Dawn (Day ${this.dayCount}) · Full HP & Stamina`);
    } else {
      this.settings.timeOfDay = 19.6;
      this.callbacks.onToast('Rested until Starlight Dusk · Monsters emerge in the wild!');
    }
    this.inventory.healFull();
    this.sound.playLandmarkChime();
    this.world.vfx.spawnMagicBurst(this._heroPos.x, this._heroPos.y + 1.2, this._heroPos.z, 0xffe49e, 18, 4.2);
    this.callbacks.onSettingsChange({ ...this.settings });
    this.pushHudSnapshot();
  }

  public resumeGame(): void {
    if (this.mode !== 'paused') return;
    this.sound.unlock();
    this.sound.setPaused(false);
    this.input.clearAll();
    this.setMode('playing');
  }

  public returnToTitle(): void {
    if (this.mapOpen) this.toggleWorldMap(false);
    if (this.inventoryOpen) this.toggleInventoryModal(false);
    this.input.exitPointerLock();
    this.input.clearAll();
    this.sound.setPaused(false);
    this.setMode('title');
  }

  public resetHeroPosition(): void {
    this.controller.resetToSpawn(0, 26);
    this.sitState.phase = 'none';
    this.sitState.seat = null;
    this._heroPos.set(this.controller.state.x, this.controller.state.y, this.controller.state.z);
    this.shared.uHeroPos.value.copy(this._heroPos);
    this.world.hero.update(
      FIXED_DT,
      this.simTime,
      this._heroPos,
      0,
      createIdleAnimState(),
      this.shared.uNightFactor.value,
      this._heroPos.y,
      this.inventory.hasCharm
    );
    this.cameraRig.snapToHero(this._heroPos, 0);
    this.callbacks.onToast('Returned to Sunlit Trailhead');
  }

  public togglePhotoMode(): void {
    if (this.mode === 'playing') {
      if (this.mapOpen) this.toggleWorldMap(false);
      if (this.inventoryOpen) this.toggleInventoryModal(false);
      this.input.exitPointerLock();
      this.input.clearAll();
      this.cameraRig.enterPhotoMode();
      this.callbacks.onSettingsChange({ ...this.settings });
      this.setMode('photo');
    } else if (this.mode === 'photo') {
      this.input.clearAll();
      this.cameraRig.snapToHero(this._heroPos, this.controller.state.yaw);
      this.setMode('playing');
    }
  }

  public setPhotoFov(fov: number): void {
    this.cameraRig.photoFov = fov;
    if (this.mode === 'photo') {
      this.cameraRig.camera.fov = fov;
      this.cameraRig.camera.updateProjectionMatrix();
    }
  }

  public capturePhotoPng(): void {
    if (this.contextLost) return;
    if (PERF_FLAGS.opt_shadow_cull_cache && this.renderer.shadowMap.enabled) {
      this.world?.sky?.invalidateShadows();
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.post.render(this.renderer, this.scene, this.cameraRig.camera, this.simTime);
    const dataUrl = this.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `verdantia-painting-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    this.callbacks.onToast('Saved painting PNG screenshot');
  }

  public toggleMute(): void {
    this.updateSettings({ muted: !this.settings.muted });
  }

  public cycleHero(): void {
    const idx = HERO_OPTIONS.findIndex((h) => h.id === this.settings.hero);
    const next = HERO_OPTIONS[(idx + 1) % HERO_OPTIONS.length];
    this.updateSettings({ hero: next.id });
    this.callbacks.onToast(`Switched hero: ${next.label} (${next.subtitle})`);
  }

  public setTouchMovement(x: number, z: number, sprint: boolean): void {
    this.input.touchMoveX = x;
    this.input.touchMoveZ = z;
    this.input.touchSprint = sprint;
  }

  public addTouchLook(dx: number, dy: number): void {
    this.input.addTouchLook(dx, dy);
  }

  public triggerTouchJump(pressed: boolean): void {
    this.input.triggerTouchJump(pressed);
  }

  public triggerTouchInteract(): void {
    this.input.triggerTouchInteract();
  }

  public triggerTouchAttack(): void {
    this.input.triggerTouchAttack();
  }

  public updateSettings(partial: Partial<GameSettings>): void {
    Object.assign(this.settings, partial);
    if (partial.quality) {
      const preset = partial.quality;
      this.maxUserQuality = preset;
      this.lowFpsStreak = 0;
      this.highFpsStreak = 0;
      this.settings.renderScale = preset === 'low' ? 0.75 : preset === 'medium' ? 0.9 : preset === 'high' ? 1.0 : 1.25;
      this.settings.shadows = preset !== 'low';
      this.userShadowsPref = this.settings.shadows;
    } else if (partial.shadows !== undefined) {
      this.userShadowsPref = partial.shadows;
    }
    if (partial.timeOfDay !== undefined && this.worldReady && PERF_FLAGS.opt_shadow_cull_cache) {
      this.world.sky.invalidateShadows();
    }
    this.applySettings(this.settings);
    this.callbacks.onSettingsChange({ ...this.settings });
  }

  private syncEquippedToolVisual(): void {
    if (!this.worldReady) return;
    let visual: HeldItemVisualKind = 'axe';
    if (this.activeSlot === 1) {
      visual = this.settings.hero === 'knight' ? 'sword' : 'axe';
    } else if (this.activeSlot === 2) {
      visual = 'scythe';
    } else if (this.activeSlot === 3) {
      visual = this.settings.hero === 'mage' ? 'wand' : 'torch';
    } else {
      visual = 'hammer';
    }
    this.world.hero.setEquippedTool(visual);
  }

  private applySettings(s: GameSettings, isGovernorAdjust = false): void {
    if (!isGovernorAdjust && this.appliedWorldQuality === null) {
      this.maxUserQuality = s.quality;
      this.userShadowsPref = s.shadows;
    }

    const useDeltaApply = PERF_FLAGS.opt_governor_ui_audio;
    const width = Math.max(1, this.mountEl.clientWidth || window.innerWidth);
    const height = Math.max(1, this.mountEl.clientHeight || window.innerHeight);
    const pr = this.computePixelRatio();

    if (!useDeltaApply || Math.abs(this.appliedRenderScale - pr) > 1e-4) {
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(width, height);
      this.appliedRenderScale = pr;
    }
    if (this.post && (!useDeltaApply || Math.abs(this.appliedPostRenderScale - pr) > 1e-4)) {
      this.post.setSize(width, height, pr);
      this.appliedPostRenderScale = pr;
    }

    if (this.worldReady) {
      if (!useDeltaApply || this.appliedWorldShadows !== s.shadows) {
        this.world.sky.setShadowsEnabled(s.shadows, this.isSoftwareGl);
        this.appliedWorldShadows = s.shadows;
      }
      if (!useDeltaApply || this.appliedWorldQuality !== s.quality) {
        this.world.setGrassDensity(s.quality);
        this.appliedWorldQuality = s.quality;
      }
      if (!useDeltaApply || this.appliedHero !== s.hero) {
        this.world.setHeroModel(s.hero);
        this.syncEquippedToolVisual();
        this.appliedHero = s.hero;
      }
    }

    if (!useDeltaApply || this.appliedRendererShadows !== s.shadows) {
      this.renderer.shadowMap.enabled = s.shadows && !this.isSoftwareGl;
      if (PERF_FLAGS.opt_shadow_cull_cache && this.renderer.shadowMap.enabled) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.appliedRendererShadows = s.shadows;
    }

    this.shared.uShimmerStrength.value = s.painterlyIntensity;
    if (this.post && (!useDeltaApply || this.appliedPostQuality !== s.quality)) {
      this.post.setQuality(s.quality);
      this.appliedPostQuality = s.quality;
    }
    this.post?.setPainterlyIntensity(s.painterlyIntensity);

    if (!useDeltaApply || this.appliedMuted !== s.muted) {
      this.sound.setMuted(s.muted);
      this.appliedMuted = s.muted;
    }
  }

  private computePixelRatio(): number {
    if (this.isSoftwareGl) return 1;
    const base = Math.min(window.devicePixelRatio || 1, 2);
    return Math.max(0.75, Math.min(2.0, base * this.settings.renderScale));
  }

  private setMode(next: GameMode): void {
    this.mode = next;
    document.body.dataset.state = next;
    this.callbacks.onModeChange(next);
  }

  private toggleDebugGui(): void {
    this.guiVisible = !this.guiVisible;
    if (!this.gui) {
      if (this.guiVisible && !this.guiLoading) {
        this.guiLoading = true;
        void import('./debugGui')
          .then(({ createAtelierDebugGui }) => {
            this.guiLoading = false;
            if (this.disposed) return;
            this.gui = createAtelierDebugGui(this.settings, (partial) => this.updateSettings(partial));
            if (this.guiVisible) this.gui.show();
            else this.gui.hide();
          })
          .catch(() => {
            this.guiLoading = false;
          });
      }
      return;
    }
    if (this.guiVisible) this.gui.show();
    else this.gui.hide();
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 90);
    }
  }

  private handleHeroDefeat(): void {
    this.world.hero.triggerAction('death', 1.1);
    this.inventory.healFull();
    this.world.missions.resetActiveWavesOnDefeat();
    this.world.monsters.clearAllOnRespawn();
    this.sitState.phase = 'none';
    this.sitState.seat = null;
    const home = this.world.buildings.getLatestHomeSpawn();
    this.controller.resetToSpawn(home.x, home.z);
    this._heroPos.set(this.controller.state.x, this.controller.state.y, this.controller.state.z);
    this.shared.uHeroPos.value.copy(this._heroPos);
    if (isNightSpawnWindow(this.settings.timeOfDay)) {
      this.dayCount += 1;
      this.settings.timeOfDay = 6.8;
      this.callbacks.onSettingsChange({ ...this.settings });
    }
    this.cameraRig.snapToHero(this._heroPos, 0);
    this.callbacks.onToast('Defeated! Awoke safely at sanctuary with all gear & materials intact.');
    this.pushHudSnapshot();
  }

  private tick = (): void => {
    if (this.disposed || this.benchPausedTick) return;

    const now = performance.now();
    const rawDt = Math.max(0.001, (now - this.lastTimestamp) / 1000);
    this.lastTimestamp = now;
    const dt = this.benchMode ? FIXED_DT : Math.min(rawDt, 0.05);

    if (!this.benchMode && !this.isSoftwareGl && this.mode === 'playing') {
      const clampedFpsDt = Math.max(0.008, Math.min(rawDt, 0.25));
      this.smoothFps = this.smoothFps * 0.94 + (1 / clampedFpsDt) * 0.06;
      this.autoQualityTimer += dt;
      if (PERF_FLAGS.opt_governor_ui_audio) {
        if (this.autoQualityTimer > 4.0) {
          this.autoQualityTimer = 0;
          const order: QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
          const curIdx = order.indexOf(this.settings.quality);
          const maxIdx = order.indexOf(this.maxUserQuality);
          if (this.smoothFps < 24 && curIdx > 0) {
            this.lowFpsStreak++;
            this.highFpsStreak = 0;
            if (this.lowFpsStreak >= 2) {
              this.lowFpsStreak = 0;
              const nextQ = order[curIdx - 1];
              this.settings.quality = nextQ;
              this.settings.renderScale = nextQ === 'low' ? 0.75 : nextQ === 'medium' ? 0.9 : 1.0;
              this.settings.shadows = this.userShadowsPref && nextQ !== 'low';
              this.applySettings(this.settings, true);
              this.callbacks.onSettingsChange({ ...this.settings });
            }
          } else if (this.smoothFps > 52 && curIdx < maxIdx) {
            this.highFpsStreak++;
            this.lowFpsStreak = 0;
            if (this.highFpsStreak >= 2) {
              this.highFpsStreak = 0;
              const nextQ = order[curIdx + 1];
              this.settings.quality = nextQ;
              this.settings.renderScale = nextQ === 'medium' ? 0.9 : nextQ === 'high' ? 1.0 : 1.25;
              this.settings.shadows = this.userShadowsPref;
              this.applySettings(this.settings, true);
              this.callbacks.onSettingsChange({ ...this.settings });
            }
          } else {
            this.lowFpsStreak = 0;
            this.highFpsStreak = 0;
          }
        }
      } else if (this.autoQualityTimer > 6.0) {
        this.autoQualityTimer = 0;
        if (this.smoothFps < 26 && this.settings.quality === 'ultra') {
          this.updateSettings({ quality: 'high' });
        } else if (this.smoothFps < 22 && this.settings.quality === 'high') {
          this.updateSettings({ quality: 'medium' });
        }
      }
    }

    const inp = this.input.poll();
    if (inp.debugJustPressed) this.toggleDebugGui();
    if (inp.muteJustPressed) this.toggleMute();
    if (inp.cycleHeroJustPressed) this.cycleHero();

    if (this.mode === 'title') {
      if (inp.startJustPressed) {
        this.startGame(false);
      } else {
        this.stepTitleFlyover(dt);
      }
    } else if (this.mode === 'playing') {
      if (this.inventoryOpen) {
        if (inp.inventoryJustPressed || inp.pauseJustPressed) {
          this.toggleInventoryModal(false);
        } else {
          this.simTime += dt;
          this.world.water.update(this.simTime, this.cameraRig.camera.position);
          this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);
        }
      } else if (this.mapOpen) {
        if (inp.mapJustPressed || inp.pauseJustPressed) {
          this.toggleWorldMap(false);
        } else {
          this.simTime += dt;
          this.world.water.update(this.simTime, this.cameraRig.camera.position);
          this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);
        }
      } else if (inp.inventoryJustPressed) {
        this.toggleInventoryModal(true);
      } else if (inp.mapJustPressed) {
        this.toggleWorldMap(true);
      } else if (inp.pauseJustPressed) {
        this.pauseGame();
      } else if (inp.photoJustPressed) {
        this.togglePhotoMode();
      } else {
        this.stepPlaying(dt, inp);
      }
    } else if (this.mode === 'paused') {
      if (inp.pauseJustPressed) {
        this.resumeGame();
      }
    } else if (this.mode === 'photo') {
      if (inp.photoJustPressed || inp.pauseJustPressed) {
        this.togglePhotoMode();
      } else {
        this.cameraRig.updatePhotoMode(
          dt,
          inp.moveX,
          inp.moveZ,
          inp.photoUp,
          inp.lookDeltaX,
          inp.lookDeltaY,
          inp.sprint
        );
        this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);
        if (PERF_FLAGS.feat_water_positional_audio) {
          this.cameraRig.camera.getWorldDirection(this._camDir);
          const camPos = this.cameraRig.camera.position;
          const isSub =
            camPos.y < WATER_LEVEL - 0.015 &&
            ((Math.abs(camPos.x - getStreamCenterX(camPos.z)) < 26 && camPos.z > -36 && camPos.z < 320) ||
              Math.hypot(camPos.x - LAKE_CENTER_X, camPos.z - LAKE_CENTER_Z) < 67);
          this.sound.update(dt, this.wind.currentStrength, this.shared.uNightFactor.value, camPos.x, camPos.z, {
            camPos,
            camForward: this._camDir,
            camUp: this.cameraRig.camera.up,
            isSubmerged: isSub,
            inWater: false,
            heroSpeed: 0,
            quality: this.settings.quality,
          });
        }
      }
    }

    if (!this.contextLost) {
      this.syncWaterGraphics();
      if (PERF_FLAGS.opt_shadow_cull_cache && this.renderer.shadowMap.enabled && this.world?.sky?.consumeShadowNeedsUpdate(this.mode === 'playing')) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.post.render(this.renderer, this.scene, this.cameraRig.camera, this.simTime);
      this.renderSeq += 1;
      if (typeof document !== 'undefined' && this.world?.hero) {
        document.body.dataset.heroRendered = this.world.hero.displayedHeroId;
        document.body.dataset.renderSeq = String(this.renderSeq);
      }
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private stepTitleFlyover(dt: number): void {
    this.simTime += dt;
    this.cameraRig.updateTitleFlyover(dt, this._heroPos);
    const res = this.world.updateSimulation(this.scene, this.shared, this.wind, this.settings, {
      dt,
      simTime: this.simTime,
      dayFloat: this.dayCount + this.settings.timeOfDay / 24,
      timeOfDay: this.settings.timeOfDay,
      windStrength: this.settings.windStrength,
      autoDayCycle: this.settings.autoDayCycle,
      dayCycleRate: 0.045,
      leafPhysics: this.settings.leafPhysics,
      isPlaying: false,
      heroDodging: false,
      cameraPos: this.cameraRig.camera.position,
      heroPos: this._heroPos,
      heroVel: this._heroVel.set(0, 0, 0),
      heroYaw: this.controller.state.yaw,
      inventory: this.inventory,
      onHeroHit: () => {},
      onCollectPickup: () => {},
      onMissionCompleteToast: () => {},
      onMonsterAttackSound: () => {},
    });
    if (res.timeOfDayDelta > 0) {
      this.settings.timeOfDay = (this.settings.timeOfDay + res.timeOfDayDelta) % 24;
    }
  }

  private stepPlaying(dt: number, inp: ReturnType<InputManager['poll']>): void {
    this.simTime += dt;
    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
    this.dodgeCooldown = Math.max(0, this.dodgeCooldown - dt);
    this.dodgeIframes = Math.max(0, this.dodgeIframes - dt);

    if (this.pendingSwing && this.hitStopTimer <= 0) {
      this.pendingSwing.timer -= dt;
      if (this.pendingSwing.timer <= 0) {
        const sw = this.pendingSwing;
        this.pendingSwing = null;
        this.resolveSwingImpact(sw.kind, sw.dayFloat);
      }
    }

    const dayFloat = this.dayCount + this.settings.timeOfDay / 24;
    const stNow = this.controller.state;
    const inSanctuary = this.world.buildings.isPointInSanctuary(stNow.x, stNow.z, this.world.missions.purifiedSanctuaries);
    this.inventory.stepRegen(dt, inSanctuary, stNow.isSprinting);

    const pressedSlot = inp.hotbarSlotJustPressed;
    if (pressedSlot !== 0) {
      this.selectHotbarSlot(pressedSlot);
    }
    if (inp.buildPrevJustPressed || inp.buildNextJustPressed) {
      const idx = BLUEPRINT_ORDER.indexOf(this.activeBlueprint);
      const dir = inp.buildNextJustPressed ? 1 : -1;
      const next = BLUEPRINT_ORDER[(idx + dir + BLUEPRINT_ORDER.length) % BLUEPRINT_ORDER.length];
      this.selectBlueprint(next);
    }
    if (inp.healJustPressed) {
      this.useHealingTonic();
    }
    if (inp.restJustPressed) {
      this.triggerRestAtHearth();
    }
    if (this.activeSlot === 4 && inp.rotateBuildJustPressed) {
      this.rotateGhost();
    }

    // Dodge roll i-frames vs stationary smart floor sit (`C`) and seated stand-up handling
    const moveMag = Math.hypot(inp.moveX, inp.moveZ);
    let interactConsumed = false;
    let crouchConsumed = false;
    let attackConsumed = false;

    if (PERF_FLAGS.feat_anim_smart_sitting && this.sitState.phase !== 'none') {
      const curPhase = this.sitState.phase;
      if (curPhase === 'approach' || curPhase === 'align') {
        if (moveMag > 0.35 || inp.jumpJustPressed || inp.attackJustPressed || inp.interactJustPressed) {
          this.sitState.phase = 'none';
          this.sitState.seat = null;
          interactConsumed = inp.interactJustPressed;
          this.pushHudSnapshot();
        }
      } else if (curPhase === 'sitDown' || curPhase === 'sitIdle') {
        if (moveMag > 0.25 || inp.jumpJustPressed || inp.interactJustPressed || inp.crouchJustPressed) {
          this.sitState.phase = 'standUp';
          this.sitState.timer = 0;
          this.sitState.duration = this.sitState.seat ? 0.40 : 0.36;
          this.sitState.startX = stNow.x;
          this.sitState.startY = stNow.y;
          this.sitState.startZ = stNow.z;
          this.sitState.startYaw = stNow.yaw;
          interactConsumed = inp.interactJustPressed;
          crouchConsumed = inp.crouchJustPressed;
          attackConsumed = true;
          this.pushHudSnapshot();
        }
        // Keep clicks while seated free for camera orbit without breaking out of sit
        attackConsumed = true;
      } else if (curPhase === 'standUp') {
        interactConsumed = inp.interactJustPressed;
        crouchConsumed = inp.crouchJustPressed;
        attackConsumed = inp.attackJustPressed;
      }
    }

    if (
      PERF_FLAGS.feat_anim_smart_sitting &&
      this.sitState.phase === 'none' &&
      !crouchConsumed &&
      inp.crouchJustPressed &&
      stNow.grounded &&
      !stNow.isSwimming &&
      moveMag <= 0.15
    ) {
      crouchConsumed = true;
      this.pendingSwing = null;
      stNow.vx = 0;
      stNow.vz = 0;
      stNow.isCrouching = false;
      this.sitState = {
        phase: 'sitDown',
        seat: null,
        kind: 'ground',
        timer: 0,
        duration: 0.44,
        startX: stNow.x,
        startY: stNow.y,
        startZ: stNow.z,
        startYaw: stNow.yaw,
        seatTopY: stNow.y,
      };
      this.pushHudSnapshot();
    }

    let allowDodge = false;
    if (
      !crouchConsumed &&
      this.sitState.phase === 'none' &&
      inp.crouchJustPressed &&
      this.dodgeCooldown <= 0 &&
      stNow.grounded &&
      moveMag > 0.15
    ) {
      if (this.inventory.spendStamina(22)) {
        allowDodge = true;
        this.dodgeCooldown = 0.55;
        this.dodgeIframes = 0.42;
      }
    }

    // Build mode Ghost update
    this.world.buildings.updateGhostPreview(
      this.activeSlot === 4,
      this.activeBlueprint,
      this._heroPos,
      stNow.yaw,
      this.world.obstacles,
      this.world.obstacleGrid
    );

    // Primary swing / harvest / build action (Left-Click / F)
    if (!attackConsumed && this.sitState.phase === 'none' && inp.attackJustPressed && this.attackCooldown <= 0) {
      if (this.activeSlot === 4) {
        const res = this.world.buildings.placeActiveGhost(
          this.activeBlueprint,
          this.inventory,
          this.world.obstacles,
          this.world.obstacleGrid
        );
        if (res.ok) {
          this.world.hero.triggerAction('pickup', 0.35);
          this.sound.playBuildHammer();
        }
        this.callbacks.onToast(res.message);
        this.attackCooldown = 0.32;
        this.pushHudSnapshot();
      } else if (this.activeSlot === 3) {
        if (this.inventory.spendStamina(16)) {
          this.attackCooldown = 0.44;
          this.world.hero.triggerAction('cast', 0.42);
          this.sound.playBoltCast();
          const dmg = Math.round(24 * this.inventory.attackDamageMultiplier);
          this.world.monsters.fireHeroBolt(this._heroPos, stNow.yaw, dmg);
        } else {
          this.callbacks.onToast('Low Stamina for Spark Bolt!');
        }
      } else if (this.activeSlot === 2) {
        this.attackCooldown = 0.46;
        if (PERF_FLAGS.feat_anim_chopping_contact) {
          this.world.hero.triggerAction('slash', 0.46);
          this.sound.playScytheSwish();
          this.pendingSwing = { kind: 'slash', timer: 0.22, dayFloat };
        } else {
          this.world.hero.triggerAction('slash', 0.42);
          this.sound.playScytheSwish();
          const cut = this.world.harvesting.scytheGrass(stNow.x, stNow.z, stNow.yaw, dayFloat);
          const dmg = Math.round(20 * this.inventory.attackDamageMultiplier);
          const hits = this.world.monsters.handleHeroMeleeSwing(stNow.x, stNow.z, stNow.yaw, 3.0, dmg, true);
          if (hits > 0) this.sound.playAxeChop();
          else if (cut > 0) this.callbacks.onToast('Cut lush meadow grass into Thatch bundles!');
        }
      } else {
        this.attackCooldown = 0.56;
        if (PERF_FLAGS.feat_anim_chopping_contact) {
          const nearTr = this.world.findNearestShakeableTree(stNow.x, stNow.z);
          if (nearTr && Math.hypot(nearTr.x - stNow.x, nearTr.z - stNow.z) < nearTr.radius + 2.8) {
            stNow.yaw = Math.atan2(-(nearTr.x - stNow.x), -(nearTr.z - stNow.z));
          }
          this.world.hero.triggerAction('chop', 0.56);
          this.sound.playScytheSwish();
          this.pendingSwing = { kind: 'chop', timer: 0.34, dayFloat };
        } else {
          this.world.hero.triggerAction('chop', 0.42);
          const dmg = Math.round(32 * this.inventory.attackDamageMultiplier);
          const hitMobs = this.world.monsters.handleHeroMeleeSwing(stNow.x, stNow.z, stNow.yaw, 2.5, dmg, false);
          if (hitMobs > 0) {
            this.sound.playAxeChop();
          } else {
            const chopPower = this.inventory.chopBonus || this.inventory.bladeTier > 0 ? 1.5 : 1.0;
            const chopRes = this.world.harvesting.chopNearestTreeOrRock(
              stNow.x,
              stNow.z,
              stNow.yaw,
              chopPower,
              dayFloat,
              this.shared
            );
            if (chopRes.hit) {
              this.sound.playAxeChop();
              if (chopRes.felled) {
                this.world.syncObstacleRadiiForFelledTrees();
              }
              if (chopRes.label) {
                this.callbacks.onToast(chopRes.label);
              }
            } else {
              this.sound.playScytheSwish();
            }
          }
        }
      }
    }

    for (let i = 0; i < this.world.allTrees.length; i++) {
      if (this.world.allTrees[i].shakeCooldown > 0) {
        this.world.allTrees[i].shakeCooldown = Math.max(0, this.world.allTrees[i].shakeCooldown - dt);
      }
    }

    // Unified E Interact: Upgrade Building -> Monument Mission -> Chest/Smithy Station -> Smart Seat -> Tree Leaf Shake
    const nearestTree = this.world.findNearestShakeableTree(this._heroPos.x, this._heroPos.z);
    if (!interactConsumed && this.sitState.phase === 'none' && inp.interactJustPressed) {
      if (this.world.buildings.findNearestUpgradeable(this._heroPos.x, this._heroPos.z)) {
        const res = this.world.buildings.upgradeNearestPlot(this._heroPos.x, this._heroPos.z, this.inventory);
        if (res.ok) {
          this.world.hero.triggerAction('pickup', 0.38);
          this.sound.playBuildHammer();
        }
        this.callbacks.onToast(res.message);
        this.pushHudSnapshot();
      } else {
        const missRes = this.world.missions.interactWithMission(
          this._heroPos.x,
          this._heroPos.z,
          this.inventory,
          (mission) => {
            if (mission.waveSpecs) {
              this.world.monsters.spawnTrialWave(mission.id, mission.x, mission.z, mission.waveSpecs);
            }
          },
          () => this.world.landmarks.villageStructures.swapStructureKind('sunstone_temple', 'temple_s3')
        );
        if (missRes.handled) {
          this.world.hero.triggerAction('pickup', 0.35);
          if (missRes.completedMission) this.sound.playLandmarkChime();
          this.callbacks.onToast(missRes.message);
          this.pushHudSnapshot();
        } else {
          const stType = this.world.buildings.getNearestStation(this._heroPos.x, this._heroPos.z);
          const nearSeat = this.world.findNearestSmartSeat(this._heroPos.x, this._heroPos.z);
          if (stType === 'chest' || stType === 'smithy') {
            this.toggleInventoryModal(true);
          } else if (nearSeat && stNow.grounded && !stNow.isSwimming) {
            const dSeat = Math.hypot(nearSeat.x - stNow.x, nearSeat.z - stNow.z);
            this.pendingSwing = null;
            stNow.isCrouching = false;
            this.sitState = {
              phase: dSeat > 0.16 ? 'approach' : 'align',
              seat: nearSeat,
              kind: nearSeat.kind,
              timer: 0,
              duration: dSeat > 0.16 ? clamp(dSeat / 3.2, 0.22, 0.75) : 0.16,
              startX: stNow.x,
              startY: stNow.y,
              startZ: stNow.z,
              startYaw: stNow.yaw,
              seatTopY: nearSeat.seatHeightY,
            };
            this.pushHudSnapshot();
          } else if (nearestTree && nearestTree.shakeCooldown <= 0) {
            this.world.triggerTreeShake(this.shared, nearestTree);
            this.sound.playTreeShake();
            this.callbacks.onToast('Shook a shower of painted leaves!');
          }
        }
      }
    }

    const speed = Math.hypot(this._heroVel.x, this._heroVel.z);
    const bumpDist = nearestTree ? Math.hypot(nearestTree.x - this._heroPos.x, nearestTree.z - this._heroPos.z) : 99;
    const sprintBumped = nearestTree && !nearestTree.felled && speed > 5.8 && bumpDist < nearestTree.radius + 0.95 && nearestTree.shakeCooldown <= 0;
    if (sprintBumped && nearestTree) {
      this.world.triggerTreeShake(this.shared, nearestTree);
      this.sound.playTreeShake();
    }

    let jumpedThisFrame = false;
    let landedThisFrame = false;
    let sitHorizSpeed = -1;

    if (PERF_FLAGS.feat_anim_smart_sitting && this.sitState.phase !== 'none') {
      this.accumulator = 0;
      const ss = this.sitState;
      ss.timer += dt;
      const t = ss.duration > 0.001 ? clamp(ss.timer / ss.duration, 0, 1) : 1;
      const smooth = t * t * (3 - 2 * t);
      stNow.vx = 0;
      stNow.vy = 0;
      stNow.vz = 0;
      stNow.grounded = true;
      stNow.isSprinting = false;
      stNow.isGliding = false;
      stNow.isCrouching = false;

      const frontBias = (s: SmartSeatAnchor) => (s.kind === 'bench' || s.kind === 'log' ? 0.14 : s.kind === 'pier' ? 0.10 : 0.06);
      const seatTargetX = (s: SmartSeatAnchor) => s.x - Math.sin(s.facingYaw) * frontBias(s);
      const seatTargetZ = (s: SmartSeatAnchor) => s.z - Math.cos(s.facingYaw) * frontBias(s);

      if (ss.phase === 'approach' && ss.seat) {
        const tx = seatTargetX(ss.seat);
        const tz = seatTargetZ(ss.seat);
        const dx = tx - ss.startX;
        const dz = tz - ss.startZ;
        stNow.x = ss.startX + dx * smooth;
        stNow.z = ss.startZ + dz * smooth;
        stNow.y = ss.startY + (ss.seat.y - ss.startY) * smooth;
        const appYaw = Math.atan2(-dx, -dz);
        stNow.yaw = ss.startYaw + wrapAngle(appYaw - ss.startYaw) * Math.min(1, t * 2.2);
        sitHorizSpeed = Math.hypot(dx, dz) / Math.max(0.1, ss.duration);
        if (t >= 1) {
          ss.phase = 'align';
          ss.timer = 0;
          ss.duration = 0.16;
          ss.startYaw = stNow.yaw;
          sitHorizSpeed = 0.25;
        }
      } else if (ss.phase === 'align' && ss.seat) {
        stNow.x = seatTargetX(ss.seat);
        stNow.y = ss.seat.y;
        stNow.z = seatTargetZ(ss.seat);
        stNow.yaw = ss.startYaw + wrapAngle(ss.seat.facingYaw - ss.startYaw) * smooth;
        sitHorizSpeed = 0.24 * (1 - t);
        if (t >= 1) {
          ss.phase = 'sitDown';
          ss.timer = 0;
          ss.duration = 0.48;
          stNow.yaw = ss.seat.facingYaw;
          sitHorizSpeed = 0;
        }
      } else if (ss.phase === 'sitDown') {
        if (ss.seat) {
          stNow.x = seatTargetX(ss.seat);
          stNow.y = ss.seat.y;
          stNow.z = seatTargetZ(ss.seat);
          stNow.yaw = ss.seat.facingYaw;
        }
        sitHorizSpeed = 0;
        if (t >= 1) {
          ss.phase = 'sitIdle';
          ss.timer = 0;
          this.pushHudSnapshot();
        }
      } else if (ss.phase === 'sitIdle') {
        if (ss.seat) {
          stNow.x = seatTargetX(ss.seat);
          stNow.y = ss.seat.y;
          stNow.z = seatTargetZ(ss.seat);
          stNow.yaw = ss.seat.facingYaw;
        }
        sitHorizSpeed = 0;
      } else if (ss.phase === 'standUp') {
        if (ss.seat) {
          const fwdX = -Math.sin(ss.seat.facingYaw);
          const fwdZ = -Math.cos(ss.seat.facingYaw);
          const exitStep = ss.seat.kind === 'pier' ? -0.50 : ss.seat.kind === 'bench' || ss.seat.kind === 'log' ? 0.85 : 0.35;
          const endX = ss.seat.x + fwdX * exitStep;
          const endZ = ss.seat.z + fwdZ * exitStep;
          const endY = ss.seat.kind === 'pier' ? ss.seat.y : getWalkableHeight(endX, endZ);
          stNow.x = ss.startX + (endX - ss.startX) * smooth;
          stNow.z = ss.startZ + (endZ - ss.startZ) * smooth;
          stNow.y = ss.startY + (endY - ss.startY) * smooth;
        }
        sitHorizSpeed = 0;
        if (t >= 1) {
          ss.phase = 'none';
          ss.seat = null;
          this.pushHudSnapshot();
        }
      }
      this._heroPos.set(stNow.x, stNow.y, stNow.z);
      this._heroVel.set(0, 0, 0);
      this.world.physics.step(dt, stNow.x, stNow.y, stNow.z, 0, 0);
    } else {
      this.accumulator = Math.min(this.accumulator + dt, FIXED_DT * 4);
      let jumpEdge = inp.jumpJustPressed;
      let crouchEdge = allowDodge;

      while (this.accumulator >= FIXED_DT) {
        this.accumulator -= FIXED_DT;
        const st = this.controller.step(
          FIXED_DT,
          {
            moveX: inp.moveX,
            moveZ: inp.moveZ,
            cameraYaw: this.cameraRig.yaw,
            sprint: inp.sprint,
            jumpHeld: inp.jumpHeld,
            jumpJustPressed: jumpEdge,
            crouchHeld: inp.crouchHeld,
            crouchJustPressed: crouchEdge,
          },
          this.world.obstacles,
          undefined,
          undefined,
          this.world.obstacleGrid
        );
        jumpEdge = false;
        crouchEdge = false;

        if (st.justJumped) jumpedThisFrame = true;
        if (st.justLanded) landedThisFrame = true;

        this._heroPos.set(st.x, st.y, st.z);
        this._heroVel.set(st.vx, st.vy, st.vz);
        this.world.physics.step(FIXED_DT, st.x, st.y, st.z, st.vx, st.vz);
      }
    }

    const st = this.controller.state;
    const horizSpeed = sitHorizSpeed >= 0 ? sitHorizSpeed : Math.hypot(st.vx, st.vz);
    this._heroPos.set(st.x, st.y, st.z);
    this._heroVel.set(st.vx, st.vy, st.vz);
    document.body.dataset.heroX = st.x.toFixed(1);
    document.body.dataset.heroZ = st.z.toFixed(1);

    if (jumpedThisFrame) {
      this.sound.playJump(false);
      this.world.particles.spawnFootstepDust(st.x, st.y, st.z, 5);
    }
    if (st.isGliding && !this.wasGliding) {
      this.sound.playJump(true);
    }
    this.wasGliding = st.isGliding;

    if (landedThisFrame) {
      this.sound.playFootstep(st.surface, true);
      this.world.particles.spawnFootstepDust(st.x, st.y, st.z, 6);
    }

    this.cameraRig.updateGameplay(
      dt,
      this._heroPos,
      horizSpeed,
      st.isSprinting,
      st.isGliding,
      inp.lookDeltaX,
      inp.lookDeltaY,
      inp.zoomDelta,
      this.world.allTrees,
      this.world.treeGrid
    );

    const simRes = this.world.updateSimulation(this.scene, this.shared, this.wind, this.settings, {
      dt,
      simTime: this.simTime,
      dayFloat,
      timeOfDay: this.settings.timeOfDay,
      windStrength: this.settings.windStrength,
      autoDayCycle: this.settings.autoDayCycle,
      dayCycleRate: 0.072,
      leafPhysics: this.settings.leafPhysics,
      isPlaying: true,
      heroDodging: this.dodgeIframes > 0 || st.rollTimer > 0,
      cameraPos: this.cameraRig.camera.position,
      heroPos: this._heroPos,
      heroVel: this._heroVel,
      heroYaw: st.yaw,
      inUpdraft: st.inUpdraft,
      inventory: this.inventory,
      onHeroHit: (rawDmg) => {
        if (this.dodgeIframes > 0) return;
        if (this.sitState.phase !== 'none') {
          this.sitState.phase = 'none';
          this.sitState.seat = null;
        }
        const dmgRes = this.inventory.takeDamage(rawDmg);
        this.sound.playPlayerHurt();
        this.world.hero.triggerAction('hit', 0.34);
        this.world.hero.flashHurt();
        if (dmgRes.defeated) {
          this.handleHeroDefeat();
        } else {
          this.pushHudSnapshot();
        }
      },
      onCollectPickup: (kind, amount) => {
        if (kind === 'heart') {
          this.inventory.hp = Math.min(this.inventory.maxHp, this.inventory.hp + 25);
          this.sound.playOrbChime();
          this.callbacks.onToast('Collected Heart Essence (+25 HP)');
        } else {
          this.inventory.addResource(kind as ResourceKey, amount);
          this.sound.playOrbChime();
          this.world.hero.triggerAction('pickup', 0.3);
        }
        this.pushHudSnapshot();
      },
      onMissionCompleteToast: (msg) => {
        this.sound.playLandmarkChime();
        this.callbacks.onToast(msg);
        this.pushHudSnapshot();
      },
      onMonsterAttackSound: (ranged) => {
        if (ranged) this.sound.playBoltCast();
        else this.sound.playAxeChop();
      },
      heroAnim: {
        speed: horizSpeed,
        vy: st.vy,
        grounded: st.grounded,
        isSprinting: st.isSprinting,
        isGliding: st.isGliding,
        isCrouching: st.isCrouching,
        isSwimming: st.isSwimming,
        hitStop: this.hitStopTimer > 0,
        sitPhase: this.sitState.phase,
        sitKind: this.sitState.kind,
        seatTopY: this.sitState.seatTopY,
        rollTimer: st.rollTimer,
        slopePitch: st.slopePitch,
        slopeRoll: st.slopeRoll,
        landSquash: st.landSquash,
        justJumped: jumpedThisFrame,
      },
    });

    if (simRes.timeOfDayDelta > 0) {
      const prev = this.settings.timeOfDay;
      const next = (prev + simRes.timeOfDayDelta) % 24;
      if (next < prev) this.dayCount += 1;
      this.settings.timeOfDay = next;
    }
    this.world.syncSkyAndHero(this.settings.timeOfDay, this.scene, this.shared, this.cameraRig.camera.position, this._heroPos);

    if (st.isSwimming) {
      this.swimRippleTimer += dt;
      const interval = horizSpeed > 0.8 ? 0.34 : 0.72;
      if (this.swimRippleTimer >= interval) {
        this.swimRippleTimer = 0;
        this.world.vfx.spawnWaterRipple(st.x, st.z);
        if (horizSpeed > 1.2) {
          this.sound.playFootstep('water', st.isSprinting);
        }
      }
    } else if (simRes.footstepHit && st.grounded) {
      this.sound.playFootstep(st.surface, st.isSprinting);
      this.world.particles.spawnFootstepDust(st.x, st.y, st.z, st.isSprinting ? 3 : 2);
      if (st.surface === 'water') {
        this.world.vfx.spawnWaterRipple(st.x, st.z);
      }
    }

    this.orbsCollected = simRes.orbsCollected;
    if (simRes.newlyDiscoveredLandmarkName) {
      this.sound.playLandmarkChime();
      this.callbacks.onToast(`Discovered: ${simRes.newlyDiscoveredLandmarkName}`);
      this.pushHudSnapshot();
    }
    if (simRes.newlyCollectedOrb) {
      this.inventory.awardSunDewOrb();
      this.sound.playOrbChime();
      this.world.vfx.spawnMagicBurst(
        simRes.newlyCollectedOrb.position.x,
        simRes.newlyCollectedOrb.position.y,
        simRes.newlyCollectedOrb.position.z,
        0xffe478,
        22,
        4.8
      );
      const total = this.world.landmarks.orbs.length;
      this.callbacks.onToast(`Sun-Dew Orb (${this.orbsCollected}/${total}): +1 Sun-Crystal, +5 Max HP/Stam`);
      this.pushHudSnapshot();
    }

    if (PERF_FLAGS.feat_water_positional_audio) {
      this.cameraRig.camera.getWorldDirection(this._camDir);
      const camPos = this.cameraRig.camera.position;
      const isSub =
        camPos.y < WATER_LEVEL - 0.015 &&
        ((Math.abs(camPos.x - getStreamCenterX(camPos.z)) < 26 && camPos.z > -36 && camPos.z < 320) ||
          Math.hypot(camPos.x - LAKE_CENTER_X, camPos.z - LAKE_CENTER_Z) < 67);
      const inWater = st.isSwimming || st.surface === 'water';
      this.sound.update(dt, this.wind.currentStrength, this.shared.uNightFactor.value, st.x, st.z, {
        camPos,
        camForward: this._camDir,
        camUp: this.cameraRig.camera.up,
        isSubmerged: isSub,
        inWater,
        heroSpeed: horizSpeed,
        quality: this.settings.quality,
      });
    } else {
      this.sound.update(dt, this.wind.currentStrength, this.shared.uNightFactor.value, st.x, st.z);
    }

    this.hudThrottleTimer += dt;
    if (this.hudThrottleTimer >= 0.1) {
      this.hudThrottleTimer = 0;
      this.pushHudSnapshot();
    }
  }

  private pushHudSnapshot(): void {
    if (!this.worldReady) return;
    const st = this.controller.state;
    const sample = sampleTerrain(st.x, st.z);
    const biome = sample.biome.dominant;

    this.cameraRig.camera.getWorldDirection(this._camDir);
    const rad = Math.atan2(this._camDir.x, -this._camDir.z);
    const headingDeg = ((rad * 180) / Math.PI + 360) % 360;

    document.body.dataset.heroX = st.x.toFixed(1);
    document.body.dataset.heroZ = st.z.toFixed(1);
    document.body.dataset.orbs = `${this.orbsCollected}/${this.world.landmarks.orbs.length}`;

    const inSanctuary = this.world.buildings.isPointInSanctuary(st.x, st.z, this.world.missions.purifiedSanctuaries);
    const nearStation = this.world.buildings.getNearestStation(st.x, st.z);

    this.callbacks.onHudUpdate({
      headingDeg,
      timeOfDay: this.settings.timeOfDay,
      timeLabel: SkyAndLighting.formatTimeLabel(this.settings.timeOfDay),
      dayCount: this.dayCount,
      isNight: isNightSpawnWindow(this.settings.timeOfDay),
      biome,
      biomeLabel: BIOME_LABELS[biome],
      orbsCollected: this.orbsCollected,
      orbsTotal: this.world.landmarks.orbs.length,
      discoveredLandmarks: [...this.world.discoveredLandmarks],
      totalLandmarks: WORLD_LANDMARKS.length,
      isGliding: st.isGliding,
      isCrouching: st.isCrouching,
      inUpdraft: st.inUpdraft,
      nearbyPrompt:
        this.sitState.phase === 'sitIdle'
          ? 'Move / Space / E to Stand Up'
          : this.sitState.phase !== 'none'
            ? null
            : this.world.getNearbyPrompt(st.x, st.z),
      pointerLocked: this.input.pointerLocked,
      heroX: st.x,
      heroZ: st.z,
      heroSpeed: Math.hypot(st.vx, st.vz),
      hp: Math.round(this.inventory.hp),
      maxHp: this.inventory.maxHp,
      stamina: Math.round(this.inventory.stamina),
      maxStamina: this.inventory.maxStamina,
      inSanctuary,
      activeSlot: this.activeSlot,
      activeBlueprint: this.activeBlueprint,
      materials: { ...this.inventory.materials },
      stash: { ...this.inventory.stash },
      tonics: this.inventory.tonics,
      bladeTier: this.inventory.bladeTier,
      armorTier: this.inventory.armorTier,
      hasCharm: this.inventory.hasCharm,
      missions: this.world.missions.getHudMissions(),
      activeMissionText: this.world.missions.getPromptForHero(st.x, st.z),
      activeWaveText: this.world.missions.getActiveWaveText(),
      nearbyMonsters: this.world.monsters.active.filter((m) => !m.isDying).length,
      playerStructures: this.world.buildings.getHudSummaries(),
      nearStation,
      inventoryOpen: this.inventoryOpen,
    });
  }

  private handleCanvasClick = (): void => {
    if (this.mode === 'playing' && !this.inventoryOpen && !this.mapOpen) {
      this.sound.unlock();
      if (!this.input.pointerLocked) {
        this.input.requestPointerLock();
      }
    }
  };

  private handleResize = (): void => {
    const width = Math.max(1, this.mountEl.clientWidth || window.innerWidth);
    const height = Math.max(1, this.mountEl.clientHeight || window.innerHeight);
    const pr = this.computePixelRatio();
    this.cameraRig.setAspect(width / height);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.post?.setSize(width, height, pr);
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private handleContextRestored = (): void => {
    this.contextLost = false;
    if (PERF_FLAGS.opt_governor_ui_audio) {
      this.handleResize();
      if (this.worldReady) {
        this.world.sky.invalidateShadows();
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
  };

  private resolveSwingImpact(kind: 'chop' | 'slash', dayFloat: number): void {
    const stNow = this.controller.state;
    if (kind === 'slash') {
      const cut = this.world.harvesting.scytheGrass(stNow.x, stNow.z, stNow.yaw, dayFloat);
      const dmg = Math.round(20 * this.inventory.attackDamageMultiplier);
      const hits = this.world.monsters.handleHeroMeleeSwing(stNow.x, stNow.z, stNow.yaw, 3.0, dmg, true);
      if (hits > 0) {
        this.sound.playAxeChop(false);
        this.hitStopTimer = 0.032;
        this.cameraRig.addImpulse(0.09);
      } else if (cut > 0) {
        this.callbacks.onToast('Cut lush meadow grass into Thatch bundles!');
      }
      return;
    }

    const dmg = Math.round(32 * this.inventory.attackDamageMultiplier);
    const hitMobs = this.world.monsters.handleHeroMeleeSwing(stNow.x, stNow.z, stNow.yaw, 2.5, dmg, false);
    if (hitMobs > 0) {
      this.sound.playAxeChop(false);
      this.hitStopTimer = 0.038;
      this.cameraRig.addImpulse(0.12);
      return;
    }

    const chopPower = this.inventory.chopBonus || this.inventory.bladeTier > 0 ? 1.5 : 1.0;
    const chopRes = this.world.harvesting.chopNearestTreeOrRock(
      stNow.x,
      stNow.z,
      stNow.yaw,
      chopPower,
      dayFloat,
      this.shared
    );
    if (chopRes.hit) {
      this.sound.playAxeChop(chopRes.felled);
      this.hitStopTimer = chopRes.felled ? 0.048 : 0.038;
      this.cameraRig.addImpulse(chopRes.felled ? 0.20 : 0.12);
      if (chopRes.felled) {
        this.world.syncObstacleRadiiForFelledTrees();
      }
      if (chopRes.label) {
        this.callbacks.onToast(chopRes.label);
      }
    }
  }

  private syncWaterGraphics(): void {
    if (!this.world || !PERF_FLAGS.feat_water_reflections_foam_wakes) return;
    const cube = this.world.sky.updateEnvCubemap(this.renderer, this.settings.timeOfDay);
    this.world.water.setSkyCubemap(cube);
    const st = this.controller?.state;
    const heroSpeed = st && this.mode === 'playing' ? Math.hypot(st.vx, st.vz) : 0;
    this.world.water.stepWakeSimulation(
      this.renderer,
      this.simTime,
      this._heroPos,
      heroSpeed,
      this.settings.quality
    );
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer.domElement.removeEventListener('click', this.handleCanvasClick);

    this.input.detach();
    this.sound.dispose();
    this.gui?.destroy();
    this.post?.dispose();
    this.world.dispose();
    this.brushes?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.mountEl) {
      this.mountEl.removeChild(this.renderer.domElement);
    }
  }
}
