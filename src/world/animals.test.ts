import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimalBrainState, WORLD_WILDLIFE_PLACEMENTS, stepAnimalBrain } from './animalBrain';
import { WATER_LEVEL, sampleBiomeWeights, sampleTerrain } from '../utils/noise';

function makeRabbit(x: number, z: number): AnimalBrainState {
  return {
    species: 'rabbit',
    x,
    y: 2,
    z,
    homeX: x,
    homeZ: z,
    yaw: 0,
    speed: 0,
    state: 'idle',
    stateTimer: 2,
    targetX: x,
    targetZ: z,
    hopPhase: 0,
    phase: 0,
  };
}

test('Woodland rabbit flees playfully away when hero sprints close', () => {
  const bunny = makeRabbit(0, 10);
  const flat = () => 2.0;

  // Hero sprints right beside the rabbit at (0, 13)
  for (let i = 0; i < 45; i++) {
    stepAnimalBrain(bunny, 1 / 60, 0, 13, 8.5, () => 0.5, flat);
  }

  assert.equal(bunny.state, 'flee');
  assert.ok(bunny.z < 8.5, `rabbit should hop away from hero along -Z, got z=${bunny.z}`);
  assert.ok(bunny.hopPhase > 1.0, 'rabbit hop animation phase should advance while fleeing');
});

test('Pond duck glides smoothly along Whispering Pond surface without NaN', () => {
  const duck: AnimalBrainState = {
    species: 'duck',
    x: 40,
    y: -1.1,
    z: -18,
    homeX: 40,
    homeZ: -18,
    yaw: 0,
    speed: 1.4,
    state: 'wander',
    stateTimer: 99,
    targetX: 40,
    targetZ: -18,
    hopPhase: 0,
    phase: 0,
  };

  for (let i = 0; i < 60; i++) {
    stepAnimalBrain(duck, 1 / 60, 0, 26, 0, () => 0.5);
  }

  assert.ok(Number.isFinite(duck.x) && Number.isFinite(duck.z) && Number.isFinite(duck.yaw));
  assert.ok(Math.hypot(duck.x - 40, duck.z - -18) < 9.0, 'duck should remain swimming inside the pond');
});

test('Highland sheep flees gently and Mirror Lake swan glides gracefully without NaN', () => {
  const sheep: AnimalBrainState = {
    species: 'sheep',
    x: 18,
    y: 12,
    z: -270,
    homeX: 18,
    homeZ: -270,
    yaw: 0,
    speed: 0,
    state: 'idle',
    stateTimer: 2,
    targetX: 18,
    targetZ: -270,
    hopPhase: 0,
    phase: 0,
  };
  const flat = () => 12.0;
  for (let i = 0; i < 45; i++) {
    stepAnimalBrain(sheep, 1 / 60, 18, -267.5, 6.0, () => 0.5, flat);
  }
  assert.equal(sheep.state, 'flee');
  assert.ok(sheep.z < -271.0, `sheep should trot away along -Z, got z=${sheep.z}`);

  const swan: AnimalBrainState = {
    species: 'swan',
    x: 224,
    y: -1.1,
    z: 160,
    homeX: 224,
    homeZ: 160,
    yaw: 0,
    speed: 1.15,
    state: 'wander',
    stateTimer: 99,
    targetX: 224,
    targetZ: 160,
    hopPhase: 0,
    phase: 0,
  };
  for (let i = 0; i < 60; i++) {
    stepAnimalBrain(swan, 1 / 60, 0, 26, 0, () => 0.5);
  }
  assert.ok(Number.isFinite(swan.x) && Number.isFinite(swan.z) && Number.isFinite(swan.yaw));
  assert.ok(Math.hypot(swan.x - 224, swan.z - 160) < 12.0, 'swan should glide within Mirror Lake');
});

test('Every single biome in Verdantia hosts active land wildlife safely above water level', () => {
  const counts: Record<string, number> = {};
  for (const w of WORLD_WILDLIFE_PLACEMENTS) {
    const s = sampleTerrain(w.x, w.z);
    assert.ok(s.height > WATER_LEVEL + 0.25, `animal in ${w.biome} at (${w.x}, ${w.z}) spawned in water (${s.height})`);
    const dom = sampleBiomeWeights(w.x, w.z).dominant;
    counts[w.biome] = (counts[w.biome] ?? 0) + 1;
    assert.ok(w.species && dom, 'expected valid placement');
  }

  assert.ok(WORLD_WILDLIFE_PLACEMENTS.length >= 220, `expected >= 220 spread animals across map, found ${WORLD_WILDLIFE_PLACEMENTS.length}`);
  for (const biome of ['meadow', 'emerald', 'autumn', 'mystical', 'lavender', 'highland', 'sakura']) {
    assert.ok((counts[biome] ?? 0) >= 16, `expected rich wildlife in ${biome}, found ${counts[biome] ?? 0}`);
  }
});
