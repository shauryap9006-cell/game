import { PERF_FLAGS } from '../core/perfFlags';
import { SurfaceType, UpdraftZone } from '../core/types';
import {
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  WORLD_UPDRAFTS,
  getBridgeDeckY,
  getPierDeckY,
  getSkyBridgeY,
  getSurfaceFast,
  getTerrainHeight,
  getTerrainNormal,
  getWalkableHeight,
  sampleTerrain,
} from '../utils/noise';
import { clamp, damp, wrapAngle } from '../utils/random';
import { SpatialHash2D } from '../utils/spatialGrid';

const _nearObstacles: CylinderObstacle[] = [];

export interface CylinderObstacle {
  x: number;
  z: number;
  radius: number;
}

export interface ControllerInput {
  moveX: number;
  moveZ: number;
  cameraYaw: number;
  sprint: boolean;
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  crouchHeld: boolean;
  crouchJustPressed: boolean;
}

export interface ControllerState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  grounded: boolean;
  isSprinting: boolean;
  isGliding: boolean;
  isCrouching: boolean;
  isSwimming: boolean;
  inUpdraft: boolean;
  rollTimer: number;
  coyoteTimer: number;
  jumpBufferTimer: number;
  landSquash: number;
  justJumped: boolean;
  justLanded: boolean;
  slopePitch: number;
  slopeRoll: number;
  surface: SurfaceType;
}

/**
 * Pure kinematic capsule hero controller:
 * - Camera-relative smooth acceleration & deceleration
 * - Coyote-time jump (0.11s), jump input buffer (0.12s), variable jump cut
 * - Thermal Wind-Boost when holding Space inside Valley Updraft Zones
 * - Crouch & nimble dodge roll (Right-Click / Alt / C / Ctrl)
 * - Walkable bridges/stepping stones, slope clamping, deep-water limit, and cylinder collision
 */
export class HeroController {
  public readonly state: ControllerState;
  public readonly radius = 0.44;

  public walkSpeed = PERF_FLAGS.feat_anim_locomotion_ik ? 5.2 : 5.4;
  public runSpeed = PERF_FLAGS.feat_anim_locomotion_ik ? 7.2 : 9.4;
  public swimSpeed = PERF_FLAGS.feat_anim_locomotion_ik ? 4.2 : 4.6;
  public swimSprintSpeed = PERF_FLAGS.feat_anim_locomotion_ik ? 5.8 : 6.2;
  public crouchSpeed = PERF_FLAGS.feat_anim_locomotion_ik ? 2.5 : 3.0;
  public glideHorizontalSpeed = 8.2;
  public jumpSpeed = 9.6;
  public gravity = -24.5;
  public glideGravity = -5.4;
  public glideMaxFallSpeed = -3.1;

  private readonly _normal = { x: 0, y: 1, z: 0 };

  constructor(spawnX = 0, spawnZ = 26) {
    const spawnY = getWalkableHeight(spawnX, spawnZ);
    this.state = {
      x: spawnX,
      y: spawnY,
      z: spawnZ,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      grounded: true,
      isSprinting: false,
      isGliding: false,
      isCrouching: false,
      isSwimming: false,
      inUpdraft: false,
      rollTimer: 0,
      coyoteTimer: 0,
      jumpBufferTimer: 0,
      landSquash: 0,
      justJumped: false,
      justLanded: false,
      slopePitch: 0,
      slopeRoll: 0,
      surface: 'dirt',
    };
  }

  public resetToSpawn(spawnX = 0, spawnZ = 26): void {
    const s = this.state;
    s.x = spawnX;
    s.z = spawnZ;
    s.y = getWalkableHeight(spawnX, spawnZ);
    s.vx = 0;
    s.vy = 0;
    s.vz = 0;
    s.yaw = 0;
    s.grounded = true;
    s.isGliding = false;
    s.isCrouching = false;
    s.isSwimming = false;
    s.inUpdraft = false;
    s.rollTimer = 0;
    s.coyoteTimer = 0;
    s.jumpBufferTimer = 0;
    s.landSquash = 0;
  }

