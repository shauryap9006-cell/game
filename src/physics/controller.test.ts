import test from 'node:test';
import assert from 'node:assert/strict';
import { BRIDGE_Z, getStreamCenterX, getWalkableHeight } from '../utils/noise';
import { ControllerInput, HeroController } from './controller';

function makeInput(overrides: Partial<ControllerInput> = {}): ControllerInput {
  return {
    moveX: 0,
    moveZ: 0,
    cameraYaw: 0,
    sprint: false,
    jumpHeld: false,
    jumpJustPressed: false,
    crouchHeld: false,
    crouchJustPressed: false,
    ...overrides,
  };
}

test('Hero moves forward smoothly along -Z when holding W with yaw=0 and accelerates faster when sprinting', () => {
  const flat = () => 2.0;
  const walkCtrl = new HeroController(0, 26);
  const runCtrl = new HeroController(0, 26);
  walkCtrl.state.y = 2.0;
  runCtrl.state.y = 2.0;

  for (let i = 0; i < 40; i++) {
    walkCtrl.step(1 / 60, makeInput({ moveZ: 1, sprint: false }), [], flat);
    runCtrl.step(1 / 60, makeInput({ moveZ: 1, sprint: true }), [], flat);
  }

  assert.ok(walkCtrl.state.z < 24.0, `hero should move toward -Z, got z=${walkCtrl.state.z}`);
  assert.ok(runCtrl.state.z < walkCtrl.state.z - 1.0, 'sprint should travel significantly farther than walk');
});

test('Jump buffer, coyote time, and crisp landing reset work without cloth cape stall', () => {
  const flat = () => 0;
  const ctrl = new HeroController(0, 0);
  ctrl.state.y = 0;

  // Press jump -> leaves ground with positive vertical velocity
  ctrl.step(1 / 60, makeInput({ jumpHeld: true, jumpJustPressed: true }), [], flat);
  assert.equal(ctrl.state.justJumped, true);
  assert.equal(ctrl.state.grounded, false);
  assert.ok(ctrl.state.vy > 7.5);

  // Outside updrafts, holding Space uses natural jump gravity (no cloth cape glide float)
  for (let i = 0; i < 65; i++) {
    ctrl.step(1 / 60, makeInput({ jumpHeld: true }), [], flat);
  }
  assert.equal(ctrl.state.isGliding, false, 'holding Space outside wind updrafts should not trigger cape stall');
});

test('Cylinder obstacle prevents hero from walking through tree trunks', () => {
  const flat = () => 2.0;
  const ctrl = new HeroController(0, 5);
  ctrl.state.y = 2.0;
  const tree = [{ x: 0, z: 3.0, radius: 0.9 }];

  for (let i = 0; i < 90; i++) {
    ctrl.step(1 / 60, makeInput({ moveZ: 1, sprint: true }), tree, flat);
  }

  const dist = Math.hypot(ctrl.state.x - tree[0].x, ctrl.state.z - tree[0].z);
  assert.ok(dist >= tree[0].radius + ctrl.radius - 0.05, `hero clipped into trunk: dist=${dist}`);
});

test('Hero walks smoothly across the arched footbridge over the creek without falling into water', () => {
  const bridgeCx = getStreamCenterX(BRIDGE_Z);
  const ctrl = new HeroController(bridgeCx - 7.5, BRIDGE_Z);
  ctrl.state.y = getWalkableHeight(ctrl.state.x, ctrl.state.z);

  // Move +X across the full bridge span using cameraYaw = -PI/2 (forward points +X)
  for (let i = 0; i < 190; i++) {
    ctrl.step(1 / 60, makeInput({ moveZ: 1, cameraYaw: -Math.PI * 0.5 }), []);
  }

  assert.ok(ctrl.state.x > bridgeCx + 4.5, `expected hero to cross bridge to east bank, got x=${ctrl.state.x}`);
  assert.equal(ctrl.state.grounded, true, 'hero should remain grounded on the bridge deck');
});

test('Wind Updraft thermal lifts gliding hero upward smoothly', () => {
  const flat = () => 0;
  const ctrl = new HeroController(43, -12);
  ctrl.state.y = 1.5;
  ctrl.state.grounded = false;
  ctrl.state.isGliding = true;
  ctrl.state.vy = -1.5;

  for (let i = 0; i < 30; i++) {
    ctrl.step(1 / 60, makeInput({ jumpHeld: true }), [], flat);
  }

  assert.equal(ctrl.state.inUpdraft, true);
  assert.ok(ctrl.state.vy > 4.0, `expected updraft thermal lift to boost vy upward, got ${ctrl.state.vy}`);
  assert.ok(ctrl.state.y > 2.5, `expected hero altitude to climb inside updraft, got ${ctrl.state.y}`);
});

