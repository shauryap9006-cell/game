import { PERF_FLAGS } from '../core/perfFlags';
import { BlueprintKind, MaterialCounts } from '../core/types';
import {
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  WORLD_LANDMARKS,
  getTerrainNormal,
  sampleTerrain,
} from '../utils/noise';
import type { SpatialHash2D } from '../utils/spatialGrid';

const _nearPlacementObstacles: Array<{ x: number; z: number; radius: number }> = [];

export interface BlueprintDefinition {
  kind: BlueprintKind;
  name: string;
  description: string;
  maxStage: number;
  stageCosts: ReadonlyArray<Partial<MaterialCounts>>;
  colliderRadius: number;
  colliderHeight: number;
  sanctuaryByStage: readonly number[];
  targetSize: number;
  sizeAxis: 'x' | 'y' | 'z';
}

export const BLUEPRINT_ORDER: readonly BlueprintKind[] = [
  'cottage',
  'campfire',
  'lantern',
  'watchtower',
  'smithy',
  'fence',
  'chest',
];

export const BLUEPRINT_CATALOG: Record<BlueprintKind, BlueprintDefinition> = {
  cottage: {
    kind: 'cottage',
    name: 'Cozy Cottage',
    description: '14m Sanctuary Hearth · Heal aura & Rest (R) + Respawn home',
    maxStage: 3,
    stageCosts: [
      { wood: 4, thatch: 4 },
      { wood: 6, stone: 4 },
      { wood: 8, thatch: 6 },
      { wood: 8, stone: 6 },
    ],
    colliderRadius: 3.3,
    colliderHeight: 5.5,
    sanctuaryByStage: [3, 6, 8, 14],
    targetSize: 5.8,
    sizeAxis: 'x',
  },
  watchtower: {
    kind: 'watchtower',
    name: 'Lookout Watchtower',
    description: '22m Wide Sanctuary & night monster beacon highlight',
    maxStage: 3,
    stageCosts: [
      { wood: 4, stone: 4 },
      { wood: 6, stone: 4 },
      { wood: 8, stone: 6 },
      { wood: 6, stone: 8, ore: 2 },
    ],
    colliderRadius: 2.1,
    colliderHeight: 9.5,
    sanctuaryByStage: [4, 10, 14, 22],
    targetSize: 8.6,
    sizeAxis: 'y',
  },
  smithy: {
    kind: 'smithy',
    name: 'Smithy Forging Shed',
    description: '12m Sanctuary · Forge Blade, Mail & Sunward Charm upgrades',
    maxStage: 3,
    stageCosts: [
      { wood: 4, stone: 4 },
      { wood: 6, stone: 4 },
      { wood: 8, ore: 2 },
      { wood: 8, stone: 6, ore: 4 },
    ],
    colliderRadius: 3.0,
    colliderHeight: 6.2,
    sanctuaryByStage: [3, 5, 8, 12],
    targetSize: 6.4,
    sizeAxis: 'x',
  },
  campfire: {
    kind: 'campfire',
    name: 'Warm Campfire',
    description: '8m Night Sanctuary Flame & Rest (R) until Dawn/Dusk',
    maxStage: 1,
    stageCosts: [{ wood: 4, stone: 2 }],
    colliderRadius: 0.9,
    colliderHeight: 1.5,
    sanctuaryByStage: [0, 8],
    targetSize: 1.85,
    sizeAxis: 'x',
  },
  lantern: {
    kind: 'lantern',
    name: 'Trail Lantern Post',
    description: '7m Night Light Ward repelling Skeletons, Wolves & Spiders',
    maxStage: 1,
    stageCosts: [{ wood: 2, ore: 1 }],
    colliderRadius: 0.45,
    colliderHeight: 3.1,
    sanctuaryByStage: [0, 7],
    targetSize: 3.1,
    sizeAxis: 'y',
  },
  fence: {
    kind: 'fence',
    name: 'Timber Fence',
    description: 'Sturdy wooden barrier with snap sockets along paths & camps',
    maxStage: 1,
    stageCosts: [{ wood: 3 }],
    colliderRadius: 1.15,
    colliderHeight: 1.6,
    sanctuaryByStage: [0, 0],
    targetSize: 2.8,
    sizeAxis: 'x',
  },
  chest: {
    kind: 'chest',
    name: 'Oak Storage Chest',
    description: 'Safe material stash chest (Press E to deposit/withdraw)',
    maxStage: 1,
    stageCosts: [{ wood: 5, ore: 2 }],
    colliderRadius: 0.85,
    colliderHeight: 1.3,
    sanctuaryByStage: [0, 0],
    targetSize: 1.35,
    sizeAxis: 'x',
  },
};