  private slideAlongContour(
    x: number,
    z: number,
    nextX: number,
    nextZ: number,
    curGround: number,
    heightFn: (px: number, pz: number) => number,
    rejectUpward: boolean
  ): { x: number; z: number; slid: boolean; upX: number; upZ: number } {
    const gx = heightFn(x + 0.4, z) - heightFn(x - 0.4, z);
    const gz = heightFn(x, z + 0.4) - heightFn(x, z - 0.4);
    const gLen = Math.hypot(gx, gz);
    if (gLen <= 1e-4) {
      return { x, z, slid: false, upX: 0, upZ: 0 };
    }
    const upX = gx / gLen;
    const upZ = gz / gLen;
    const stepX = nextX - x;
    const stepZ = nextZ - z;
    const proj = stepX * upX + stepZ * upZ;
    const blocked = rejectUpward ? proj > 0 : proj < 0;
    if (!blocked) {
      return { x: nextX, z: nextZ, slid: true, upX, upZ };
    }
    return {
      x: x + (stepX - upX * proj),
      z: z + (stepZ - upZ * proj),
      slid: true,
      upX,
      upZ,
    };
  }

  public step(
    dt: number,
    input: ControllerInput,
    obstacles: readonly CylinderObstacle[],
    heightFn: (x: number, z: number) => number = getWalkableHeight,
    updraftZones: readonly UpdraftZone[] = WORLD_UPDRAFTS,
    obstacleGrid?: SpatialHash2D<CylinderObstacle>
  ): ControllerState {
    const s = this.state;
    s.justJumped = false;
    s.justLanded = false;
    s.landSquash = Math.max(0, s.landSquash - dt * 3.5);

    if (s.grounded) {
      s.coyoteTimer = 0.11;
    } else {
      s.coyoteTimer = Math.max(0, s.coyoteTimer - dt);
    }

    if (input.jumpJustPressed) {
      s.jumpBufferTimer = 0.12;
    } else {
      s.jumpBufferTimer = Math.max(0, s.jumpBufferTimer - dt);
    }

    const moveMag = Math.hypot(input.moveX, input.moveZ);
    if (input.crouchJustPressed && s.grounded && s.rollTimer <= 0 && moveMag > 0.2) {
      s.rollTimer = 0.44;
    }
    if (s.rollTimer > 0) {
      s.rollTimer = Math.max(0, s.rollTimer - dt);
    }

    s.isCrouching = s.grounded && input.crouchHeld && s.rollTimer <= 0;
    s.isSprinting = input.sprint && !s.isCrouching && moveMag > 0.1;

    const sinY = Math.sin(input.cameraYaw);
    const cosY = Math.cos(input.cameraYaw);
    let wishX = -sinY * input.moveZ + cosY * input.moveX;
    let wishZ = -cosY * input.moveZ - sinY * input.moveX;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-4) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    if (wishLen > 0.08) {
      const targetYaw = Math.atan2(-wishX, -wishZ);
      const diff = wrapAngle(targetYaw - s.yaw);
      s.yaw = wrapAngle(s.yaw + diff * (1 - Math.exp(-12.5 * dt)));
    }

    const curGround = heightFn(s.x, s.z);
    const swimFloor = WATER_LEVEL - 0.56;
    const curSurface = Math.max(curGround, swimFloor);
    const inSwimDepth = curGround < swimFloor - 0.04 && s.y <= WATER_LEVEL - 0.24;
    s.isSwimming = inSwimDepth;

    let targetSpeed = 0;
    if (s.rollTimer > 0) {
      targetSpeed = this.runSpeed * 1.12;
      wishX = -Math.sin(s.yaw);
      wishZ = -Math.cos(s.yaw);
    } else if (wishLen > 0.05) {
      if (inSwimDepth) {
        targetSpeed = (s.isSprinting ? this.swimSprintSpeed : this.swimSpeed) * clamp(moveMag, 0, 1);
      } else if (s.isGliding) {
        targetSpeed = this.glideHorizontalSpeed;
      } else if (s.isCrouching) {
        targetSpeed = this.crouchSpeed;
      } else {
        targetSpeed = (s.isSprinting ? this.runSpeed : this.walkSpeed) * clamp(moveMag, 0, 1);
      }
    }

