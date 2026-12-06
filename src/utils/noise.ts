import { PERF_FLAGS } from '../core/perfFlags';
import { BiomeId, LandmarkInfo, SurfaceType, UpdraftZone } from '../core/types';
import { clamp, lerp, smoothstep } from './random';

/**
 * Fast, dependency-free 2D Simplex Noise implementation with deterministic seed.
 */
const F2 = 0.5 * (Math.sqrt(3.0) - 1.0);
const G2 = (3.0 - Math.sqrt(3.0)) / 6.0;

const GRAD3: ReadonlyArray<[number, number]> = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [1, 0], [-1, 0],
  [0, 1], [0, -1], [0, 1], [0, -1],
];

export class SimplexNoise2D {
  private perm: Uint8Array;
  private permMod12: Uint8Array;

  constructor(seed = 1337) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;

    let s = seed >>> 0;
    for (let i = 255; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }

    this.perm = new Uint8Array(512);
    this.permMod12 = new Uint8Array(512);
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.permMod12[i] = this.perm[i] % 12;
    }
  }

  noise2D(xin: number, yin: number): number {
    let n0 = 0;
    let n1 = 0;
    let n2 = 0;

    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const X0 = i - t;
    const Y0 = j - t;
    const x0 = xin - X0;
    const y0 = yin - Y0;

    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1.0 + 2.0 * G2;
    const y2 = y0 - 1.0 + 2.0 * G2;

    const ii = i & 255;
    const jj = j & 255;

    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      const gi0 = this.permMod12[ii + this.perm[jj]];
      t0 *= t0;
      n0 = t0 * t0 * (GRAD3[gi0][0] * x0 + GRAD3[gi0][1] * y0);
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      const gi1 = this.permMod12[ii + i1 + this.perm[jj + j1]];
      t1 *= t1;
      n1 = t1 * t1 * (GRAD3[gi1][0] * x1 + GRAD3[gi1][1] * y1);
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      const gi2 = this.permMod12[ii + 1 + this.perm[jj + 1]];
      t2 *= t2;
      n2 = t2 * t2 * (GRAD3[gi2][0] * x2 + GRAD3[gi2][1] * y2);
    }

    return 70.0 * (n0 + n1 + n2);
  }

  fbm(x: number, y: number, octaves = 4, lacunarity = 2.0, gain = 0.5): number {
    let value = 0;
    let amplitude = 1;
    let frequency = 1;
    let maxAmp = 0;
    for (let o = 0; o < octaves; o++) {
      value += this.noise2D(x * frequency, y * frequency) * amplitude;
      maxAmp += amplitude;
      frequency *= lacunarity;
      amplitude *= gain;
    }
    return value / maxAmp;
  }
}

export const WORLD_SIZE = 1200;
export const WORLD_HALF = WORLD_SIZE * 0.5;
export const PLAYABLE_RADIUS = 510;
export const WATER_LEVEL = -1.15;

// Canonical crossings & docks shared by water visuals and physics walkability
export const BRIDGE_Z = 2;
export const BRIDGE_SPAN = 12.8;
export const BRIDGE_HALF_WIDTH = 1.65;
export const BRIDGE_ARCH_HEIGHT = 1.45;
export const STEPPING_STONE_Z = 14;

export const LAKE_CENTER_X = 228;
export const LAKE_CENTER_Z = 145;
export const PIER_Z = 145;
export const PIER_X_START = 180;
export const PIER_X_END = 206;
export const PIER_HALF_WIDTH = 1.85;

export const SKY_BRIDGE_A: readonly [number, number] = [-188, -162];
export const SKY_BRIDGE_B: readonly [number, number] = [-214, -184];
export const SKY_BRIDGE_BASE_Y = 7.4;

/**
 * Twelve signature landmarks & ancient monuments spanning the 1.2 km Valley of Verdantia.
 */
