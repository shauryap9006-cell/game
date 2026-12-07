import * as THREE from 'three';
import { getTerrainHeight } from '../utils/noise';
import { clamp, damp } from '../utils/random';
import { SpatialHash2D } from '../utils/spatialGrid';
import { PERF_FLAGS } from './perfFlags';
import { TreeCollider } from './types';

const _nearCameraTrees: TreeCollider[] = [];

const _desiredPos = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();

/**
 * Collision-aware smooth third-person orbit camera with:
 * - Cinematic spline flyover over the forest on the Title screen
 * - Exponential damping, sprint FOV kick, subtle walk sway
 * - Terrain & tree trunk pull-in so the camera never clips into hillsides or trunks
 * - Photo Mode free-fly camera with unlocked framing
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public yaw = 0; // 0 looks toward -Z (straight from spawn toward the Great Elder Tree!)
  public pitch = 0.24;
  public targetDistance = 6.8;
  private currentDistance = 6.8;
  private currentFov = 54;
  private walkBobPhase = 0;
  private impulseAmp = 0;
  private impulsePhase = 0;

  // Smooth title flyover timer
  private flyoverTime = 0;

  // Photo mode free-fly state
  public photoPos = new THREE.Vector3();
  public photoYaw = 0;
  public photoPitch = 0.12;
  public photoFov = 52;

  private readonly smoothedTarget = new THREE.Vector3(0, 4, 26);
  private readonly smoothedPos = new THREE.Vector3(0, 6.2, 33);

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(54, aspect, 0.15, 1050);
    this.camera.position.set(0, 14, 48);
  }

  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Snap behind the hero immediately when transitioning from Title -> Playing
   * so the player opens on a clear unobstructed vista toward The Great Elder Tree.
   */
  public snapToHero(heroPos: THREE.Vector3, facingYaw = 0): void {
    this.yaw = facingYaw;
    this.pitch = 0.22;
    this.targetDistance = 6.6;
    this.currentDistance = 6.6;
    this.currentFov = 54;
    this.camera.fov = 54;
    this.camera.updateProjectionMatrix();

    this.smoothedTarget.set(heroPos.x, heroPos.y + 1.55, heroPos.z);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    this.smoothedPos.set(
      this.smoothedTarget.x + Math.sin(this.yaw) * cosP * this.currentDistance,
      this.smoothedTarget.y + sinP * this.currentDistance,
      this.smoothedTarget.z + Math.cos(this.yaw) * cosP * this.currentDistance
    );
    const minGroundY = getTerrainHeight(this.smoothedPos.x, this.smoothedPos.z) + 0.85;
    if (this.smoothedPos.y < minGroundY) this.smoothedPos.y = minGroundY;

    this.camera.position.copy(this.smoothedPos);
    if (this.impulseAmp > 0.002) {
      this.camera.position.y += Math.sin(this.impulsePhase) * this.impulseAmp;
      this.camera.position.x += Math.cos(this.impulsePhase * 0.7) * this.impulseAmp * 0.55;
    }
    this.camera.lookAt(this.smoothedTarget);
  }

  /**
   * Title-screen live world camera tour gliding smoothly above the sunlit meadow,
   * framing Lyra on the winding path, The Great Elder Tree, waterfall, and colourful canopy.
   */
  public updateTitleFlyover(dt: number, heroPos: THREE.Vector3): void {
    this.flyoverTime += dt;
    const t = this.flyoverTime * 0.11;

    // Gentle wide arc sweeping around the sunlit spawn meadow & Elder Tree vista
    const orbitAngle = -0.35 + Math.sin(t) * 0.65;
    const radius = 24 + Math.cos(t * 1.4) * 5;
    const cx = Math.sin(orbitAngle) * radius;
    const cz = 14 + Math.cos(orbitAngle) * radius;
    const groundY = getTerrainHeight(cx, cz);
    const cy = Math.max(groundY + 5.8, 9.2 + Math.sin(t * 1.7) * 1.8);

    _desiredPos.set(cx, cy, cz);
    _targetPos.set(
      heroPos.x * 0.45,
      heroPos.y + 4.8 + Math.sin(t * 0.9) * 0.8,
      heroPos.z * 0.2 - 14.0
    );

    this.camera.position.lerp(_desiredPos, 1 - Math.exp(-2.8 * dt));
    this.smoothedTarget.lerp(_targetPos, 1 - Math.exp(-2.8 * dt));
    this.camera.lookAt(this.smoothedTarget);

    if (Math.abs(this.camera.fov - 50) > 0.1) {
      this.camera.fov = damp(this.camera.fov, 50, 4, dt);
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Third-person collision-aware gameplay camera.
   */
  public updateGameplay(
    dt: number,
    heroPos: THREE.Vector3,
    heroSpeed: number,
    isSprinting: boolean,
    isGliding: boolean,
    lookDeltaX: number,
    lookDeltaY: number,
    zoomDelta: number,
    trees: readonly TreeCollider[],
    treeGrid?: SpatialHash2D<TreeCollider>
  ): void {
    const sens = 0.0026;
    this.yaw -= lookDeltaX * sens;
    const minPitch = PERF_FLAGS.feat_water_wetness_underwater ? -0.44 : -0.18;
    this.pitch = clamp(this.pitch + lookDeltaY * sens, minPitch, 1.15);

    if (zoomDelta !== 0) {
      this.targetDistance = clamp(this.targetDistance + zoomDelta * 0.65, 3.6, 13.5);
    }
    this.impulseAmp = damp(this.impulseAmp, 0, 18.0, dt);
    this.impulsePhase += dt * 42.0;

    // Gentle camera walk sway when moving on the ground
    const speedNorm = clamp(heroSpeed / 8.0, 0, 1);
    if (speedNorm > 0.05 && !isGliding) {
      this.walkBobPhase += dt * (6.2 + speedNorm * 4.5);
    }
    const bobY = Math.sin(this.walkBobPhase) * 0.045 * speedNorm;
    const bobX = Math.cos(this.walkBobPhase * 0.5) * 0.03 * speedNorm;

    _targetPos.set(heroPos.x + bobX, heroPos.y + 1.58 + bobY, heroPos.z);
    const followLambda = 12.0;
    this.smoothedTarget.set(
      damp(this.smoothedTarget.x, _targetPos.x, followLambda, dt),
      damp(this.smoothedTarget.y, _targetPos.y, followLambda, dt),
      damp(this.smoothedTarget.z, _targetPos.z, followLambda, dt)
    );

    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    _rayDir.set(Math.sin(this.yaw) * cosP, sinP, Math.cos(this.yaw) * cosP).normalize();

    // Check terrain and nearby tree trunk clearance along the camera arm
    let allowedDist = this.targetDistance;
    const groundClear = PERF_FLAGS.feat_water_wetness_underwater ? 0.45 : 0.65;

    // 1. Sample 6 points along the camera ray for terrain clearance
    for (let s = 1; s <= 6; s++) {
      const d = (this.targetDistance * s) / 6;
      const sx = this.smoothedTarget.x + _rayDir.x * d;
      const sy = this.smoothedTarget.y + _rayDir.y * d;
      const sz = this.smoothedTarget.z + _rayDir.z * d;
      const terrainY = getTerrainHeight(sx, sz) + groundClear;
      if (sy < terrainY) {
        allowedDist = Math.min(allowedDist, Math.max(2.6, d - 0.5));
        break;
      }
    }

    // 2. Pull camera in if a large tree trunk sits between hero and camera
    const treeCandidates =
      PERF_FLAGS.opt_height_spatial_worker && treeGrid
        ? treeGrid.queryRadius(this.smoothedTarget.x, this.smoothedTarget.z, allowedDist + 4, _nearCameraTrees)
        : trees;
    for (let i = 0; i < treeCandidates.length; i++) {
      const tr = treeCandidates[i];
      const dx = tr.x - this.smoothedTarget.x;
      const dz = tr.z - this.smoothedTarget.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > allowedDist * allowedDist + 4) continue;

      const proj = dx * _rayDir.x + dz * _rayDir.z;
      if (proj > 0.6 && proj < allowedDist) {
        const perpSq = distSq - proj * proj;
        const padR = tr.radius + 0.55;
        if (perpSq < padR * padR) {
          allowedDist = Math.min(allowedDist, Math.max(2.6, proj - padR));
        }
      }
    }

    // Pull in briskly when blocked, ease out gently when clear
    const distLambda = allowedDist < this.currentDistance ? 16.0 : 5.5;
    this.currentDistance = damp(this.currentDistance, allowedDist, distLambda, dt);

    _desiredPos.copy(this.smoothedTarget).addScaledVector(_rayDir, this.currentDistance);
    const floorOffset = PERF_FLAGS.feat_water_wetness_underwater ? 0.45 : 0.68;
    const groundFloor = getTerrainHeight(_desiredPos.x, _desiredPos.z) + floorOffset;
    if (_desiredPos.y < groundFloor) {
      _desiredPos.y = groundFloor;
    }

    this.smoothedPos.set(
      damp(this.smoothedPos.x, _desiredPos.x, 14.0, dt),
      damp(this.smoothedPos.y, _desiredPos.y, 14.0, dt),
      damp(this.smoothedPos.z, _desiredPos.z, 14.0, dt)
    );

    this.camera.position.copy(this.smoothedPos);
    if (this.impulseAmp > 0.002) {
      this.camera.position.y += Math.sin(this.impulsePhase) * this.impulseAmp;
      this.camera.position.x += Math.cos(this.impulsePhase * 0.7) * this.impulseAmp * 0.55;
    }
    this.camera.lookAt(this.smoothedTarget);

    // Subtle FOV widening when sprinting or gliding for exhilarating sense of speed
    const desiredFov = isGliding ? 63 : isSprinting && speedNorm > 0.35 ? 60.5 : 54;
    if (Math.abs(this.currentFov - desiredFov) > 0.05) {
      this.currentFov = damp(this.currentFov, desiredFov, 5.5, dt);
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  public addImpulse(strength = 0.12): void {
    this.impulseAmp = Math.min(0.28, this.impulseAmp + strength);
  }

  public enterPhotoMode(): void {
    this.photoPos.copy(this.camera.position);
    this.camera.getWorldDirection(_forward);
    this.photoYaw = Math.atan2(-_forward.x, -_forward.z);
    this.photoPitch = Math.asin(clamp(_forward.y, -0.95, 0.95));
    this.photoFov = this.camera.fov;
  }

  public setPhotoPose(
    camX: number,
    camY: number,
    camZ: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    relativeToTerrain = false
  ): void {
    const camGround = getTerrainHeight(camX, camZ);
    const minPhotoClear = PERF_FLAGS.feat_water_wetness_underwater ? 0.25 : 0.4;
    const resolvedCamY = relativeToTerrain ? camGround + camY : camY;
    const resolvedTargetY = relativeToTerrain ? getTerrainHeight(targetX, targetZ) + targetY : targetY;
    this.photoPos.set(camX, Math.max(resolvedCamY, camGround + minPhotoClear), camZ);
    const dx = targetX - this.photoPos.x;
    const dy = resolvedTargetY - this.photoPos.y;
    const dz = targetZ - this.photoPos.z;
    this.photoYaw = Math.atan2(-dx, -dz);
    this.photoPitch = clamp(Math.atan2(dy, Math.max(0.001, Math.hypot(dx, dz))), -1.35, 1.35);
    this.camera.position.copy(this.photoPos);
    this.camera.lookAt(targetX, resolvedTargetY, targetZ);
  }

  public updatePhotoMode(
    dt: number,
    moveX: number,
    moveZ: number,
    moveY: number,
    lookDeltaX: number,
    lookDeltaY: number,
    sprint: boolean
  ): void {
    this.photoYaw -= lookDeltaX * 0.003;
    this.photoPitch = clamp(this.photoPitch - lookDeltaY * 0.003, -1.35, 1.35);

    const speed = sprint ? 22 : 10;
    const cosP = Math.cos(this.photoPitch);
    _forward.set(-Math.sin(this.photoYaw) * cosP, Math.sin(this.photoPitch), -Math.cos(this.photoYaw) * cosP);
    _right.set(Math.cos(this.photoYaw), 0, -Math.sin(this.photoYaw));

    this.photoPos.addScaledVector(_forward, moveZ * speed * dt);
    this.photoPos.addScaledVector(_right, moveX * speed * dt);
    this.photoPos.y += moveY * speed * dt;

    const minFloor = getTerrainHeight(this.photoPos.x, this.photoPos.z) + (PERF_FLAGS.feat_water_wetness_underwater ? 0.25 : 0.4);
    if (this.photoPos.y < minFloor) this.photoPos.y = minFloor;

    this.camera.position.copy(this.photoPos);
    _targetPos.copy(this.photoPos).add(_forward);
    this.camera.lookAt(_targetPos);

    if (Math.abs(this.camera.fov - this.photoFov) > 0.05) {
      this.camera.fov = this.photoFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
