import test from 'node:test';
import assert from 'node:assert/strict';
import { HERO_OPTIONS } from '../core/types';
import { WATER_LEVEL, WORLD_LANDMARKS, sampleTerrain } from '../utils/noise';
import { VILLAGE_STRUCTURE_SITES } from './villageStructures';

test('All village structures sit safely on dry land clear of existing landmarks', () => {
  assert.ok(VILLAGE_STRUCTURE_SITES.length >= 6);
  for (const site of VILLAGE_STRUCTURE_SITES) {
    const sample = sampleTerrain(site.x, site.z);
    assert.ok(
      sample.height > WATER_LEVEL + 0.5,
      `structure ${site.id} at (${site.x}, ${site.z}) must sit safely above water, got ${sample.height}`
    );
    assert.ok(
      sample.streamMask < 0.25,
      `structure ${site.id} must stay clear of river channel, streamMask=${sample.streamMask}`
    );
    for (const lm of WORLD_LANDMARKS) {
      const dist = Math.hypot(site.x - lm.x, site.z - lm.z);
      assert.ok(
        dist > lm.radius + site.colliderRadius + 2,
        `structure ${site.id} overlaps landmark ${lm.id} (dist=${dist})`
      );
    }
  }
});

test('Hero selection catalog has distinct IDs and includes all 6 capeless CC0 options', () => {
  const ids = new Set(HERO_OPTIONS.map((h) => h.id));
  assert.equal(ids.size, HERO_OPTIONS.length);
  assert.ok(
    ids.has('ranger') &&
      ids.has('mage') &&
      ids.has('knight') &&
      ids.has('barbarian') &&
      ids.has('traveler') &&
      ids.has('mascot')
  );
  assert.equal(ids.has('lyra' as never), false);
});