export const WORLD_LANDMARKS: readonly LandmarkInfo[] = [
  { id: 'elder_tree', name: 'The Great Elder Tree', x: 0, z: -26, radius: 13, biome: 'emerald' },
  { id: 'stone_arch', name: 'Sunken Stone Archway', x: -42, z: -12, radius: 10, biome: 'meadow' },
  { id: 'waterfall_pond', name: 'Whispering Falls & Pond', x: 40, z: -18, radius: 16, biome: 'meadow' },
  { id: 'mushroom_grove', name: 'Luminous Mushroom Grove', x: -46, z: -64, radius: 14, biome: 'mystical' },
  { id: 'hollow_log', name: 'Cozy Hollow Log Clearing', x: 34, z: 24, radius: 10, biome: 'autumn' },
  { id: 'lavender_cottage', name: "Painter's Lavender Cottage", x: -210, z: 175, radius: 18, biome: 'lavender' },
  { id: 'windmill_ridge', name: 'Skyward Windmill & Observatory', x: 20, z: -285, radius: 22, biome: 'highland' },
  { id: 'sakura_shrine', name: 'Starlight Sakura Pavilion', x: 256, z: 145, radius: 20, biome: 'sakura' },
  { id: 'megalith_ring', name: 'Sunken Megalith Circle', x: -245, z: -210, radius: 18, biome: 'highland' },
  { id: 'sunstone_temple', name: 'Sunstone Temple Ruin', x: 118, z: -68, radius: 14, biome: 'autumn' },
  { id: 'ironcrest_bastion', name: 'Ironcrest Castle Bastion', x: -128, z: -110, radius: 16, biome: 'highland' },
  { id: 'mossgate_crypt', name: 'Mossgate Crypt Shrine', x: 96, z: 158, radius: 13, biome: 'meadow' },
];

/**
 * Swirling thermal updraft zones that lift Lyra cleanly into soaring Cape Glides.
 */
export const WORLD_UPDRAFTS: readonly UpdraftZone[] = [
  { x: 43, z: -12, radius: 5.5, height: 22, liftAccel: 36 },
  { x: 18, z: -246, radius: 6.5, height: 28, liftAccel: 40 },
  { x: 46, z: -305, radius: 7.0, height: 30, liftAccel: 42 },
  { x: -199, z: -172, radius: 6.5, height: 26, liftAccel: 40 },
  { x: -168, z: 140, radius: 6.0, height: 24, liftAccel: 36 },
  { x: 215, z: 112, radius: 6.5, height: 26, liftAccel: 38 },
];

export interface BiomeWeights {
  meadow: number;
  emerald: number;
  autumn: number;
  mystical: number;
  lavender: number;
  highland: number;
  sakura: number;
  dominant: BiomeId;
}

export interface TerrainSample {
  height: number;
  biome: BiomeWeights;
  pathMask: number;
  streamMask: number;
  leafLitterMask: number;
  rockiness: number;
  surface: SurfaceType;
}

const heightNoise = new SimplexNoise2D(4219);
const detailNoise = new SimplexNoise2D(8871);
const biomeNoiseA = new SimplexNoise2D(2027);
const biomeNoiseB = new SimplexNoise2D(9913);

export function getMainPathX(z: number): number {
  return Math.sin(z * 0.032) * 11.0 + Math.cos(z * 0.015) * 4.5 - Math.sin(26 * 0.032) * 11.0 - Math.cos(26 * 0.015) * 4.5;
}

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 1e-6 ? clamp((wx * vx + wz * vz) / lenSq, 0, 1) : 0;
  const cx = ax + t * vx;
  const cz = az + t * vz;
  return Math.hypot(px - cx, pz - cz);
}

function distanceToPath(x: number, z: number): number {
  const mainX = getMainPathX(z);
  const dMain = Math.abs(x - mainX);

  const dRing = Math.abs(Math.hypot(x, z + 26) - 15.5);
  const dWestSpur = distToSegment(x, z, 2, 4, -42, -12);
  const dNorthWestSpur = distToSegment(x, z, -42, -12, -46, -64);
  const dEastSpur = distToSegment(x, z, 2, 16, 34, 24);
  const dPondSpur = distToSegment(x, z, 14, -20, 27, -18);

  const bridgeCx = getStreamCenterX(BRIDGE_Z);
  const dBridgeApproach = distToSegment(x, z, 4, 2, bridgeCx + 12, 2);

  // Outer highway spurs leading to all 4 new landmark regions
  const dLavenderSpur = Math.min(
    distToSegment(x, z, -10, 34, -108, 108),
    distToSegment(x, z, -108, 108, -210, 175)
  );
  const dHighlandSpur = Math.min(
    distToSegment(x, z, 0, -45, 14, -170),
    distToSegment(x, z, 14, -170, 20, -285)
  );
  const dSakuraSpur = Math.min(
    distToSegment(x, z, 34, 24, 118, 92),
    distToSegment(x, z, 118, 92, 180, 145)
  );
  const dMegalithSpur = Math.min(
    distToSegment(x, z, -46, -64, -145, -135),
    distToSegment(x, z, -145, -135, -188, -162),
    distToSegment(x, z, -214, -184, -245, -210)
  );
  const dTempleSpur = distToSegment(x, z, 34, 24, 118, -68);
  const dBastionSpur = distToSegment(x, z, -46, -64, -128, -110);
  const dCryptSpur = distToSegment(x, z, 20, 42, 96, 158);

  return Math.min(
    dMain,
    dRing,
    dWestSpur,
    dNorthWestSpur,
    dEastSpur,
    dPondSpur,
    dBridgeApproach,
    dLavenderSpur,
    dHighlandSpur,
    dSakuraSpur,
    dMegalithSpur,
    dTempleSpur,
    dBastionSpur,
    dCryptSpur
  );
}

