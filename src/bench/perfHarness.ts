import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { CameraRig } from '../core/camera';
import { InputFrame, InputManager } from '../core/input';
import { SurvivalInventory } from '../core/inventory';
import { PainterlyPostPipeline } from '../core/postprocess';
import { GameSettings, QualityPreset } from '../core/types';
import { ForestSoundscape } from '../audio/soundscape';
import { HeroController } from '../physics/controller';
import { WorldScene } from '../engine/worldScene';
import { PLAYABLE_RADIUS, WATER_LEVEL, getTerrainHeight, getWalkableHeight } from '../utils/noise';
import { MonsterSpecies } from '../world/missions';

export type BenchRouteId =
  | 'spawn'
  | 'densest_area'
  | 'longest_vista'
  | 'biggest_fight_lights'
  | 'max_speed_streaming';

export interface BenchRunOptions {
  route: BenchRouteId;
  frames?: number;
  warmups?: number;
  seed?: number;
  runIndex?: number;
}

export interface PercentileStats {
  count: number;
  mean: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  stdev: number;
}

export interface BenchRouteResult {
  route: BenchRouteId;
  runIndex: number;
  seed: number;
  frames: number;
  warmups: number;
  frameMs: PercentileStats;
  cpuTotalMs: PercentileStats;
  cpuBySystemMs: Record<string, PercentileStats>;
  gpuTimingSupported: boolean;
  gpuTotalMs: PercentileStats | null;
  gpuByPassMs: Record<string, PercentileStats>;
  renderStats: {
    drawCalls: number;
    triangles: number;
    programs: number;
    geometries: number;
    textures: number;
  };
  memory: {
    supported: boolean;
    startJSHeapMB: number;
    endJSHeapMB: number;
    peakJSHeapMB: number;
    heapGrowthMB: number;
    totalJSHeapMB: number;
    gcPauseDrops: number;
    maxHeapDropMB: number;
  };
  longTasks: {
    supported: boolean;
    count: number;
    maxMs: number;
    totalMs: number;
  };
}

export interface BenchHost {
  isSoftwareGl: boolean;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  world: WorldScene;
  cameraRig: CameraRig;
  controller: HeroController;
  input: InputManager;
  sound: ForestSoundscape;
  post: PainterlyPostPipeline;
  inventory: SurvivalInventory;
  settings: GameSettings;
  engineLoadMs: number;
  updateSettings: (partial: Partial<GameSettings>) => void;
  setPausedForBench: (paused: boolean) => void;
  stepBenchFrame: (syntheticInput: InputFrame) => void;
  scheduleNextBenchFrame: (cb: () => void) => void;
  setHeroPositionDirect: (x: number, y: number, z: number, yaw: number) => void;
}

interface ExtDisjointTimerQueryWebGL2 {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

interface PendingGpuQuery {
  passName: string;
  query: WebGLQuery;
}

interface ChromeMemoryInfo {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
}

export function isBenchRequested(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).has('bench');
}

export function getBenchQueryConfig(): { seed: number; quality?: QualityPreset; timeOfDay?: number } {
  if (typeof window === 'undefined') return { seed: 1337 };
  const p = new URLSearchParams(window.location.search);
  const seedRaw = Number(p.get('seed') ?? '1337');
  const q = p.get('quality') as QualityPreset | null;
  const todRaw = p.get('timeOfDay');
  return {
    seed: Number.isFinite(seedRaw) ? Math.floor(seedRaw) : 1337,
    quality: q === 'low' || q === 'medium' || q === 'high' || q === 'ultra' ? q : undefined,
    timeOfDay: todRaw !== null && Number.isFinite(Number(todRaw)) ? Number(todRaw) : undefined,
  };
}

/**
 * Installs a deterministic Mulberry32 PRNG over `Math.random` strictly for `?bench=1`.
 * Returns a reset function so repeated runs use identical pseudo-random sequences.
 */
