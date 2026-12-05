import test from 'node:test';
import assert from 'node:assert/strict';
import { SurvivalInventory } from '../core/inventory';
import { MONUMENT_MISSIONS, MissionManager } from './missions';
import { isDawnBurnWindow, isNightSpawnWindow } from './monsters';

test('Night spawn and dawn burn windows match 19:30-05:30 night schedule', () => {
  assert.equal(isNightSpawnWindow(11.0), false);
  assert.equal(isNightSpawnWindow(19.6), true);
  assert.equal(isNightSpawnWindow(2.5), true);
  assert.equal(isDawnBurnWindow(6.2), true);
  assert.equal(isDawnBurnWindow(20.0), false);
});

test('Open-order Missions 1-4 unlock Finale Mission 5 and preserve paid offerings on wave defeat', () => {
  const mgr = new MissionManager();
  const inv = new SurvivalInventory();
  inv.addResource('wood', 30);
  inv.addResource('stone', 30);
  inv.addResource('thatch', 20);
  inv.addResource('crystal', 10);

  // Finale should be blocked before completing missions 1-4
  const earlyFinale = mgr.interactWithMission(-245, -210, inv, () => {});
  assert.equal(earlyFinale.handled, true);
  assert.match(earlyFinale.message, /Complete all 4 other Monument Missions/);

  // Complete Amberleaf (20, 42) and Hollow Shelter (-210, 175)
  const m1 = mgr.interactWithMission(20, 42, inv, () => {});
  assert.ok(m1.completedMission && m1.completedMission.id === 'amberleaf_timber');
  assert.equal(inv.chopBonus, true);

  const m2 = mgr.interactWithMission(-210, 175, inv, () => {});
  assert.ok(m2.completedMission && m2.completedMission.id === 'hollow_shelter');
  assert.equal(inv.staminaMissionBonus, true);

  // Trigger Sunstone Temple wave (costs 10 stone + 2 crystal), then simulate defeat before finishing wave
  let waveCount = 0;
  const m3Start = mgr.interactWithMission(118, -68, inv, () => {
    waveCount++;
  });
  assert.equal(waveCount, 1);
  assert.match(m3Start.message, /Defeat 4 guardians/);
  const crystalsAfterOffer = inv.materials.crystal;

  // Simulate defeat -> reset wave without re-charging crystal!
  mgr.resetActiveWavesOnDefeat();
  const m3Retry = mgr.interactWithMission(118, -68, inv, () => {
    waveCount++;
  });
  assert.equal(waveCount, 2);
  assert.equal(inv.materials.crystal, crystalsAfterOffer, 'offered altar crystals must not be charged twice');
  assert.ok(m3Retry.handled);

  // Clear Sunstone wave (4 kills)
  let swapped = false;
  for (let i = 0; i < 4; i++) {
    mgr.onWaveMonsterDefeated('purify_sunstone', inv, () => {
      swapped = true;
    });
  }
  assert.equal(swapped, true);

  // Clear Mossgate Pack (5 kills)
  mgr.interactWithMission(96, 158, inv, () => {});
  const mossDef = MONUMENT_MISSIONS.find((m) => m.id === 'clear_mossgate')!;
  const mossCount = mossDef.waveSpecs!.reduce((s, e) => s + e.count, 0);
  for (let i = 0; i < mossCount; i++) {
    mgr.onWaveMonsterDefeated('clear_mossgate', inv);
  }
  assert.equal(mgr.isFinaleUnlocked(), true);
});