/**
 * Inner creek center sits unchanged for z <= 36 (keeping Bridge, Stepping Stones, Pond, Falls exact),
 * then bends gracefully southeast past Mirror Lake (228, 145).
 */
export function getStreamCenterX(z: number): number {
  const baseCreek = 42 + Math.sin(z * 0.036 + 0.6) * 14.0 + Math.cos(z * 0.018) * 6.0;
  const southBend = smoothstep(38, 165, z) * 172;
  return baseCreek + southBend;
}

export function sampleBiomeWeights(x: number, z: number): BiomeWeights {
  return sampleBiomeWeightsInto(x, z, {
    meadow: 1,
    emerald: 0,
    autumn: 0,
    mystical: 0,
    lavender: 0,
    highland: 0,
    sakura: 0,
    dominant: 'meadow',
  });
}

export function sampleBiomeWeightsInto(x: number, z: number, out: BiomeWeights): BiomeWeights {
  const n1 = biomeNoiseA.fbm(x * 0.009, z * 0.009, 3);
  const n2 = biomeNoiseB.fbm(x * 0.009 + 19.3, z * 0.009 - 7.1, 3);

  const meadowRaw =
    0.58 +
    smoothstep(-10, 45, z) * 0.85 * (1 - smoothstep(75, 145, Math.hypot(x, z - 20))) -
    Math.abs(x) * 0.004 +
    n1 * 0.35;
  const emeraldRaw =
    0.45 + smoothstep(10, -45, z) * smoothstep(-195, -90, z) * 0.9 - Math.abs(x - 4) * 0.004 + n2 * 0.35;
  const autumnRaw =
    0.15 +
    smoothstep(8, 52, x) * smoothstep(185, 70, x) * 1.2 +
    smoothstep(-40, 35, z) * smoothstep(130, 50, z) * 0.4 +
    n1 * 0.35;
  const mysticalRaw =
    0.12 +
    smoothstep(-10, -52, x) * smoothstep(-175, -80, x) * 1.15 +
    smoothstep(-8, -58, z) * smoothstep(-165, -90, z) * 0.95 -
    n2 * 0.3;

  const dMush = Math.hypot(x - -46, z - -64);
  const mushBoost = (1 - smoothstep(12, 38, dMush)) * 1.8;

  const dLog = Math.hypot(x - 34, z - 24);
  const autumnBoost = (1 - smoothstep(12, 36, dLog)) * 1.3;

  const dLav = Math.hypot(x - -210, z - 175);
  const lavenderRaw =
    smoothstep(-65, -135, x) * smoothstep(55, 125, z) * 1.65 +
    (1 - smoothstep(35, 130, dLav)) * 2.2 +
    n1 * 0.3;

  const dSak = Math.hypot(x - 235, z - 145);
  const sakuraRaw =
    smoothstep(95, 165, x) * smoothstep(45, 110, z) * 1.7 +
    (1 - smoothstep(45, 135, dSak)) * 2.25 +
    n2 * 0.3;

  const dWind = Math.hypot(x - 20, z - -285);
  const dMeg = Math.hypot(x - -245, z - -210);
  const highlandRaw =
    smoothstep(-110, -195, z) * 1.75 +
    (1 - smoothstep(45, 135, dWind)) * 2.1 +
    (1 - smoothstep(40, 125, dMeg)) * 1.95 +
    n1 * 0.25;

  const wMeadow = Math.max(0.001, Math.pow(Math.max(0, meadowRaw), 2.2));
  const wEmerald = Math.max(0.001, Math.pow(Math.max(0, emeraldRaw), 2.2));
  const wAutumn = Math.max(0.001, Math.pow(Math.max(0, autumnRaw + autumnBoost), 2.2));
  const wMystical = Math.max(0.001, Math.pow(Math.max(0, mysticalRaw + mushBoost), 2.2));
  const wLavender = Math.max(0.0005, Math.pow(Math.max(0, lavenderRaw), 2.3));
  const wHighland = Math.max(0.0005, Math.pow(Math.max(0, highlandRaw), 2.3));
  const wSakura = Math.max(0.0005, Math.pow(Math.max(0, sakuraRaw), 2.3));

  const invSum = 1 / (wMeadow + wEmerald + wAutumn + wMystical + wLavender + wHighland + wSakura);
  const meadow = wMeadow * invSum;
  const emerald = wEmerald * invSum;
  const autumn = wAutumn * invSum;
  const mystical = wMystical * invSum;
  const lavender = wLavender * invSum;
  const highland = wHighland * invSum;
  const sakura = wSakura * invSum;

  let dominant: BiomeId = 'meadow';
  let best = meadow;
  if (emerald > best) { best = emerald; dominant = 'emerald'; }
  if (autumn > best) { best = autumn; dominant = 'autumn'; }
  if (mystical > best) { best = mystical; dominant = 'mystical'; }
  if (lavender > best) { best = lavender; dominant = 'lavender'; }
  if (highland > best) { best = highland; dominant = 'highland'; }
  if (sakura > best) { dominant = 'sakura'; }

  out.meadow = meadow;
  out.emerald = emerald;
  out.autumn = autumn;
  out.mystical = mystical;
  out.lavender = lavender;
  out.highland = highland;
  out.sakura = sakura;
  out.dominant = dominant;
  return out;
}

