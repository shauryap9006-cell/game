import { BiomeId } from '../core/types';
import { PLAYABLE_RADIUS, WATER_LEVEL, getTerrainHeight, sampleTerrain } from '../utils/noise';
import { SeededRandom, damp, wrapAngle } from '../utils/random';

export type AnimalSpecies = 'rabbit' | 'fox' | 'deer' | 'duck' | 'sheep' | 'swan';

export interface WildlifePlacement {
  species: AnimalSpecies;
  biome: BiomeId;
  x: number;
  z: number;
  variant?: 'default' | 'alt';
}

const CURATED_WILDLIFE_PLACEMENTS: readonly WildlifePlacement[] = [
  // Sunlit Golden Meadow
  { species: 'rabbit', biome: 'meadow', x: -4.2, z: 18.5 },
  { species: 'rabbit', biome: 'meadow', x: 5.6, z: 15.8, variant: 'alt' },
  { species: 'rabbit', biome: 'meadow', x: -6.8, z: 8.2 },
  { species: 'rabbit', biome: 'meadow', x: 7.4, z: 2.4 },
  { species: 'rabbit', biome: 'meadow', x: -14.5, z: 16.0, variant: 'alt' },
  { species: 'rabbit', biome: 'meadow', x: 18.5, z: 18.0 },
  { species: 'fox', biome: 'meadow', x: 14.0, z: 10.5 },
  { species: 'fox', biome: 'meadow', x: -18.0, z: -4.0 },
  { species: 'fox', biome: 'meadow', x: -9.5, z: 29.5 },
  { species: 'deer', biome: 'meadow', x: -26.0, z: 14.0, variant: 'alt' },
  { species: 'deer', biome: 'meadow', x: 16.0, z: 32.0 },
  { species: 'deer', biome: 'meadow', x: -22.0, z: 36.0, variant: 'alt' },
  { species: 'sheep', biome: 'meadow', x: -28.0, z: 22.0 },
  { species: 'sheep', biome: 'meadow', x: -32.5, z: 25.5, variant: 'alt' },
  { species: 'sheep', biome: 'meadow', x: -24.5, z: 28.0 },

  // Deep Emerald Woods
  { species: 'rabbit', biome: 'emerald', x: -3.5, z: -5.5 },
  { species: 'rabbit', biome: 'emerald', x: 9.2, z: -12.0, variant: 'alt' },
  { species: 'rabbit', biome: 'emerald', x: 15.0, z: -34.0 },
  { species: 'rabbit', biome: 'emerald', x: -16.0, z: -38.0 },
  { species: 'rabbit', biome: 'emerald', x: -18.0, z: -72.0, variant: 'alt' },
  { species: 'fox', biome: 'emerald', x: -24.0, z: -34.0 },
  { species: 'fox', biome: 'emerald', x: 16.0, z: -44.0 },
  { species: 'fox', biome: 'emerald', x: -12.0, z: -96.0 },
  { species: 'deer', biome: 'emerald', x: -14.0, z: -18.0, variant: 'alt' },
  { species: 'deer', biome: 'emerald', x: 16.0, z: -24.0 },
  { species: 'deer', biome: 'emerald', x: 24.0, z: -42.0, variant: 'alt' },
  { species: 'deer', biome: 'emerald', x: -6.0, z: -82.0, variant: 'alt' },

  // Amber Maple Grove
  { species: 'rabbit', biome: 'autumn', x: 27.0, z: 21.5 },
  { species: 'rabbit', biome: 'autumn', x: 40.0, z: 28.0, variant: 'alt' },
  { species: 'rabbit', biome: 'autumn', x: 78.0, z: 42.0 },
  { species: 'rabbit', biome: 'autumn', x: 78.0, z: 16.0 },
  { species: 'rabbit', biome: 'autumn', x: 44.0, z: 40.0 },
  { species: 'fox', biome: 'autumn', x: 26.5, z: 16.5 },
  { species: 'fox', biome: 'autumn', x: 41.0, z: 24.0, variant: 'alt' },
  { species: 'fox', biome: 'autumn', x: 79.0, z: 34.0 },
  { species: 'fox', biome: 'autumn', x: 84.0, z: 24.0, variant: 'alt' },
  { species: 'deer', biome: 'autumn', x: 80.0, z: 12.0, variant: 'alt' },
  { species: 'deer', biome: 'autumn', x: 76.0, z: 56.0 },
  { species: 'deer', biome: 'autumn', x: 42.0, z: 48.0, variant: 'alt' },

  // Twilight Lumina Glade
  { species: 'rabbit', biome: 'mystical', x: -36.0, z: -18.5, variant: 'alt' },
  { species: 'rabbit', biome: 'mystical', x: -38.0, z: -54.0, variant: 'alt' },
  { species: 'rabbit', biome: 'mystical', x: -58.0, z: -52.0 },
  { species: 'rabbit', biome: 'mystical', x: -68.0, z: -36.0, variant: 'alt' },
  { species: 'rabbit', biome: 'mystical', x: -42.0, z: -78.0 },
  { species: 'fox', biome: 'mystical', x: -44.0, z: -56.0, variant: 'alt' },
  { species: 'fox', biome: 'mystical', x: -62.0, z: -46.0, variant: 'alt' },
  { species: 'fox', biome: 'mystical', x: -74.0, z: -64.0, variant: 'alt' },
  { species: 'deer', biome: 'mystical', x: -36.0, z: -42.0, variant: 'alt' },
  { species: 'deer', biome: 'mystical', x: -54.0, z: -76.0 },
  { species: 'deer', biome: 'mystical', x: -72.0, z: -48.0, variant: 'alt' },

  // Bloomfield Lavender Heath
  { species: 'rabbit', biome: 'lavender', x: -188, z: 156, variant: 'alt' },
  { species: 'rabbit', biome: 'lavender', x: -224, z: 182 },
  { species: 'rabbit', biome: 'lavender', x: -124, z: 118, variant: 'alt' },
  { species: 'rabbit', biome: 'lavender', x: -164, z: 148 },
  { species: 'rabbit', biome: 'lavender', x: -204, z: 198, variant: 'alt' },
  { species: 'fox', biome: 'lavender', x: -165, z: 145 },
  { species: 'fox', biome: 'lavender', x: -198, z: 162 },
  { species: 'fox', biome: 'lavender', x: -142, z: 128 },
  { species: 'deer', biome: 'lavender', x: -190, z: 188, variant: 'alt' },
  { species: 'deer', biome: 'lavender', x: -152, z: 165 },
  { species: 'sheep', biome: 'lavender', x: -196, z: 168, variant: 'alt' },
  { species: 'sheep', biome: 'lavender', x: -202, z: 164 },
  { species: 'sheep', biome: 'lavender', x: -218, z: 168, variant: 'alt' },
  { species: 'sheep', biome: 'lavender', x: -118, z: 122 },
  { species: 'sheep', biome: 'lavender', x: -124, z: 126, variant: 'alt' },

  // Windswept Alpine Ridge
  { species: 'rabbit', biome: 'highland', x: 12, z: -268, variant: 'alt' },
  { species: 'rabbit', biome: 'highland', x: -234, z: -196, variant: 'alt' },
  { species: 'rabbit', biome: 'highland', x: 36, z: -278, variant: 'alt' },
  { species: 'rabbit', biome: 'highland', x: -248, z: -224, variant: 'alt' },
  { species: 'fox', biome: 'highland', x: 24, z: -252, variant: 'alt' },
  { species: 'fox', biome: 'highland', x: -215, z: -185, variant: 'alt' },
  { species: 'fox', biome: 'highland', x: -252, z: -198, variant: 'alt' },
  { species: 'deer', biome: 'highland', x: 35, z: -245, variant: 'alt' },
  { species: 'deer', biome: 'highland', x: -262, z: -225, variant: 'alt' },
  { species: 'deer', biome: 'highland', x: 4, z: -262 },
  { species: 'deer', biome: 'highland', x: -232, z: -228, variant: 'alt' },
  { species: 'sheep', biome: 'highland', x: 14, z: -264, variant: 'alt' },
  { species: 'sheep', biome: 'highland', x: 30, z: -270 },
  { species: 'sheep', biome: 'highland', x: 6, z: -276, variant: 'alt' },
  { species: 'sheep', biome: 'highland', x: 38, z: -292 },
  { species: 'sheep', biome: 'highland', x: -236, z: -198, variant: 'alt' },
  { species: 'sheep', biome: 'highland', x: -254, z: -218 },

  // Starlight Sakura Shore
  { species: 'rabbit', biome: 'sakura', x: 152.0, z: 132.0, variant: 'alt' },
  { species: 'rabbit', biome: 'sakura', x: 252.0, z: 154.0, variant: 'alt' },
  { species: 'rabbit', biome: 'sakura', x: 156.0, z: 148.0 },
  { species: 'rabbit', biome: 'sakura', x: 264.0, z: 152.0, variant: 'alt' },
  { species: 'fox', biome: 'sakura', x: 155.0, z: 118.0, variant: 'alt' },
  { species: 'fox', biome: 'sakura', x: 146.0, z: 158.0, variant: 'alt' },
  { species: 'fox', biome: 'sakura', x: 258.0, z: 136.0, variant: 'alt' },
  { species: 'fox', biome: 'sakura', x: 288.0, z: 142.0, variant: 'alt' },
  { species: 'deer', biome: 'sakura', x: 286.0, z: 126.0, variant: 'alt' },
  { species: 'deer', biome: 'sakura', x: 176.0, z: 96.0 },
  { species: 'deer', biome: 'sakura', x: 292.0, z: 162.0, variant: 'alt' },
];

