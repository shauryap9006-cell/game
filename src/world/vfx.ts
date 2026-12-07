import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { BrushTextureSet } from '../textures/brushAtlas';
import { WATER_LEVEL, WORLD_UPDRAFTS, getTerrainHeight } from '../utils/noise';
import { SeededRandom } from '../utils/random';
import { DisposableBag } from './sharedMesh';

interface MagicSpark {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  scale: number;
  color: THREE.Color;
}

interface ShockRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  life: number;
  maxScale: number;
}

interface WindRibbon {
  active: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  age: number;
  life: number;
  scale: number;
}

const _dummy = new THREE.Object3D();
const _tmpCol = new THREE.Color();

/**
 * Pooled painterly VFX system bringing responsive magic, nature & kinetic polish to Verdantia:
 * 1. Glowing Magic Spark Bursts (orb pickups, landmark discoveries, tree shakes, campfire embers)
 * 2. Expanding Shockwave & Water-Splash Rings (Sun-Dew bursts & shallow wading ripples)
 * 3. Wind-Boost / Sprint Aerodynamic Wind Ribbons trailing behind the hero
 * 4. Helical Wind-Petal Wisps spiraling inside all 6 Wind Updraft Thermals
 */
export class WorldVfxSystem {
  public readonly group = new THREE.Group();
  private readonly bag = new DisposableBag();
  private readonly rng = new SeededRandom(73737);

  // Magic sparks & campfire embers pool
  private readonly sparks: MagicSpark[] = [];
  private readonly sparkInst: THREE.InstancedMesh;
  private sparkCursor = 0;

  // Expanding shockwave / splash rings
  private readonly rings: ShockRing[] = [];
  private ringCursor = 0;

  // Glide / sprint wind ribbons
  private readonly ribbons: WindRibbon[] = [];
  private readonly ribbonInst: THREE.InstancedMesh;
  private ribbonCursor = 0;
  private ribbonTimer = 0;

  // Swirling updraft wind wisps
  private readonly updraftWisps: THREE.InstancedMesh;
  private readonly wispMeta: Array<{ zx: number; zz: number; baseY: number; height: number; rad: number; phase: number; speed: number }> = [];

  // Campfire emitter coords
  private readonly campfireSpots: readonly THREE.Vector3[];
  private emberTimer = 0;
  private readonly sparkParked = new Uint8Array(96);
  private readonly ribbonParked = new Uint8Array(28);