interface HeightCoreScratch {
  height: number;
  dCliff: number;
  rimT: number;
  waterCarve: number;
  pathMask: number;
}

const _heightCore: HeightCoreScratch = {
  height: 0,
  dCliff: 0,
  rimT: 0,
  waterCarve: 0,
  pathMask: 0,
};

function computeHeightCoreInto(x: number, z: number, out: HeightCoreScratch): void {
  const distFromOrigin = Math.hypot(x, z);

  const broadHills = heightNoise.fbm(x * 0.0075, z * 0.0075, 4, 2.05, 0.48) * 11.5;
  const medUndulation = detailNoise.fbm(x * 0.024, z * 0.024, 3, 2.1, 0.5) * 2.1;
  const microRipple = detailNoise.noise2D(x * 0.085, z * 0.085) * 0.22;

  let height = broadHills + medUndulation + microRipple + 2.2;

  const dSpawn = Math.hypot(x - 0, z - 26);
  height = lerp(height, 2.35, (1 - smoothstep(6, 28, dSpawn)) * 0.92);

  const dElder = Math.hypot(x - 0, z - -26);
  height += (1 - smoothstep(5, 22, dElder)) * 3.1;

  const dArch = Math.hypot(x - -42, z - -12);
  height = lerp(height, 3.0, (1 - smoothstep(5, 16, dArch)) * 0.75);

  const dLog = Math.hypot(x - 34, z - 24);
  height = lerp(height, 2.1, (1 - smoothstep(5, 14, dLog)) * 0.7);

  const dMush = Math.hypot(x - -46, z - -64);
  height = lerp(height, 2.4, (1 - smoothstep(7, 18, dMush)) * 0.72);

  // Sculpted horseshoe waterfall cliff behind (60, -33) with open plunge spillway
  const dCliff = Math.hypot(x - 60, z - -33);
  const dPlungeApron = distToSegment(x, z, 52.8, -26.8, 44.5, -20.5);
  const amphitheaterNotch = 1 - smoothstep(3.2, 7.2, dPlungeApron);
  height += (1 - smoothstep(7, 21, dCliff)) * 14.5 * (1 - amphitheaterNotch * 0.88);

  // Outer Landmark Sculpting
  // 1. Painter's Lavender Cottage gentle terraced hillside (-210, 175)
  const dLav = Math.hypot(x - -210, z - 175);
  height = lerp(height, 6.2, (1 - smoothstep(10, 32, dLav)) * 0.82);

  // 2. Skyward Windmill & Observatory elevated northern ridge (20, -285)
  const dWindmill = Math.hypot(x - 20, z - -285);
  height += (1 - smoothstep(18, 95, dWindmill)) * 15.5;
  height = lerp(height, 18.5, (1 - smoothstep(8, 22, dWindmill)) * 0.90);

  // 3. Megalith Circle highland terrace (-245, -210) & Sky-Bridge ravine between A(-188,-162) and B(-214,-184)
  const dMegalith = Math.hypot(x - -245, z - -210);
  height = lerp(height, 8.2, (1 - smoothstep(12, 34, dMegalith)) * 0.84);
  const dRavine = distToSegment(x, z, -172, -198, -228, -148);
  const ravineCut = (1 - smoothstep(4, 15, dRavine)) * (1 - smoothstep(12, 26, Math.hypot(x + 201, z + 173)));
  height -= ravineCut * 7.8;

  // 4. Gently terrace new Ancient Monument Clearings (Sunstone Temple, Ironcrest Bastion, Mossgate Crypt)
  const dTemple = Math.hypot(x - 118, z - -68);
  height = lerp(height, 5.2, (1 - smoothstep(8, 24, dTemple)) * 0.78);
  const dBastion = Math.hypot(x - -128, z - -110);
  height = lerp(height, 7.2, (1 - smoothstep(9, 26, dBastion)) * 0.78);
  const dCrypt = Math.hypot(x - 96, z - 158);
  height = lerp(height, 2.8, (1 - smoothstep(8, 22, dCrypt)) * 0.82);

  // Smooth C1 minimum floor above WATER_LEVEL so non-water valleys never form sunken trapped basins
  const dryFloor = WATER_LEVEL + 1.15;
  const smoothK = 1.6;
  const hDiff = Math.max(smoothK - Math.abs(height - dryFloor), 0.0) / smoothK;
  height = Math.max(height, dryFloor) + hDiff * hDiff * smoothK * 0.25;

  // Carve stream channel, Whispering Pond, plunge pool, AND southeast Mirror Lake (228, 145)
  const streamX = getStreamCenterX(z);
  const dStream = Math.abs(x - streamX);
  const pondDist = Math.hypot((x - 40) * 0.92, (z - -18) * 1.05);
  const plungeDist = Math.hypot(x - 47.4, z - -22.6);
  const mirrorLakeDist = Math.hypot((x - LAKE_CENTER_X) * 0.85, (z - LAKE_CENTER_Z) * 1.05);
  const dSakuraIsland = Math.hypot(x - 256, z - 145);

  const streamChannelMask = 1 - smoothstep(3.2, 11.5, dStream);
  const pondMask = 1 - smoothstep(7.5, 17.5, pondDist);
  const plungeMask = 1 - smoothstep(3.8, 7.6, plungeDist);
  const lakeMask = (1 - smoothstep(34, 58, mirrorLakeDist)) * smoothstep(14, 24, dSakuraIsland);
  const northCutoff = smoothstep(-34, -22, z);
  const southCutoff = 1 - smoothstep(295, 360, z);
  const waterCarve = Math.max(streamChannelMask * northCutoff * southCutoff, pondMask, plungeMask, lakeMask);

  if (waterCarve > 0.001) {
    const basinFloor = WATER_LEVEL - 1.38 * Math.pow(waterCarve, 0.75);
    height = lerp(height, basinFloor, smoothstep(0.05, 0.85, waterCarve));
  }

  // Sakura Sanctuary Island rising gently inside Mirror Lake at (256, 145)
  height = lerp(height, 1.35, (1 - smoothstep(9, 17, dSakuraIsland)) * 0.88);

  // Outer majestic painterly mountain ring enclosing the 1200x1200 valley
  const rimT = smoothstep(PLAYABLE_RADIUS - 38, WORLD_HALF - 8, distFromOrigin);
  if (rimT > 0) {
    const ridgeNoise = Math.abs(heightNoise.fbm(x * 0.016 + 5.2, z * 0.016 - 3.1, 3));
    height += rimT * rimT * (32.0 + ridgeNoise * 24.0);
  }

  const dPath = distanceToPath(x, z);
  const pathRaw = (1 - smoothstep(1.8, 4.4, dPath)) * (1 - smoothstep(0.25, 0.6, waterCarve));
  const pathMask = clamp(pathRaw, 0, 1);
  if (pathMask > 0.01) {
    height -= microRipple * pathMask * 0.75;
  }

  out.height = height;
  out.dCliff = dCliff;
  out.rimT = rimT;
  out.waterCarve = waterCarve;
  out.pathMask = pathMask;
}