export interface SnapSocket {
  localX: number;
  localZ: number;
  yawOffset: number;
  occupiedById: string | null;
}

export interface PlacedStructureRecord {
  id: string;
  kind: BlueprintKind;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  stage: number;
  maxStage: number;
  colliderRadius: number;
  sanctuaryRadius: number;
  snapSockets: SnapSocket[];
}

export function createSnapSocketsForKind(kind: BlueprintKind, colliderRadius: number): SnapSocket[] {
  if (kind === 'fence') {
    return [
      { localX: -2.4, localZ: 0, yawOffset: 0, occupiedById: null },
      { localX: 2.4, localZ: 0, yawOffset: 0, occupiedById: null },
    ];
  }
  return [
    { localX: 0, localZ: colliderRadius + 1.4, yawOffset: 0, occupiedById: null },
    { localX: colliderRadius + 1.4, localZ: 0, yawOffset: Math.PI * 0.5, occupiedById: null },
  ];
}

export interface PlacementCheckResult {
  valid: boolean;
  reason: string | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  snappedSocketOwnerId?: string;
}

export function validateBuildingPlacement(
  kind: BlueprintKind,
  rawX: number,
  rawZ: number,
  rawYaw: number,
  existing: readonly PlacedStructureRecord[],
  staticObstacles: ReadonlyArray<{ x: number; z: number; radius: number }>,
  obstacleGrid?: SpatialHash2D<{ x: number; z: number; radius: number }>
): PlacementCheckResult {
  const def = BLUEPRINT_CATALOG[kind];
  let x = rawX;
  let z = rawZ;
  let yaw = rawYaw;
  let snappedSocketOwnerId: string | undefined;

  // Attempt snap to open sockets when placing modular fences/chests/props
  if (kind === 'fence' || kind === 'lantern' || kind === 'chest') {
    let bestDistSq = 2.4 * 2.4;
    for (let i = 0; i < existing.length; i++) {
      const ex = existing[i];
      const cos = Math.cos(ex.yaw);
      const sin = Math.sin(ex.yaw);
      for (let s = 0; s < ex.snapSockets.length; s++) {
        const sock = ex.snapSockets[s];
        if (sock.occupiedById) continue;
        const wx = ex.x + sock.localX * cos - sock.localZ * sin;
        const wz = ex.z + sock.localX * sin + sock.localZ * cos;
        const dSq = (wx - rawX) * (wx - rawX) + (wz - rawZ) * (wz - rawZ);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          x = wx;
          z = wz;
          yaw = ex.yaw + sock.yawOffset;
          snappedSocketOwnerId = ex.id;
        }
      }
    }
  }

  if (Math.hypot(x, z) > PLAYABLE_RADIUS - 24) {
    return { valid: false, reason: 'Too close to mountain border', x, y: 0, z, yaw };
  }

  const sample = sampleTerrain(x, z);
  const y = sample.height;
  if (y < WATER_LEVEL + 0.35 || sample.streamMask > 0.35) {
    return { valid: false, reason: 'Cannot build in water or creek bed', x, y, z, yaw };
  }

  const norm = getTerrainNormal(x, z);
  if (norm.y < 0.84) {
    return { valid: false, reason: 'Ground slope too steep', x, y, z, yaw };
  }

  for (const lm of WORLD_LANDMARKS) {
    if (Math.hypot(x - lm.x, z - lm.z) < lm.radius + def.colliderRadius + 1.5) {
      return { valid: false, reason: `Too close to ${lm.name}`, x, y, z, yaw };
    }
  }

  for (const ex of existing) {
    const minSep = ex.kind === 'fence' && kind === 'fence' ? 1.85 : ex.colliderRadius + def.colliderRadius + 0.45;
    if (Math.hypot(x - ex.x, z - ex.z) < minSep) {
      return { valid: false, reason: `Overlaps ${ex.name}`, x, y, z, yaw };
    }
  }

  const nearObs =
    PERF_FLAGS.opt_height_spatial_worker && obstacleGrid
      ? obstacleGrid.queryRadius(x, z, def.colliderRadius + 3.0, _nearPlacementObstacles)
      : staticObstacles;
  for (const ob of nearObs) {
    if (Math.hypot(x - ob.x, z - ob.z) < ob.radius + def.colliderRadius + 0.25) {
      return { valid: false, reason: 'Blocked by tree, rock, or structure', x, y, z, yaw };
    }
  }

  return { valid: true, reason: null, x, y, z, yaw, snappedSocketOwnerId };
}