  constructor(scene: THREE.Scene, brushes: BrushTextureSet, campfireSpots: readonly THREE.Vector3[]) {
    this.campfireSpots = campfireSpots;

    // 1. Pooled glowing diamond/paint magic sparks
    const sparkGeo = this.bag.add(new THREE.OctahedronGeometry(0.11, 0));
    const sparkMat = this.bag.add(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const sparkCount = 96;
    this.sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, sparkCount);
    this.sparkInst.frustumCulled = false;
    this.sparkInst.renderOrder = 6;
    for (let i = 0; i < sparkCount; i++) {
      this.sparks.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.8,
        scale: 1,
        color: new THREE.Color(0xffe066),
      });
      this.sparkInst.setColorAt(i, _tmpCol.setHex(0xffe066));
    }
    this.group.add(this.sparkInst);

    // 2. Pooled horizontal shockwave / water ripple rings
    const ringGeo = this.bag.add(new THREE.RingGeometry(0.68, 1.0, 28));
    ringGeo.rotateX(-Math.PI * 0.5);
    for (let i = 0; i < 8; i++) {
      const mat = this.bag.add(
        new THREE.MeshBasicMaterial({
          color: 0xffe478,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
        })
      );
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.group.add(mesh);
      this.rings.push({ mesh, mat, active: false, age: 0, life: 0.85, maxScale: 4.5 });
    }

    // 3. Glide & fast sprint wind-wake ribbons trailing off shoulders
    const ribbonGeo = this.bag.add(new THREE.PlaneGeometry(0.16, 1.45));
    ribbonGeo.rotateX(Math.PI * 0.5);
    const ribbonMat = this.bag.add(
      new THREE.MeshBasicMaterial({
        map: brushes.softParticleMap,
        color: 0xe6fbff,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    const ribbonCount = 28;
    this.ribbonInst = new THREE.InstancedMesh(ribbonGeo, ribbonMat, ribbonCount);
    this.ribbonInst.frustumCulled = false;
    this.ribbonInst.renderOrder = 5;
    for (let i = 0; i < ribbonCount; i++) {
      this.ribbons.push({ active: false, x: 0, y: -999, z: 0, yaw: 0, pitch: 0, age: 0, life: 0.42, scale: 1 });
    }
    this.group.add(this.ribbonInst);

    // 4. Helical painted wisps spiraling inside all 6 Wind Updraft Thermals
    const wispGeo = this.bag.add(new THREE.PlaneGeometry(0.28, 1.25));
    const wispMat = this.bag.add(
      new THREE.MeshBasicMaterial({
        map: brushes.softParticleMap,
        color: 0xaefcf2,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    const perZone = 6;
    const wispCount = WORLD_UPDRAFTS.length * perZone;
    this.updraftWisps = new THREE.InstancedMesh(wispGeo, wispMat, wispCount);
    this.updraftWisps.frustumCulled = false;
    this.updraftWisps.renderOrder = 5;
    for (let u = 0; u < WORLD_UPDRAFTS.length; u++) {
      const z = WORLD_UPDRAFTS[u];
      const baseY = getTerrainHeight(z.x, z.z);
      for (let k = 0; k < perZone; k++) {
        this.wispMeta.push({
          zx: z.x,
          zz: z.z,
          baseY,
          height: z.height,
          rad: z.radius * 0.72,
          phase: (k / perZone + u * 0.19) % 1,
          speed: 0.42 + (k % 3) * 0.14,
        });
      }
    }
    this.group.add(this.updraftWisps);

    scene.add(this.group);
  }

  public spawnMagicBurst(x: number, y: number, z: number, colorHex = 0xffe478, count = 20, ringScale = 4.2): void {
    this.spawnRing(x, y + 0.15, z, colorHex, ringScale, 0.85);
    for (let i = 0; i < count; i++) {
      const sp = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % this.sparks.length;
      const ang = this.rng.range(0, Math.PI * 2);
      const spd = this.rng.range(1.6, 5.2);
      sp.active = true;
      sp.x = x + this.rng.range(-0.35, 0.35);
      sp.y = y + this.rng.range(0.1, 0.6);
      sp.z = z + this.rng.range(-0.35, 0.35);
      sp.vx = Math.cos(ang) * spd;
      sp.vy = this.rng.range(2.2, 6.2);
      sp.vz = Math.sin(ang) * spd;
      sp.age = 0;
      sp.life = this.rng.range(0.55, 1.15);
      sp.scale = this.rng.range(0.8, 1.75);
      sp.color.setHex(i % 3 === 0 ? 0x7ef5e4 : colorHex);
    }
  }

  public spawnWaterRipple(x: number, z: number): void {
    this.spawnRing(x, WATER_LEVEL + 0.045, z, 0xd8f8ff, 2.4, 0.65);
    this.spawnMagicBurst(x, WATER_LEVEL + 0.12, z, 0xeefbff, 5, 1.5);
  }

  private spawnRing(x: number, y: number, z: number, colorHex: number, maxScale: number, life: number): void {
    const r = this.rings[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % this.rings.length;
    r.active = true;
    r.age = 0;
    r.life = life;
    r.maxScale = maxScale;
    r.mesh.position.set(x, y, z);
    r.mesh.scale.setScalar(0.25);
    r.mesh.visible = true;
    r.mat.color.setHex(colorHex);
    r.mat.opacity = 0.88;
  }

  private spawnWindRibbon(x: number, y: number, z: number, yaw: number, pitch: number): void {
    const rb = this.ribbons[this.ribbonCursor];
    this.ribbonCursor = (this.ribbonCursor + 1) % this.ribbons.length;
    rb.active = true;
    rb.x = x;
    rb.y = y;
    rb.z = z;
    rb.yaw = yaw;
    rb.pitch = pitch;
    rb.age = 0;
    rb.life = 0.36;
    rb.scale = this.rng.range(0.85, 1.35);
  }

  public update(
    dt: number,
    time: number,
    heroPos: THREE.Vector3,
    heroVel: THREE.Vector3,
    heroYaw: number,
    isGliding: boolean,
    inUpdraft: boolean,
    isSprinting: boolean
  ): void {
    // 1. Continuous aerodynamic wind ribbons while Cape Gliding, soaring in updrafts, or sprinting fast
    const horizSpeed = Math.hypot(heroVel.x, heroVel.z);
    if (isGliding || inUpdraft || (isSprinting && horizSpeed > 7.2)) {
      this.ribbonTimer += dt;
      const interval = isGliding || inUpdraft ? 0.045 : 0.09;
      if (this.ribbonTimer >= interval) {
        this.ribbonTimer = 0;
        const side = this.ribbonCursor % 2 === 0 ? -0.34 : 0.34;
        const cosY = Math.cos(heroYaw);
        const sinY = Math.sin(heroYaw);
        this.spawnWindRibbon(
          heroPos.x + cosY * side + sinY * 0.35,
          heroPos.y + 1.05 + this.rng.range(-0.15, 0.25),
          heroPos.z - sinY * side + cosY * 0.35,
          heroYaw,
          isGliding ? -0.18 : 0.0
        );
      }
    }

    // 2. Rising warm glowing campfire sparks
    this.emberTimer += dt;
    if (this.emberTimer >= 0.14 && this.campfireSpots.length > 0) {
      this.emberTimer = 0;
      for (let c = 0; c < this.campfireSpots.length; c++) {
        const spot = this.campfireSpots[c];
        if (spot.distanceToSquared(heroPos) > 160 * 160) continue;
        const sp = this.sparks[this.sparkCursor];
        this.sparkCursor = (this.sparkCursor + 1) % this.sparks.length;
        sp.active = true;
        sp.x = spot.x + this.rng.range(-0.28, 0.28);
        sp.y = spot.y + 0.1;
        sp.z = spot.z + this.rng.range(-0.28, 0.28);
        sp.vx = this.rng.range(-0.4, 0.4);
        sp.vy = this.rng.range(1.6, 3.2);
        sp.vz = this.rng.range(-0.4, 0.4);
        sp.age = 0;
        sp.life = this.rng.range(0.9, 1.65);
        sp.scale = this.rng.range(0.55, 1.0);
        sp.color.setHex(this.rng.next() < 0.5 ? 0xff9436 : 0xffdf70);
      }
    }

    // Step sparks
    const useDirty = PERF_FLAGS.opt_dirty_uploads_anim_warmup;
    let sparkColorDirty = false;
    let minSparkDirty = this.sparks.length;
    let maxSparkDirty = -1;
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      if (!sp.active) {
        if (!useDirty || this.sparkParked[i] === 0) {
          _dummy.position.set(0, -999, 0);
          _dummy.scale.setScalar(0.001);
          _dummy.updateMatrix();
          this.sparkInst.setMatrixAt(i, _dummy.matrix);
          this.sparkParked[i] = 1;
          if (i < minSparkDirty) minSparkDirty = i;
          if (i > maxSparkDirty) maxSparkDirty = i;
        }
        continue;
      }
      this.sparkParked[i] = 0;
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.active = false;
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.sparkInst.setMatrixAt(i, _dummy.matrix);
        this.sparkParked[i] = 1;
        if (i < minSparkDirty) minSparkDirty = i;
        if (i > maxSparkDirty) maxSparkDirty = i;
        continue;
      }
      const t = sp.age / sp.life;
      sp.vy -= 4.2 * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.vx *= 0.96;
      sp.vz *= 0.96;

      _dummy.position.set(sp.x, sp.y, sp.z);
      _dummy.rotation.set(time * 4 + i, time * 5, 0);
      _dummy.scale.setScalar(sp.scale * (1 - t * 0.85));
      _dummy.updateMatrix();
      this.sparkInst.setMatrixAt(i, _dummy.matrix);
      this.sparkInst.setColorAt(i, sp.color);
      sparkColorDirty = true;
      if (i < minSparkDirty) minSparkDirty = i;
      if (i > maxSparkDirty) maxSparkDirty = i;
    }
    if (maxSparkDirty >= minSparkDirty) {
      if (useDirty) {
        this.sparkInst.instanceMatrix.clearUpdateRanges();
        this.sparkInst.instanceMatrix.addUpdateRange(minSparkDirty * 16, (maxSparkDirty - minSparkDirty + 1) * 16);
      }
      this.sparkInst.instanceMatrix.needsUpdate = true;
    }
    if (sparkColorDirty && this.sparkInst.instanceColor) this.sparkInst.instanceColor.needsUpdate = true;

    // Step rings
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (!r.active) continue;
      r.age += dt;
      if (r.age >= r.life) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const t = r.age / r.life;
      const ease = 1 - Math.pow(1 - t, 2.2);
      r.mesh.scale.setScalar(0.35 + ease * r.maxScale);
      r.mat.opacity = (1 - t) * 0.82;
    }

    // Step wind ribbons
    let minRibDirty = this.ribbons.length;
    let maxRibDirty = -1;
    for (let i = 0; i < this.ribbons.length; i++) {
      const rb = this.ribbons[i];
      if (!rb.active) {
        if (!useDirty || this.ribbonParked[i] === 0) {
          _dummy.position.set(0, -999, 0);
          _dummy.scale.setScalar(0.001);
          _dummy.updateMatrix();
          this.ribbonInst.setMatrixAt(i, _dummy.matrix);
          this.ribbonParked[i] = 1;
          if (i < minRibDirty) minRibDirty = i;
          if (i > maxRibDirty) maxRibDirty = i;
        }
        continue;
      }
      this.ribbonParked[i] = 0;
      rb.age += dt;
      if (rb.age >= rb.life) {
        rb.active = false;
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.ribbonInst.setMatrixAt(i, _dummy.matrix);
        this.ribbonParked[i] = 1;
        if (i < minRibDirty) minRibDirty = i;
        if (i > maxRibDirty) maxRibDirty = i;
        continue;
      }
      const t = rb.age / rb.life;
      _dummy.position.set(rb.x, rb.y + t * 0.22, rb.z);
      _dummy.rotation.set(rb.pitch, rb.yaw, 0);
      _dummy.scale.set(1 - t * 0.65, rb.scale * (1.2 - t * 0.5), 1 - t * 0.65);
      _dummy.updateMatrix();
      this.ribbonInst.setMatrixAt(i, _dummy.matrix);
      if (i < minRibDirty) minRibDirty = i;
      if (i > maxRibDirty) maxRibDirty = i;
    }
    if (maxRibDirty >= minRibDirty) {
      if (useDirty) {
        this.ribbonInst.instanceMatrix.clearUpdateRanges();
        this.ribbonInst.instanceMatrix.addUpdateRange(minRibDirty * 16, (maxRibDirty - minRibDirty + 1) * 16);
      }
      this.ribbonInst.instanceMatrix.needsUpdate = true;
    }

    // Step helical updraft wisps
    for (let i = 0; i < this.wispMeta.length; i++) {
      const w = this.wispMeta[i];
      const cycle = (time * w.speed + w.phase) % 1;
      const ang = cycle * Math.PI * 6.0 + w.phase * Math.PI * 2;
      const r = w.rad * (0.55 + Math.sin(cycle * Math.PI) * 0.55);
      const wx = w.zx + Math.cos(ang) * r;
      const wz = w.zz + Math.sin(ang) * r;
      const wy = w.baseY + 0.8 + cycle * w.height;
      const fade = Math.sin(cycle * Math.PI);

      _dummy.position.set(wx, wy, wz);
      _dummy.rotation.set(0.28, -ang, 0.25);
      _dummy.scale.set(0.75 * fade, (0.8 + fade * 0.8), 0.75 * fade);
      _dummy.updateMatrix();
      this.updraftWisps.setMatrixAt(i, _dummy.matrix);
    }
    this.updraftWisps.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.bag.dispose();
  }
}