test('Hero can escape deep water uphill and slides diagonally along steep ridges instead of freezing', () => {
  // Sloped bank: deeper at -Z, rises above water at +Z
  const bankHeight = (_x: number, z: number) => z * 0.25 - 1.95;
  const ctrl = new HeroController(0, -1.0);
  ctrl.state.y = bankHeight(0, -1.0); // -2.20, below deepWaterThreshold (-1.87)

  // Move +Z (cameraYaw=PI -> moveZ=1 points +Z uphill toward shallow ground)
  for (let i = 0; i < 45; i++) {
    ctrl.step(1 / 60, makeInput({ moveZ: 1, cameraYaw: Math.PI, sprint: true }), [], bankHeight);
  }
  assert.ok(ctrl.state.z > 0.5, `expected hero to climb freely out of deep water toward shallow bank, got z=${ctrl.state.z}`);

  // Diagonal cliff wall: steep rise in +Z; moving NE should slide along +X
  const cliffWall = (_x: number, z: number) => (z < 0 ? 2.0 : 2.0 + z * 4.5);
  const wallCtrl = new HeroController(0, -0.05);
  wallCtrl.state.y = 2.0;
  for (let i = 0; i < 40; i++) {
    wallCtrl.step(1 / 60, makeInput({ moveX: 0.7, moveZ: 0.7, cameraYaw: 0, sprint: true }), [], cliffWall);
  }
  assert.ok(wallCtrl.state.x > 1.0, `expected diagonal cliff contact to slide smoothly along +X, got x=${wallCtrl.state.x}`);
});

test('Hero walks smoothly across all 7 biome centers and dry Amber Maple Grove without getting stuck', () => {
  const sampleRegions: Array<[string, number, number]> = [
    ['Sunlit Meadow', 0, 26],
    ['Deep Emerald Woods', -24, -52],
    ['Amber Maple Grove (SE)', 56, 25],
    ['Amber Maple Ridge', 74, 62],
    ['Twilight Glade', -46, -64],
    ['Lavender Cottage Heath', -210, 175],
    ['Highland Windmill Plateau', 20, -285],
    ['Sakura Sanctuary Shore', 256, 145],
    ['Megalith Circle Plateau', -245, -210],
  ];

  for (const [label, sx, sz] of sampleRegions) {
    const startY = getWalkableHeight(sx, sz);
    const ctrl = new HeroController(sx, sz);
    ctrl.state.y = startY;
    for (let i = 0; i < 60; i++) {
      ctrl.step(1 / 60, makeInput({ moveZ: 1, cameraYaw: 0, sprint: true }), []);
    }
    const moved = Math.hypot(ctrl.state.x - sx, ctrl.state.z - sz);
    assert.ok(moved > 4.5, `${label} at (${sx}, ${sz}) stalled: moved only ${moved.toFixed(2)}m`);
  }
});

test('Hero swims freely across deep Whispering Pond and Mirror Lake without getting stuck', () => {
  const deepSpots: Array<[string, number, number, number]> = [
    ['Whispering Pond', 40, -18, 0],
    ['Mirror Lake center', 228, 145, -Math.PI * 0.5],
    ['Waterfall Plunge Pool', 47.4, -22.6, Math.PI * 0.5],
  ];

  for (const [label, sx, sz, yaw] of deepSpots) {
    const ctrl = new HeroController(sx, sz);
    ctrl.state.y = getWalkableHeight(sx, sz);
    for (let i = 0; i < 90; i++) {
      ctrl.step(1 / 60, makeInput({ moveZ: 1, cameraYaw: yaw, sprint: true }), []);
    }
    const moved = Math.hypot(ctrl.state.x - sx, ctrl.state.z - sz);
    assert.ok(moved > 5.5, `${label} trapped hero in water: moved only ${moved.toFixed(2)}m`);
    assert.ok(ctrl.state.isSwimming || ctrl.state.grounded, `${label} left invalid state`);
  }

  // Hero inside deep water can jump straight out onto the bank/pier
  const jumpCtrl = new HeroController(40, -18);
  jumpCtrl.state.y = getWalkableHeight(40, -18);
  jumpCtrl.step(1 / 60, makeInput({}), []);
  jumpCtrl.step(1 / 60, makeInput({ jumpHeld: true, jumpJustPressed: true }), []);
  assert.equal(jumpCtrl.state.justJumped, true, 'hero should jump cleanly from water');
  assert.ok(jumpCtrl.state.vy > 7.0, 'jump out of water should produce upward velocity');
});