export function createTerrainSampleScratch(): TerrainSample {
  return {
    height: 0,
    biome: {
      meadow: 1,
      emerald: 0,
      autumn: 0,
      mystical: 0,
      lavender: 0,
      highland: 0,
      sakura: 0,
      dominant: 'meadow',
    },
    pathMask: 0,
    streamMask: 0,
    leafLitterMask: 0,
    rockiness: 0,
    surface: 'grass',
  };
}

export function sampleTerrainInto(x: number, z: number, out: TerrainSample): TerrainSample {
  computeHeightCoreInto(x, z, _heightCore);
  const { height, dCliff, rimT, waterCarve, pathMask } = _heightCore;
  const biome = sampleBiomeWeightsInto(x, z, out.biome);

  const cliffRock = 1 - smoothstep(8, 20, dCliff);
  const rockNoise = detailNoise.noise2D(x * 0.05, z * 0.05) * 0.5 + 0.5;
  const rockiness = clamp(
    cliffRock * 0.95 +
      rimT * 0.85 +
      biome.highland * 0.35 * smoothstep(9.0, 18.0, height) +
      smoothstep(10.5, 18.0, height) * rockNoise * 0.55,
    0,
    1
  );

  const leafNoise = detailNoise.fbm(x * 0.065 + 11.4, z * 0.065 - 4.7, 2) * 0.5 + 0.5;
  const leafLitterMask = clamp(
    (biome.autumn * 0.85 + biome.emerald * 0.4 + biome.mystical * 0.35 + biome.sakura * 0.5) *
      smoothstep(0.32, 0.72, leafNoise) *
      (1 - pathMask * 0.65) *
      (1 - waterCarve),
    0,
    1
  );

  let surface: SurfaceType = 'grass';
  if (height < WATER_LEVEL + 0.08) {
    surface = 'water';
  } else if (rockiness > 0.52) {
    surface = 'stone';
  } else if (pathMask > 0.45) {
    surface = 'dirt';
  } else if (leafLitterMask > 0.42) {
    surface = 'leaves';
  }

  out.height = height;
  out.pathMask = pathMask;
  out.streamMask = waterCarve;
  out.leafLitterMask = leafLitterMask;
  out.rockiness = rockiness;
  out.surface = surface;
  return out;
}