    if (!inSwimDepth && curGround < WATER_LEVEL + 0.05 && s.grounded) {
      targetSpeed *= 0.80;
    }

    const accel = inSwimDepth ? 9.5 : s.grounded ? (targetSpeed > 0.1 ? 14.0 : 12.0) : s.isGliding ? 4.2 : 5.5;
    s.vx = damp(s.vx, wishX * targetSpeed, accel, dt);
    s.vz = damp(s.vz, wishZ * targetSpeed, accel, dt);

    if (s.jumpBufferTimer > 0 && (s.coyoteTimer > 0 || inSwimDepth)) {
      s.vy = inSwimDepth ? this.jumpSpeed * 0.90 : this.jumpSpeed;
      s.grounded = false;
      s.isSwimming = false;
      s.coyoteTimer = 0;
      s.jumpBufferTimer = 0;
      s.justJumped = true;
      s.rollTimer = 0;
    }

    if (!input.jumpHeld && s.vy > 3.2) {
      s.vy *= Math.pow(0.48, dt * 15);
    }

    if (s.grounded || inSwimDepth || !input.jumpHeld) {
      s.isGliding = false;
    }

    // Wind Updraft Thermal boost while soaring or holding Jump inside a vortex (no cape needed)
    s.inUpdraft = false;
    let activeLift = 0;
    for (let i = 0; i < updraftZones.length; i++) {
      const u = updraftZones[i];
      if (Math.hypot(s.x - u.x, s.z - u.z) <= u.radius && s.y >= curGround - 0.5 && s.y <= curGround + u.height) {
        s.inUpdraft = true;
        activeLift = Math.max(activeLift, u.liftAccel);
      }
    }
    if (s.inUpdraft && (!s.grounded || input.jumpHeld)) {
      if (s.grounded) {
        s.vy = Math.max(s.vy, 7.6);
        s.grounded = false;
      }
      s.isGliding = true;
      s.vy = Math.min(11.5, s.vy + activeLift * dt);
    } else if (inSwimDepth && s.vy < 0) {
      // Soft water splash cushioning & buoyant float support
      s.vy = damp(s.vy, 0, 12.0, dt);
    } else if (!s.grounded) {
      const g = s.isGliding ? this.glideGravity : this.gravity;
      s.vy += g * dt;
      if (s.isGliding && s.vy < this.glideMaxFallSpeed) {
        s.vy = damp(s.vy, this.glideMaxFallSpeed, 10, dt);
      }
    }

    let nextX = s.x + s.vx * dt;
    let nextZ = s.z + s.vz * dt;

    // Evaluate movement slope on the effective walkable/swim surface (never freeze inside water basins)
    const effectiveHeightFn = (px: number, pz: number) => Math.max(heightFn(px, pz), swimFloor);
    const nextSurface = effectiveHeightFn(nextX, nextZ);

    // Steep-slope tangential slide: glide along cliff/ridge contours instead of freezing movement
    const rise = nextSurface - curSurface;
    const stepDist = Math.hypot(nextX - s.x, nextZ - s.z);
    const slopeLimit = curGround < WATER_LEVEL + 0.1 && nextSurface < WATER_LEVEL + 0.4 ? 2.15 : 1.25;
    if ((s.grounded || inSwimDepth) && stepDist > 1e-4 && rise / stepDist > slopeLimit) {
      const res = this.slideAlongContour(s.x, s.z, nextX, nextZ, curSurface, effectiveHeightFn, true);
      const slideDist = Math.hypot(res.x - s.x, res.z - s.z);
      const slideRise = res.slid ? effectiveHeightFn(res.x, res.z) - curSurface : Infinity;
      if (res.slid && (slideDist < 1e-5 || slideRise / slideDist <= slopeLimit)) {
        nextX = res.x;
        nextZ = res.z;
        const vn = s.vx * res.upX + s.vz * res.upZ;
        if (vn > 0) {
          s.vx -= res.upX * vn;
          s.vz -= res.upZ * vn;
        }
      } else {
        nextX = s.x;
        nextZ = s.z;
        s.vx *= 0.3;
        s.vz *= 0.3;
      }
    }