export function installBenchRandomSeed(initialSeed: number): (newSeed?: number) => void {
  let state = initialSeed >>> 0 || 1;
  Math.random = () => {
    let t = (state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (newSeed?: number) => {
    state = (newSeed ?? initialSeed) >>> 0 || 1;
  };
}

function createEmptyInputFrame(): InputFrame {
  return {
    moveX: 0,
    moveZ: 0,
    lookDeltaX: 0,
    lookDeltaY: 0,
    zoomDelta: 0,
    sprint: false,
    jumpHeld: false,
    jumpJustPressed: false,
    crouchHeld: false,
    crouchJustPressed: false,
    interactJustPressed: false,
    attackJustPressed: false,
    secondaryJustPressed: false,
    restJustPressed: false,
    inventoryJustPressed: false,
    healJustPressed: false,
    rotateBuildJustPressed: false,
    buildPrevJustPressed: false,
    buildNextJustPressed: false,
    hotbarSlotJustPressed: 0,
    photoJustPressed: false,
    pauseJustPressed: false,
    muteJustPressed: false,
    mapJustPressed: false,
    cycleHeroJustPressed: false,
    debugJustPressed: false,
    startJustPressed: false,
    photoUp: 0,
  };
}

function summarizeSeries(samples: number[]): PercentileStats {
  if (samples.length === 0) {
    return { count: 0, mean: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, stdev: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  const mean = sum / n;
  let sqDiff = 0;
  for (let i = 0; i < n; i++) {
    const d = sorted[i] - mean;
    sqDiff += d * d;
  }
  const stdev = n > 1 ? Math.sqrt(sqDiff / (n - 1)) : 0;
  const pct = (q: number) => sorted[Math.min(n - 1, Math.floor((n - 1) * q))];
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return {
    count: n,
    mean: r(mean),
    min: r(sorted[0]),
    p50: r(pct(0.5)),
    p95: r(pct(0.95)),
    p99: r(pct(0.99)),
    max: r(sorted[n - 1]),
    stdev: r(stdev),
  };
}

export function attachPerfHarness(host: BenchHost, resetRandomSeed: (s?: number) => void): void {
  const gl = host.renderer.getContext() as WebGL2RenderingContext;
  const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
  const webglVendor = dbgExt ? String(gl.getParameter(dbgExt.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR));
  const webglRenderer = dbgExt ? String(gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  const timerExt = (gl.getExtension('EXT_disjoint_timer_query_webgl2') as ExtDisjointTimerQueryWebGL2 | null) ?? null;

  // Ensure EffectComposer accumulates all pass draw calls & triangles accurately
  host.renderer.info.autoReset = false;

  // Active CPU system accumulator (cleared per frame during active route measurement)
  let collectingActive = false;
  const currentFrameCpu: Record<string, number> = {};
  const currentFrameGpuSamples = new Map<string, number[]>();
  let pendingQueries: PendingGpuQuery[] = [];
  let frameGpuSumActive = false;
  let gpuSamplesCompleted = 0;
  let gpuDisjointSeen = false;

  const wrapTiming = <T extends object, K extends keyof T>(obj: T, method: K, bucket: string) => {
    const orig = obj[method];
    if (typeof orig !== 'function') return;
    const fn = orig as (...args: unknown[]) => unknown;
    (obj as Record<string, unknown>)[method as string] = (...args: unknown[]) => {
      if (!collectingActive) return fn.apply(obj, args);
      const t0 = performance.now();
      const out = fn.apply(obj, args);
      currentFrameCpu[bucket] = (currentFrameCpu[bucket] ?? 0) + (performance.now() - t0);
      return out;
    };
  };

  wrapTiming(host.input, 'poll', 'input');
  wrapTiming(host.world.buildings, 'updateGhostPreview', 'ghost');
  wrapTiming(host.controller, 'step', 'controller');
  wrapTiming(host.world.physics, 'step', 'cannon');
  wrapTiming(host.cameraRig, 'updateGameplay', 'camera');
  wrapTiming(host.world.water, 'update', 'water');
  wrapTiming(host.world.landmarks, 'update', 'landmarks');
  wrapTiming(host.world.undergrowth, 'update', 'undergrowth');
  wrapTiming(host.world.harvesting, 'update', 'harvesting');
  wrapTiming(host.world.monsters, 'update', 'monsters');
  wrapTiming(host.world.animals, 'update', 'animals');
  wrapTiming(host.world.particles, 'update', 'particles');
  wrapTiming(host.world.vfx, 'update', 'vfx');
  wrapTiming(host.world.sky, 'update', 'sky');
  wrapTiming(host.sound, 'update', 'sound');
  wrapTiming(host.post, 'render', 'renderSubmit');

  // Wrap EffectComposer passes sequentially for non-overlapping EXT_disjoint_timer_query_webgl2 pass timing
  const composer: EffectComposer = host.post.getComposer();
  const passNames = host.post.getPassNames();
  composer.passes.forEach((pass, idx) => {
    const passName = passNames[idx] ?? `Pass_${idx}`;
    const origRender = pass.render.bind(pass);
    pass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
      if (!frameGpuSumActive || !timerExt) {
        origRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
        return;
      }
      const query = gl.createQuery();
      if (!query) {
        origRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
        return;
      }
      gl.beginQuery(timerExt.TIME_ELAPSED_EXT, query);
      origRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      pendingQueries.push({ passName, query });
    };
  });

  const pollGpuQueries = () => {
    if (!timerExt || pendingQueries.length === 0) return;
    const disjoint = Boolean(gl.getParameter(timerExt.GPU_DISJOINT_EXT));
    if (disjoint) gpuDisjointSeen = true;
    while (pendingQueries.length > 0) {
      const head = pendingQueries[0];
      const available = gl.getQueryParameter(head.query, gl.QUERY_RESULT_AVAILABLE);
      if (!available) break;
      const ns = Number(gl.getQueryParameter(head.query, gl.QUERY_RESULT));
      gl.deleteQuery(head.query);
      pendingQueries.shift();
      if (!disjoint && ns >= 0) {
        const ms = ns / 1e6;
        let arr = currentFrameGpuSamples.get(head.passName);
        if (!arr) {
          arr = [];
          currentFrameGpuSamples.set(head.passName, arr);
        }
        arr.push(ms);
        gpuSamplesCompleted++;
      }
    }
  };

  const cleanupTemporaryBenchEntities = (initialObstacleCount: number, initialPlacedCount: number) => {
    host.world.monsters.clearAllOnRespawn();
    while (host.world.buildings.placed.length > initialPlacedCount) {
      const removed = host.world.buildings.placed.pop()!;
      host.world.buildings.group.remove(removed.mount);
      if (removed.light) removed.light.dispose();
    }
    while (host.world.obstacles.length > initialObstacleCount) {
      host.world.obstacles.pop();
    }
    host.world.buildings.campfirePositions.length = Math.min(
      host.world.buildings.campfirePositions.length,
      initialPlacedCount
    );
  };

  const setupRoute = (route: BenchRouteId, baseSeed: number) => {
    resetRandomSeed(baseSeed);
    host.world.monsters.clearAllOnRespawn();

    if (route === 'spawn') {
      host.settings.autoDayCycle = false;
      host.updateSettings({ timeOfDay: 11.0, autoDayCycle: false });
      host.setHeroPositionDirect(0, getWalkableHeight(0, 26), 26, 0);
      host.cameraRig.yaw = 0;
      host.cameraRig.pitch = 0.24;
      host.cameraRig.snapToHero(new THREE.Vector3(0, getWalkableHeight(0, 26), 26), 0);
    } else if (route === 'densest_area') {
      host.updateSettings({ timeOfDay: 13.5, autoDayCycle: false });
      const sx = -16;
      const sz = 14;
      const sy = getWalkableHeight(sx, sz);
      host.setHeroPositionDirect(sx, sy, sz, -0.35);
      host.cameraRig.yaw = -0.35;
      host.cameraRig.pitch = 0.20;
      host.cameraRig.snapToHero(new THREE.Vector3(sx, sy, sz), -0.35);
    } else if (route === 'longest_vista') {
      host.updateSettings({ timeOfDay: 16.5, autoDayCycle: false });
      const sx = 6;
      const sz = -242;
      const sy = getWalkableHeight(sx, sz);
      host.setHeroPositionDirect(sx, sy, sz, Math.PI);
      host.cameraRig.yaw = Math.PI;
      host.cameraRig.pitch = 0.14;
      host.cameraRig.snapToHero(new THREE.Vector3(sx, sy, sz), Math.PI);
    } else if (route === 'biggest_fight_lights') {
      host.updateSettings({ timeOfDay: 22.5, autoDayCycle: false });
      host.inventory.addResource('wood', 40);
      host.inventory.addResource('thatch', 40);
      host.inventory.addResource('stone', 40);
      host.inventory.addResource('ore', 20);
      const sx = 4;
      const sz = 40;
      const sy = getWalkableHeight(sx, sz);
      host.setHeroPositionDirect(sx, sy, sz, 0);
      host.cameraRig.yaw = 0;
      host.cameraRig.pitch = 0.28;
      host.cameraRig.snapToHero(new THREE.Vector3(sx, sy, sz), 0);

      // Place 4 Sanctuary PointLights around combat clearing
      const placements: Array<{ kind: 'campfire' | 'lantern' | 'cottage'; x: number; z: number }> = [
        { kind: 'campfire', x: -2, z: 36 },
        { kind: 'lantern', x: 10, z: 36 },
        { kind: 'lantern', x: -2, z: 46 },
        { kind: 'cottage', x: 12, z: 48 },
      ];
      for (const p of placements) {
        host.world.buildings.ghostLastValid = true;
        host.world.buildings.ghostLastX = p.x;
        host.world.buildings.ghostLastY = getTerrainHeight(p.x, p.z);
        host.world.buildings.ghostLastZ = p.z;
        host.world.buildings.ghostLastYaw = 0;
        host.world.buildings.placeActiveGhost(p.kind, host.inventory, host.world.obstacles);
      }

      // Spawn 8 active Night Monsters (skipped if outside sanctuary so put at r=16m)
      const species: MonsterSpecies[] = [
        'skeleton_warrior',
        'skeleton_mage',
        'skeleton_rogue',
        'skeleton_minion',
        'wolf',
        'spider',
        'skeleton_warrior',
        'wolf',
      ];
      for (let i = 0; i < species.length; i++) {
        const ang = (i / species.length) * Math.PI * 2;
        host.world.monsters.spawnMonster(species[i], sx + Math.cos(ang) * 14, sz + Math.sin(ang) * 14, null);
      }
    } else if (route === 'max_speed_streaming') {
      host.updateSettings({ timeOfDay: 12.0, autoDayCycle: false });
      const sx = -210;
      const sz = 175;
      const sy = getWalkableHeight(sx, sz);
      host.setHeroPositionDirect(sx, sy, sz, -Math.PI * 0.75);
      host.cameraRig.yaw = -Math.PI * 0.75;
      host.cameraRig.pitch = 0.26;
      host.cameraRig.snapToHero(new THREE.Vector3(sx, sy, sz), -Math.PI * 0.75);
    }
  };

  const getScriptedInput = (route: BenchRouteId, frameIndex: number): InputFrame => {
    const f = createEmptyInputFrame();
    if (route === 'spawn') {
      f.moveZ = -1;
      f.moveX = Math.sin(frameIndex * 0.04) * 0.35;
      f.lookDeltaX = Math.cos(frameIndex * 0.03) * 0.8;
    } else if (route === 'densest_area') {
      f.moveZ = -1;
      f.moveX = Math.sin(frameIndex * 0.05) * 0.25;
      f.sprint = true;
      f.lookDeltaX = Math.sin(frameIndex * 0.025) * 1.1;
    } else if (route === 'longest_vista') {
      f.lookDeltaX = Math.cos(frameIndex * 0.035) * 3.2;
    } else if (route === 'biggest_fight_lights') {
      f.moveX = Math.sin(frameIndex * 0.08);
      f.moveZ = Math.cos(frameIndex * 0.08) * 0.6;
      f.sprint = frameIndex % 30 < 15;
      if (frameIndex % 18 === 0) f.hotbarSlotJustPressed = 3;
      if (frameIndex % 22 === 6) f.attackJustPressed = true;
      if (frameIndex % 48 === 12) f.crouchJustPressed = true;
    } else if (route === 'max_speed_streaming') {
      // Advance hero continuously at 42 m/s (0.70 m per 1/60s tick) across tile/sector/chunk borders
      const waypoints: ReadonlyArray<[number, number]> = [
        [-210, 175],
        [-70, 55],
        [45, -18],
        [155, -72],
        [222, 138],
      ];
      const distStep = 0.7;
      const totalIdx = frameIndex * distStep;
      const legLen = 180;
      const seg = Math.min(waypoints.length - 2, Math.floor(totalIdx / legLen));
      const t = Math.min(1, (totalIdx - seg * legLen) / legLen);
      const ax = waypoints[seg][0];
      const az = waypoints[seg][1];
      const bx = waypoints[seg + 1][0];
      const bz = waypoints[seg + 1][1];
      const nx = Math.max(-PLAYABLE_RADIUS + 20, Math.min(PLAYABLE_RADIUS - 20, ax + (bx - ax) * t));
      const nz = Math.max(-PLAYABLE_RADIUS + 20, Math.min(PLAYABLE_RADIUS - 20, az + (bz - az) * t));
      const ny = Math.max(WATER_LEVEL + 0.5, getWalkableHeight(nx, nz));
      const yaw = Math.atan2(-(bx - ax), -(bz - az));
      host.setHeroPositionDirect(nx, ny, nz, yaw);
      host.cameraRig.yaw = yaw;
      f.sprint = true;
    }
    return f;
  };

  const runRoute = (opts: BenchRunOptions): Promise<BenchRouteResult> => {
    const route = opts.route;
    const frames = Math.max(1, opts.frames ?? 180);
    const warmups = Math.max(0, opts.warmups ?? 20);
    const seed = opts.seed ?? 1337;
    const runIndex = opts.runIndex ?? 0;

    const initObsLen = host.world.obstacles.length;
    const initPlacedLen = host.world.buildings.placed.length;

    host.setPausedForBench(true);
    setupRoute(route, seed);

    const memApi = (performance as unknown as { memory?: ChromeMemoryInfo }).memory;
    const heapSupported = Boolean(memApi && typeof memApi.usedJSHeapSize === 'number');
    const startHeapMB = heapSupported ? memApi!.usedJSHeapSize / (1024 * 1024) : 0;
    let peakHeapMB = startHeapMB;
    let prevHeapMB = startHeapMB;
    let gcPauseDrops = 0;
    let maxHeapDropMB = 0;

    let longTaskSupported = false;
    let longTaskCount = 0;
    let longTaskMaxMs = 0;
    let longTaskTotalMs = 0;
    let longTaskObs: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        longTaskSupported = PerformanceObserver.supportedEntryTypes?.includes('longtask') ?? false;
        if (longTaskSupported) {
          longTaskObs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longTaskCount++;
              if (entry.duration > longTaskMaxMs) longTaskMaxMs = entry.duration;
              longTaskTotalMs += entry.duration;
            }
          });
          longTaskObs.observe({ type: 'longtask', buffered: false });
        }
      } catch {
        longTaskSupported = false;
      }
    }

    const frameMsSamples: number[] = [];
    const cpuTotalSamples: number[] = [];
    const cpuBySystemSamples: Record<string, number[]> = {};
    let latestCalls = 0;
    let latestTris = 0;
    let latestPrograms = 0;
    let latestGeos = 0;
    let latestTexs = 0;

    currentFrameGpuSamples.clear();
    gpuSamplesCompleted = 0;
    gpuDisjointSeen = false;
    for (const pq of pendingQueries) gl.deleteQuery(pq.query);
    pendingQueries = [];

    return new Promise<BenchRouteResult>((resolve) => {
      let stepIdx = 0;
      const totalSteps = warmups + frames;
      let prevWall = 0;

      const finish = () => {
        if (longTaskObs) longTaskObs.disconnect();
        collectingActive = false;
        frameGpuSumActive = false;

        // Allow up to 6 brief yields for async GPU queries to finish reporting
        let drainAttempts = 0;
        const finishDrain = () => {
          pollGpuQueries();
          if (pendingQueries.length > 0 && drainAttempts < 6) {
            drainAttempts++;
            window.setTimeout(finishDrain, 16);
            return;
          }
          for (const pq of pendingQueries) gl.deleteQuery(pq.query);
          pendingQueries = [];

          const endHeapMB = heapSupported ? memApi!.usedJSHeapSize / (1024 * 1024) : 0;
          const totalHeapMB = heapSupported ? memApi!.totalJSHeapSize / (1024 * 1024) : 0;
          const gpuSupported = Boolean(timerExt && !gpuDisjointSeen && gpuSamplesCompleted > 0);
          const gpuByPassStats: Record<string, PercentileStats> = {};
          const gpuPerFrameTotals: number[] = [];
          if (gpuSupported) {
            let minFrames = Infinity;
            for (const [k, vals] of currentFrameGpuSamples.entries()) {
              gpuByPassStats[k] = summarizeSeries(vals);
              if (vals.length < minFrames) minFrames = vals.length;
            }
            if (Number.isFinite(minFrames) && minFrames > 0) {
              for (let i = 0; i < minFrames; i++) {
                let sum = 0;
                for (const vals of currentFrameGpuSamples.values()) sum += vals[i] ?? 0;
                gpuPerFrameTotals.push(sum);
              }
            }
          }

          const cpuBySystemStats: Record<string, PercentileStats> = {};
          for (const [k, vals] of Object.entries(cpuBySystemSamples)) {
            cpuBySystemStats[k] = summarizeSeries(vals);
          }

          cleanupTemporaryBenchEntities(initObsLen, initPlacedLen);
          host.setPausedForBench(false);

          resolve({
            route,
            runIndex,
            seed,
            frames,
            warmups,
            frameMs: summarizeSeries(frameMsSamples),
            cpuTotalMs: summarizeSeries(cpuTotalSamples),
            cpuBySystemMs: cpuBySystemStats,
            gpuTimingSupported: gpuSupported,
            gpuTotalMs: gpuSupported ? summarizeSeries(gpuPerFrameTotals) : null,
            gpuByPassMs: gpuByPassStats,
            renderStats: {
              drawCalls: latestCalls,
              triangles: latestTris,
              programs: latestPrograms,
              geometries: latestGeos,
              textures: latestTexs,
            },
            memory: {
              supported: heapSupported,
              startJSHeapMB: Math.round(startHeapMB * 100) / 100,
              endJSHeapMB: Math.round(endHeapMB * 100) / 100,
              peakJSHeapMB: Math.round(peakHeapMB * 100) / 100,
              heapGrowthMB: Math.round((endHeapMB - startHeapMB) * 100) / 100,
              totalJSHeapMB: Math.round(totalHeapMB * 100) / 100,
              gcPauseDrops,
              maxHeapDropMB: Math.round(maxHeapDropMB * 100) / 100,
            },
            longTasks: {
              supported: longTaskSupported,
              count: longTaskCount,
              maxMs: Math.round(longTaskMaxMs * 100) / 100,
              totalMs: Math.round(longTaskTotalMs * 100) / 100,
            },
          });
        };
        finishDrain();
      };

      const stepLoop = () => {
        const now = performance.now();
        const isActive = stepIdx >= warmups;
        if (isActive && prevWall > 0) {
          frameMsSamples.push(now - prevWall);
        }
        prevWall = now;

        pollGpuQueries();
        for (const k of Object.keys(currentFrameCpu)) currentFrameCpu[k] = 0;

        collectingActive = isActive;
        frameGpuSumActive = isActive && Boolean(timerExt);

        const synInput = getScriptedInput(route, stepIdx);
        host.renderer.info.reset();
        const tCpu0 = performance.now();
        host.stepBenchFrame(synInput);
        const cpuMs = performance.now() - tCpu0;

        if (isActive) {
          cpuTotalSamples.push(cpuMs);
          for (const [k, v] of Object.entries(currentFrameCpu)) {
            if (!cpuBySystemSamples[k]) cpuBySystemSamples[k] = [];
            cpuBySystemSamples[k].push(v);
          }
          latestCalls = host.renderer.info.render.calls;
          latestTris = host.renderer.info.render.triangles;
          latestPrograms = host.renderer.info.programs?.length ?? 0;
          latestGeos = host.renderer.info.memory.geometries;
          latestTexs = host.renderer.info.memory.textures;

          if (heapSupported) {
            const curMB = memApi!.usedJSHeapSize / (1024 * 1024);
            if (curMB > peakHeapMB) peakHeapMB = curMB;
            if (prevHeapMB - curMB > 0.75) {
              gcPauseDrops++;
              if (prevHeapMB - curMB > maxHeapDropMB) maxHeapDropMB = prevHeapMB - curMB;
            }
            prevHeapMB = curMB;
          }
        }

        collectingActive = false;
        frameGpuSumActive = false;
        stepIdx++;
        if (stepIdx < totalSteps) {
          host.scheduleNextBenchFrame(stepLoop);
        } else {
          finish();
        }
      };

      host.scheduleNextBenchFrame(stepLoop);
    });
  };

  (window as unknown as Record<string, unknown>).__verdantiaBench = {
    ready: true,
    getEnvironment: () => ({
      userAgent: navigator.userAgent,
      isSoftwareGl: host.isSoftwareGl,
      webglVendor,
      webglRenderer,
      gpuTimerQuerySupported: Boolean(timerExt),
      devicePixelRatio: window.devicePixelRatio || 1,
      rendererPixelRatio: host.renderer.getPixelRatio(),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      quality: host.settings.quality,
      renderScale: host.settings.renderScale,
      shadows: host.settings.shadows,
      painterlyIntensity: host.settings.painterlyIntensity,
      engineLoadMs: Math.round(host.engineLoadMs * 100) / 100,
    }),
    runRoute,
  };
}