export function sampleTerrain(x: number, z: number): TerrainSample {
  const s = createTerrainSampleScratch();
  return sampleTerrainInto(x, z, s);
}

export function getTerrainHeightFast(x: number, z: number): number {
  computeHeightCoreInto(x, z, _heightCore);
  return _heightCore.height;
}

export function getSurfaceFast(x: number, z: number): SurfaceType {
  computeHeightCoreInto(x, z, _heightCore);
  if (_heightCore.height < WATER_LEVEL + 0.08) return 'water';
  if (_heightCore.pathMask > 0.45) return 'dirt';
  return sampleTerrainInto(x, z, _surfaceScratch).surface;
}

const _surfaceScratch = createTerrainSampleScratch();

export function getTerrainHeight(x: number, z: number): number {
  if (PERF_FLAGS.opt_height_spatial_worker) {
    computeHeightCoreInto(x, z, _heightCore);
    return _heightCore.height;
  }
  return sampleTerrain(x, z).height;
}

export function getBridgeDeckY(x: number, z: number): number {
  if (Math.abs(z - BRIDGE_Z) > BRIDGE_HALF_WIDTH) return -Infinity;
  const cx = getStreamCenterX(BRIDGE_Z);
  const t = (x - cx) / BRIDGE_SPAN + 0.5;
  if (t < -0.06 || t > 1.06) return -Infinity;
  const clampedT = clamp(t, 0, 1);
  return WATER_LEVEL + 0.42 + Math.sin(clampedT * Math.PI) * BRIDGE_ARCH_HEIGHT;
}

