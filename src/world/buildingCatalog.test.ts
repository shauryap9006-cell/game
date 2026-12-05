import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLUEPRINT_CATALOG,
  PlacedStructureRecord,
  createSnapSocketsForKind,
  validateBuildingPlacement,
} from './buildingCatalog';

test('Building placement blocks water basins/landmarks and accepts flat open meadow clearing', () => {
  const valid = validateBuildingPlacement('cottage', -8, 42, 0, [], []);
  assert.equal(valid.valid, true, `expected flat clearing to allow building, got reason=${valid.reason}`);

  // Whispering Pond center (40, -18) is underwater
  const wet = validateBuildingPlacement('campfire', 40, -18, 0, [], []);
  assert.equal(wet.valid, false);

  // Too close to Elder Tree landmark (0, -26)
  const nearElder = validateBuildingPlacement('cottage', 0, -24, 0, [], []);
  assert.equal(nearElder.valid, false);
});

test('Fence placement snaps onto neighboring fence snap socket cleanly', () => {
  const first: PlacedStructureRecord = {
    id: 'bld_1',
    kind: 'fence',
    name: 'Timber Fence',
    x: -10,
    y: 2,
    z: 40,
    yaw: 0,
    stage: 1,
    maxStage: 1,
    colliderRadius: BLUEPRINT_CATALOG.fence.colliderRadius,
    sanctuaryRadius: 0,
    snapSockets: createSnapSocketsForKind('fence', BLUEPRINT_CATALOG.fence.colliderRadius),
  };

  // Place second fence within snap radius of socket at (-10 + 2.4, 40)
  const snapped = validateBuildingPlacement('fence', -7.2, 40.3, 0.9, [first], []);
  assert.equal(snapped.valid, true);
  assert.equal(snapped.snappedSocketOwnerId, 'bld_1');
  assert.ok(Math.abs(snapped.x - (-7.6)) < 0.05 && Math.abs(snapped.z - 40) < 0.05);
  assert.equal(snapped.yaw, 0);
});