    const activeObs =
      PERF_FLAGS.opt_height_spatial_worker && obstacleGrid
        ? obstacleGrid.queryRadius(nextX, nextZ, this.radius + 8, _nearObstacles)
        : obstacles;

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < activeObs.length; i++) {
        const ob = activeObs[i];
        const dx = nextX - ob.x;
        const dz = nextZ - ob.z;
        const minD = this.radius + ob.radius;
        const dSq = dx * dx + dz * dz;
        if (dSq < minD * minD) {
          const d = Math.sqrt(dSq);
          if (d > 1e-5) {
            const push = minD - d;
            const nx = dx / d;
            const nz = dz / d;
            nextX += nx * push;
            nextZ += nz * push;
            const vn = s.vx * nx + s.vz * nz;
            if (vn < 0) {
              s.vx -= vn * nx;
              s.vz -= vn * nz;
            }
          }
        }
      }
    }

    const radFromCenter = Math.hypot(nextX, nextZ);
    const maxR = PLAYABLE_RADIUS - 8;
    if (radFromCenter > maxR) {
      const inv = maxR / radFromCenter;
      nextX *= inv;
      nextZ *= inv;
    }

    s.x = nextX;
    s.z = nextZ;

    const rawFloorY = heightFn(s.x, s.z);
    const floorY = Math.max(rawFloorY, swimFloor);
    const wasGrounded = s.grounded;
    s.y += s.vy * dt;

    if (rawFloorY < swimFloor - 0.04 && s.y < swimFloor - 0.02) {
      // Gentle buoyancy lifts hero up to waist/chest-deep swim surface
      s.y = Math.min(swimFloor, s.y + dt * 6.8);
      s.vy = Math.max(0, s.vy);
      s.grounded = true;
      s.isGliding = false;
      s.isSwimming = true;
    } else if (s.y <= floorY + (wasGrounded && s.vy <= 0 ? 0.32 : 0.02)) {
      if (!wasGrounded && s.vy < -3.5) {
        s.justLanded = true;
        s.landSquash = clamp(-s.vy / 16.0, 0.2, 1.0);
      }
      s.y = floorY;
      s.vy = 0;
      s.grounded = true;
      s.isGliding = false;
      s.isSwimming = rawFloorY < swimFloor - 0.04;
    } else {
      s.grounded = false;
      s.isSwimming = false;
    }

    const n = getTerrainNormal(s.x, s.z, this._normal, heightFn);
    const fwdX = -Math.sin(s.yaw);
    const fwdZ = -Math.cos(s.yaw);
    const rightX = Math.cos(s.yaw);
    const rightZ = -Math.sin(s.yaw);
    s.slopePitch = clamp(n.x * fwdX + n.z * fwdZ, -0.45, 0.45);
    s.slopeRoll = clamp(n.x * rightX + n.z * rightZ, -0.45, 0.45);

    // Report stone/wood surface cleanly on bridges, piers, and sky-bridges
    const onDeck = PERF_FLAGS.opt_height_spatial_worker
      ? getBridgeDeckY(s.x, s.z) > rawFloorY + 0.05 ||
        getPierDeckY(s.x, s.z) > rawFloorY + 0.05 ||
        getSkyBridgeY(s.x, s.z) > rawFloorY + 0.05
      : getBridgeDeckY(s.x, s.z) > getTerrainHeight(s.x, s.z) + 0.05 ||
        getPierDeckY(s.x, s.z) > getTerrainHeight(s.x, s.z) + 0.05 ||
        getSkyBridgeY(s.x, s.z) > getTerrainHeight(s.x, s.z) + 0.05;
    if (onDeck) {
      s.surface = 'stone';
    } else if (s.isSwimming) {
      s.surface = 'water';
    } else {
      s.surface = PERF_FLAGS.opt_height_spatial_worker ? getSurfaceFast(s.x, s.z) : sampleTerrain(s.x, s.z).surface;
    }

    return s;
  }
}