let _cachedCreekStones: Array<{ x: number; z: number }> | null = null;
export function getCreekSteppingStoneCoords(): Array<{ x: number; z: number }> {
  if (!_cachedCreekStones) {
    const cx = getStreamCenterX(STEPPING_STONE_Z);
    const stones: Array<{ x: number; z: number }> = [];
    for (let s = -3; s <= 3; s++) {
      stones.push({
        x: cx + s * 2.05,
        z: STEPPING_STONE_Z + Math.sin(s * 1.1) * 0.85,
      });
    }
    _cachedCreekStones = stones;
  }
  return _cachedCreekStones;
}

let _cachedSakuraStones: Array<{ x: number; z: number }> | null = null;
export function getSakuraCausewayStoneCoords(): Array<{ x: number; z: number }> {
  if (!_cachedSakuraStones) {
    const stones: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < 9; i++) {
      stones.push({
        x: 207.8 + i * 4.05,
        z: LAKE_CENTER_Z + Math.sin(i * 0.95) * 0.9,
      });
    }
    _cachedSakuraStones = stones;
  }
  return _cachedSakuraStones;
}

export function getSteppingStoneY(x: number, z: number): number {
  if (Math.abs(z - STEPPING_STONE_Z) <= 2.4) {
    for (const st of getCreekSteppingStoneCoords()) {
      if (Math.hypot(x - st.x, z - st.z) <= 1.18) {
        const baseH = Math.max(getTerrainHeight(st.x, st.z), WATER_LEVEL - 0.18);
        return baseH + 0.36;
      }
    }
  }

  // Sakura causeway stepping stones linking the Mirror Lake pier (206, 145) to Sanctuary Island (240, 145)
  if (Math.abs(z - LAKE_CENTER_Z) <= 2.4 && x >= 205 && x <= 243) {
    for (const st of getSakuraCausewayStoneCoords()) {
      if (Math.hypot(x - st.x, z - st.z) <= 1.38) {
        return WATER_LEVEL + 0.36;
      }
    }
  }
  return -Infinity;
}

export function getPierDeckY(x: number, z: number): number {
  if (Math.abs(z - PIER_Z) > PIER_HALF_WIDTH) return -Infinity;
  if (x < PIER_X_START - 0.5 || x > PIER_X_END + 0.5) return -Infinity;
  return WATER_LEVEL + 0.48;
}

export function getSkyBridgeY(x: number, z: number): number {
  const [ax, az] = SKY_BRIDGE_A;
  const [bx, bz] = SKY_BRIDGE_B;
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  const t = ((x - ax) * vx + (z - az) * vz) / lenSq;
  if (t < -0.04 || t > 1.04) return -Infinity;
  const clampedT = clamp(t, 0, 1);
  const cx = ax + clampedT * vx;
  const cz = az + clampedT * vz;
  if (Math.hypot(x - cx, z - cz) > 1.65) return -Infinity;
  return SKY_BRIDGE_BASE_Y + Math.sin(clampedT * Math.PI) * 1.35;
}

/**
 * Canonical walkable ground height combining terrain, arched footbridge, stepping stones,
 * Mirror Lake wooden pier, and Megalith Cloud-Bridge.
 */
export function getWalkableHeight(x: number, z: number): number {
  return Math.max(
    getTerrainHeight(x, z),
    getBridgeDeckY(x, z),
    getSteppingStoneY(x, z),
    getPierDeckY(x, z),
    getSkyBridgeY(x, z)
  );
}

export function getTerrainNormal(
  x: number,
  z: number,
  out = { x: 0, y: 1, z: 0 },
  heightFn: (px: number, pz: number) => number = getTerrainHeight
): { x: number; y: number; z: number } {
  const eps = 0.6;
  const hL = heightFn(x - eps, z);
  const hR = heightFn(x + eps, z);
  const hD = heightFn(x, z - eps);
  const hU = heightFn(x, z + eps);

  const nx = hL - hR;
  const ny = 2.0 * eps;
  const nz = hD - hU;
  const invLen = 1.0 / Math.hypot(nx, ny, nz);
  out.x = nx * invLen;
  out.y = ny * invLen;
  out.z = nz * invLen;
  return out;
}