function isValidAnimalTerrain(x: number, z: number): boolean {
  if (Math.hypot(x, z - 26) < 12) return false;
  if (Math.hypot(x, z) > PLAYABLE_RADIUS - 32) return false;
  const s = sampleTerrain(x, z);
  if (s.height < WATER_LEVEL + 0.36 || s.streamMask > 0.25 || s.rockiness > 0.58) return false;
  const gx = Math.abs(getTerrainHeight(x + 1.2, z) - getTerrainHeight(x - 1.2, z));
  const gz = Math.abs(getTerrainHeight(x, z + 1.2) - getTerrainHeight(x, z - 1.2));
  return gx < 1.25 && gz < 1.25;
}

function buildExpandedWildlifePlacements(): WildlifePlacement[] {
  const list: WildlifePlacement[] = [...CURATED_WILDLIFE_PLACEMENTS];
  const rng = new SeededRandom(73519);

  // Evenly spread herds & woodland wildlife across concentric belts across the 1,200m map
  const targetExtra = 180;
  let added = 0;

  for (let attempt = 0; attempt < 2600 && added < targetExtra; attempt++) {
    // Stratify across inner hills, mid forests, and outer highland/lavender/sakura valleys
    const ringBucket = attempt % 4;
    const minR = ringBucket === 0 ? 22 : ringBucket === 1 ? 85 : ringBucket === 2 ? 175 : 275;
    const maxR = ringBucket === 0 ? 85 : ringBucket === 1 ? 175 : ringBucket === 2 ? 275 : PLAYABLE_RADIUS - 36;
    const r = rng.range(minR, maxR);
    const a = (attempt * 2.3999632) % (Math.PI * 2) + rng.range(-0.18, 0.18);
    const x = Math.round(Math.cos(a) * r * 10) / 10;
    const z = Math.round(Math.sin(a) * r * 10) / 10;

    if (!isValidAnimalTerrain(x, z)) continue;

    let tooClose = false;
    for (let i = 0; i < list.length; i++) {
      const dx = list[i].x - x;
      const dz = list[i].z - z;
      if (dx * dx + dz * dz < 81) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const biome = sampleTerrain(x, z).biome.dominant;
    const roll = rng.next();
    let species: AnimalSpecies = 'rabbit';
    if (biome === 'lavender' || biome === 'highland') {
      species = roll < 0.36 ? 'sheep' : roll < 0.64 ? 'rabbit' : roll < 0.84 ? 'deer' : 'fox';
    } else if (biome === 'meadow') {
      species = roll < 0.40 ? 'rabbit' : roll < 0.64 ? 'sheep' : roll < 0.84 ? 'fox' : 'deer';
    } else {
      species = roll < 0.42 ? 'rabbit' : roll < 0.72 ? 'fox' : 'deer';
    }

    const variant: 'default' | 'alt' = rng.next() < 0.45 ? 'alt' : 'default';
    list.push({ species, biome, x, z, variant });
    added++;

    // Form natural companion pairs/flocks for rabbits and sheep
    if ((species === 'rabbit' || species === 'sheep') && added < targetExtra && rng.next() < 0.42) {
      const ca = rng.range(0, Math.PI * 2);
      const cd = rng.range(2.6, 4.4);
      const cx = Math.round((x + Math.cos(ca) * cd) * 10) / 10;
      const cz = Math.round((z + Math.sin(ca) * cd) * 10) / 10;
      if (isValidAnimalTerrain(cx, cz)) {
        list.push({
          species,
          biome: sampleTerrain(cx, cz).biome.dominant,
          x: cx,
          z: cz,
          variant: variant === 'alt' ? 'default' : 'alt',
        });
        added++;
      }
    }
  }

  return list;
}

export const WORLD_WILDLIFE_PLACEMENTS: readonly WildlifePlacement[] = buildExpandedWildlifePlacements();

export interface AnimalBrainState {
  species: AnimalSpecies;
  x: number;
  y: number;
  z: number;
  homeX: number;
  homeZ: number;
  yaw: number;
  speed: number;
  state: 'idle' | 'wander' | 'flee';
  stateTimer: number;
  targetX: number;
  targetZ: number;
  hopPhase: number;
  phase: number;
}

/**
 * Pure deterministic AI step for woodland animals (rabbits, foxes, deer, ducks).
 * Isolated from Three.js so wildlife state transitions and steering run cleanly in unit tests.
 */
export function stepAnimalBrain(
  a: AnimalBrainState,
  dt: number,
  heroX: number,
  heroZ: number,
  heroSpeed: number,
  rngNext: () => number,
  heightFn: (x: number, z: number) => number = getTerrainHeight
): void {
  if (a.species === 'duck' || a.species === 'swan') {
    const swimRate = a.species === 'swan' ? 0.28 : 0.42;
    const rx = a.species === 'swan' ? 7.2 : 5.2;
    const rz = a.species === 'swan' ? 5.8 : 4.4;
    a.phase += dt * swimRate;
    const prevX = a.x;
    const prevZ = a.z;
    a.x = a.homeX + Math.cos(a.phase) * rx + Math.sin(a.phase * 1.7) * 1.4;
    a.z = a.homeZ + Math.sin(a.phase) * rz;
    a.y = WATER_LEVEL + (a.species === 'swan' ? 0.06 : 0.04);
    const dx = a.x - prevX;
    const dz = a.z - prevZ;
    if (Math.hypot(dx, dz) > 1e-4) {
      const targetYaw = Math.atan2(-dx, -dz);
      a.yaw = wrapAngle(a.yaw + wrapAngle(targetYaw - a.yaw) * (1 - Math.exp(-5 * dt)));
    }
    a.speed = a.species === 'swan' ? 1.15 : 1.4;
    return;
  }

  const dxHero = a.x - heroX;
  const dzHero = a.z - heroZ;
  const distHero = Math.hypot(dxHero, dzHero);

  const fleeRadius = a.species === 'rabbit' ? 6.2 : a.species === 'deer' ? 8.5 : a.species === 'sheep' ? 5.0 : 4.2;
  const triggerFlee = distHero < fleeRadius && (heroSpeed > 2.2 || distHero < fleeRadius * 0.55);

  if (triggerFlee) {
    a.state = 'flee';
    a.stateTimer = a.species === 'rabbit' ? 1.8 : a.species === 'sheep' ? 1.7 : 2.4;
    const inv = 1 / Math.max(0.05, distHero);
    const fleeDist = a.species === 'rabbit' ? 10 : a.species === 'sheep' ? 8.5 : 14;
    a.targetX = a.x + dxHero * inv * fleeDist;
    a.targetZ = a.z + dzHero * inv * fleeDist;
  }

  a.stateTimer -= dt;
  if (a.stateTimer <= 0) {
    if (a.state === 'idle') {
      a.state = 'wander';
      a.stateTimer = 2.6 + rngNext() * 3.8;
      const wanderRad = a.species === 'rabbit' ? 10 : a.species === 'sheep' ? 12 : a.species === 'fox' ? 18 : 20;
      const ang = rngNext() * Math.PI * 2;
      const r = Math.sqrt(rngNext()) * wanderRad;
      a.targetX = a.homeX + Math.cos(ang) * r;
      a.targetZ = a.homeZ + Math.sin(ang) * r;
    } else {
      a.state = 'idle';
      a.stateTimer = 1.2 + rngNext() * 2.6;
    }
  }

  let desiredSpeed = 0;
  if (a.state !== 'idle') {
    const tx = a.targetX - a.x;
    const tz = a.targetZ - a.z;
    const distToTarget = Math.hypot(tx, tz);
    if (distToTarget < 0.9) {
      a.state = 'idle';
      a.stateTimer = 1.5 + rngNext() * 2.5;
    } else {
      const targetYaw = Math.atan2(-tx, -tz);
      const turnRate = a.state === 'flee' ? 10 : 5.5;
      a.yaw = wrapAngle(a.yaw + wrapAngle(targetYaw - a.yaw) * (1 - Math.exp(-turnRate * dt)));

      if (a.species === 'rabbit') {
        desiredSpeed = a.state === 'flee' ? 6.4 : 2.6;
      } else if (a.species === 'sheep') {
        desiredSpeed = a.state === 'flee' ? 4.8 : 1.9;
      } else if (a.species === 'fox') {
        desiredSpeed = a.state === 'flee' ? 7.2 : 3.4;
      } else {
        desiredSpeed = a.state === 'flee' ? 7.6 : 2.8;
      }
    }
  }

  a.speed = damp(a.speed, desiredSpeed, 8, dt);

  if (a.speed > 0.05) {
    const nextX = a.x - Math.sin(a.yaw) * a.speed * dt;
    const nextZ = a.z - Math.cos(a.yaw) * a.speed * dt;
    const nextH = heightFn(nextX, nextZ);

    if (nextH > WATER_LEVEL + 0.18) {
      a.x = nextX;
      a.z = nextZ;
      a.y = nextH;
    } else {
      a.yaw = wrapAngle(a.yaw + 1.2);
      a.state = 'idle';
      a.stateTimer = 0.6;
    }
  } else {
    a.y = heightFn(a.x, a.z);
  }

  if (a.speed > 0.12) {
    const cycleRate = a.species === 'rabbit' ? 2.4 : a.species === 'fox' ? 2.2 : a.species === 'sheep' ? 2.0 : 1.7;
    a.hopPhase += a.speed * dt * cycleRate;
  }
}
