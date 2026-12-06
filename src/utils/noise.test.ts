import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_Z,
  PIER_X_END,
  PIER_Z,
  PLAYABLE_RADIUS,
  SKY_BRIDGE_A,
  SKY_BRIDGE_B,
  STEPPING_STONE_Z,
  SimplexNoise2D,
  WATER_LEVEL,
  WORLD_HALF,
  WORLD_LANDMARKS,
  getBridgeDeckY,
  getPierDeckY,
  getSkyBridgeY,
  getStreamCenterX,
  getTerrainHeight,
  getTerrainHeightFast,
  getTerrainNormal,
  getWalkableHeight,
  sampleBiomeWeights,
  sampleTerrain,
} from './noise';

test('SimplexNoise2D is deterministic for the same seed and stays bounded', () => {
  const a = new SimplexNoise2D(4219);
  const b = new SimplexNoise2D(4219);
  for (let i = -20; i <= 20; i++) {
    const va = a.noise2D(i * 0.37, i * -0.51);
    const vb = b.noise2D(i * 0.37, i * -0.51);
    assert.equal(va, vb);
    assert.ok(va >= -1.1 && va <= 1.1, `noise out of bounds: ${va}`);
  }
});

test('Spawn meadow is above water, flat-ish, and sits on the footpath', () => {
  const spawn = sampleTerrain(0, 26);
  assert.ok(spawn.height > WATER_LEVEL + 1.5, 'spawn must be well above water');
  assert.ok(spawn.pathMask > 0.6, 'spawn should sit on the winding path');
  const normal = getTerrainNormal(0, 26);
  assert.ok(normal.y > 0.9, `spawn ground should be gentle slope, got ny=${normal.y}`);
});

test('Pond basin and Mirror Lake carve below WATER_LEVEL while outer perimeter forms high mountains', () => {
  const pond = sampleTerrain(40, -18);
  assert.ok(pond.height < WATER_LEVEL - 0.5, 'pond center should be underwater');
  assert.equal(pond.surface, 'water');

  const lake = sampleTerrain(222, 138);
  assert.ok(lake.height < WATER_LEVEL - 0.5, `Mirror Lake basin should be submerged, got ${lake.height}`);

  const rim = sampleTerrain(WORLD_HALF - 20, 0);
  assert.ok(rim.height > 24, `perimeter mountains at ~${WORLD_HALF}m should rise high, got ${rim.height}`);
  assert.ok(PLAYABLE_RADIUS >= 500, 'expanded valley should span >500m radius');
});

test('All seven biomes exist across the expanded world and weights sum to 1', () => {
  const seen = new Set<string>();
  const probes: Array<[number, number]> = [
    [0, 38],        // meadow
    [0, -45],       // emerald
    [55, 25],       // autumn
    [-50, -64],     // mystical
    [-210, 175],    // lavender
    [20, -285],     // highland
    [256, 145],     // sakura
  ];
  for (const [x, z] of probes) {
    const w = sampleBiomeWeights(x, z);
    const sum = w.meadow + w.emerald + w.autumn + w.mystical + w.lavender + w.highland + w.sakura;
    assert.ok(Math.abs(sum - 1) < 1e-4, `weights should sum to 1, got ${sum}`);
    seen.add(w.dominant);
  }
  assert.equal(seen.size, 7, `expected all 7 biomes to appear, saw: ${[...seen].join(', ')}`);
});

test('Terrain height is smooth and continuous around all 12 landmarks', () => {
  assert.equal(WORLD_LANDMARKS.length, 12);
  for (const lm of WORLD_LANDMARKS) {
    const h0 = getTerrainHeight(lm.x, lm.z);
    const h1 = getTerrainHeight(lm.x + 0.5, lm.z);
    assert.ok(Number.isFinite(h0) && Number.isFinite(h1));
    assert.ok(Math.abs(h1 - h0) < 2.5, `unexpected cliff discontinuity at ${lm.id}`);
  }
});

test('Footbridges, stepping stones, Mirror Lake pier, and Highland sky-bridge stay walkable over hazards', () => {
  const bridgeX = getStreamCenterX(BRIDGE_Z);
  assert.ok(getTerrainHeight(bridgeX, BRIDGE_Z) < WATER_LEVEL - 0.6);
  const deckY = getBridgeDeckY(bridgeX, BRIDGE_Z);
  assert.ok(deckY > WATER_LEVEL + 1.4);
  assert.equal(getWalkableHeight(bridgeX, BRIDGE_Z), deckY);

  const stoneX = getStreamCenterX(STEPPING_STONE_Z);
  assert.ok(getWalkableHeight(stoneX, STEPPING_STONE_Z) > WATER_LEVEL);

  const pierY = getPierDeckY(PIER_X_END - 2, PIER_Z);
  assert.ok(pierY > WATER_LEVEL);
  assert.equal(getWalkableHeight(PIER_X_END - 2, PIER_Z), pierY);

  const skyMidX = (SKY_BRIDGE_A[0] + SKY_BRIDGE_B[0]) * 0.5;
  const skyMidZ = (SKY_BRIDGE_A[1] + SKY_BRIDGE_B[1]) * 0.5;
  const skyY = getSkyBridgeY(skyMidX, skyMidZ);
  assert.ok(skyY > getTerrainHeight(skyMidX, skyMidZ) + 2.0, 'sky-bridge spans high above ravine');
  assert.equal(getWalkableHeight(skyMidX, skyMidZ), skyY);
});

test('Waterfall plunge apron stays open below plunge pool instead of clipping cliff mound', () => {
  const plungeH = getTerrainHeight(47.4, -22.6);
  const cliffBackH = getTerrainHeight(58.5, -31.5);
  assert.ok(plungeH < WATER_LEVEL, `plunge pool floor must be submerged, got ${plungeH}`);
  assert.ok(cliffBackH > WATER_LEVEL + 8.0, `cliff ridge behind waterfall must rise high, got ${cliffBackH}`);
});

test('Dry valleys outside waterways stay safely above WATER_LEVEL with zero trapped basins', () => {
  for (let x = -320; x <= 320; x += 25) {
    for (let z = -320; z <= 320; z += 25) {
      const s = sampleTerrain(x, z);
      if (s.streamMask < 0.08) {
        assert.ok(
          s.height > WATER_LEVEL + 0.5,
          `dry terrain (${x}, ${z}) dipped too low: height=${s.height}, streamMask=${s.streamMask}`
        );
      }
    }
  }
});

test('getTerrainHeightFast matches full sampleTerrain().height within floating-point zero', () => {
  for (let x = -380; x <= 380; x += 40) {
    for (let z = -380; z <= 380; z += 40) {
      const fast = getTerrainHeightFast(x, z);
      const full = sampleTerrain(x, z).height;
      assert.ok(Math.abs(fast - full) < 1e-12, `mismatch at (${x},${z}): ${fast} vs ${full}`);
    }
  }
});
