import test from 'node:test';
import assert from 'node:assert/strict';
import { SurvivalInventory } from './inventory';

test('SurvivalInventory tracks materials, orbs, crafting, smithy upgrades, and chest banking', () => {
  const inv = new SurvivalInventory();
  assert.equal(inv.maxHp, 100);
  assert.equal(inv.maxStamina, 100);

  inv.addResource('wood', 10);
  inv.addResource('thatch', 8);
  inv.addResource('stone', 8);
  inv.addResource('ore', 6);
  inv.addResource('bones', 8);
  inv.awardSunDewOrb();
  inv.awardSunDewOrb();
  inv.awardSunDewOrb();

  assert.equal(inv.materials.crystal, 3);
  assert.equal(inv.maxHp, 115);
  assert.equal(inv.maxStamina, 115);

  const denied = inv.craft('blade_upgrade', false);
  assert.equal(denied.ok, false, 'blade forge requires standing by a Smithy Shed');

  const forged = inv.craft('blade_upgrade', true);
  assert.equal(forged.ok, true);
  assert.equal(inv.bladeTier, 1);
  assert.ok(inv.attackDamageMultiplier > 1.4);

  const charm = inv.craft('sunward_charm', true);
  assert.equal(charm.ok, true);
  assert.equal(inv.hasCharm, true);
  assert.equal(inv.maxHp, 130);
  assert.equal(inv.maxStamina, 140);

  const moved = inv.depositToStash('wood', 2);
  assert.equal(moved, 2);
  assert.equal(inv.materials.wood, 0);
  assert.equal(inv.stash.wood, 2);
  assert.equal(inv.withdrawFromStash('wood', 5), 2);
  assert.equal(inv.materials.wood, 2);
});
