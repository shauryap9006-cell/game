import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createInkOutlineMaterial, createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { getTerrainHeight, getTerrainNormal } from '../utils/noise';
import {
  createChiseledRockGeometry,
  createPleatedLatheGeometry,
  createTaperedTubeGeometry,
  createWeldedOutlineGeometry,
} from '../world/sharedMesh';

/**
 * Physics Engine Choice: `cannon-es`
 * Justification: Pure ES-module TypeScript/JavaScript rigid-body engine with zero WASM
 * bootstrap latency, full offline compatibility after `npm install`, clean SAPBroadphase
 * performance, and deterministic fixed-timestep dynamics for pushable props (pumpkins,
 * wooden barrels, mossy stones, and rolling timber logs) interacting with the hero capsule
 * and terrain slopes.
 */

export interface PushableProp {
  kind: 'pumpkin' | 'barrel' | 'crate' | 'stone' | 'log';
  body: CANNON.Body;
  mesh: THREE.Group;
  radius: number;
}

export class ForestPhysicsWorld {
  public readonly world: CANNON.World;
  public readonly group = new THREE.Group();
  public readonly props: PushableProp[] = [];
  private readonly heroBody: CANNON.Body;
  private readonly propMaterial: CANNON.Material;
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly _normal = { x: 0, y: 1, z: 0 };

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    this.world = new CANNON.World();
    this.world.gravity.set(0, -18.5, 0);
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;

    this.propMaterial = new CANNON.Material('prop');
    const heroMaterial = new CANNON.Material('hero');

    this.world.addContactMaterial(
      new CANNON.ContactMaterial(this.propMaterial, this.propMaterial, {
        friction: 0.45,
        restitution: 0.25,
      })
    );
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(heroMaterial, this.propMaterial, {
        friction: 0.22,
        restitution: 0.35,
      })
    );

    // Kinematic hero collision sphere synced every fixed tick so the hero can bump & roll props
    this.heroBody = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      material: heroMaterial,
      shape: new CANNON.Sphere(0.58),
    });
    this.world.addBody(this.heroBody);

    this.spawnPushableProps(shared, brushes);
    scene.add(this.group);
  }

  private spawnPushableProps(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const pumpkinMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xe86c25,
      accentColor: 0xf7a236,
      brushMap: brushes.impastoMap,
      brushScale: 1.4,
      rimStrength: 0.42,
    });
    const stemMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x3b6334,
      accentColor: 0x628c45,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.5,
      rimStrength: 0.25,
    });
    const barrelWoodMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x7d5030,
      accentColor: 0xa67144,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.1,
      rimStrength: 0.30,
    });
    const ironBandMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x353b4a,
      accentColor: 0x636c82,
      brushMap: brushes.impastoMap,
      brushScale: 1.6,
      rimStrength: 0.45,
    });
    const stoneMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x7a8194,
      accentColor: 0x527a57,
      brushMap: brushes.barkSmearMap,
      brushScale: 1.0,
      rimStrength: 0.30,
    });
    const outlineMat = createInkOutlineMaterial(shared, 0.025, 0x241a2b);

    this.disposables.push(pumpkinMat, stemMat, barrelWoodMat, ironBandMat, stoneMat, outlineMat);

    // 10-lobed ribbed heirloom pumpkin + curved tendril stem
    const pumpkinGeo = new THREE.SphereGeometry(0.46, 28, 18);
    const pPos = pumpkinGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pPos.count; i++) {
      const x = pPos.getX(i);
      const y = pPos.getY(i);
      const z = pPos.getZ(i);
      const theta = Math.atan2(z, x);
      const yNorm = y / 0.46;
      const equatorial = Math.sqrt(Math.max(0, 1 - yNorm * yNorm));
      const rib = 1.0 - 0.085 * Math.pow(Math.abs(Math.cos(theta * 5.0)), 1.6) * equatorial;
      const poleIndent = 1.0 - Math.pow(Math.abs(yNorm), 3.0) * 0.16;
      pPos.setXYZ(i, x * rib * 1.12, y * poleIndent * 0.84, z * rib * 1.12);
    }
    pumpkinGeo.computeVertexNormals();
    const pumpkinOutlineGeo = createWeldedOutlineGeometry(pumpkinGeo);

    const stemGeo = createTaperedTubeGeometry(
      [
        new THREE.Vector3(0, -0.06, 0),
        new THREE.Vector3(0.02, 0.06, -0.01),
        new THREE.Vector3(0.08, 0.16, 0.04),
      ],
      8,
      8,
      (t) => THREE.MathUtils.lerp(0.085, 0.036, t),
      1.0
    );

    // Bulged 24-seg coopered oak barrel with inset lids & triple-hoop bevel
    const barrelGeo = createPleatedLatheGeometry(
      [
        new THREE.Vector2(0.0, -0.45),
        new THREE.Vector2(0.34, -0.45),
        new THREE.Vector2(0.36, -0.48),
        new THREE.Vector2(0.40, -0.46),
        new THREE.Vector2(0.47, -0.18),
        new THREE.Vector2(0.495, 0.0),
        new THREE.Vector2(0.47, 0.18),
        new THREE.Vector2(0.40, 0.46),
        new THREE.Vector2(0.36, 0.48),
        new THREE.Vector2(0.34, 0.45),
        new THREE.Vector2(0.0, 0.45),
      ],
      24,
      0.008,
      14
    );
    const bandGeo = new THREE.TorusGeometry(0.455, 0.032, 8, 24);
    bandGeo.rotateX(Math.PI * 0.5);

    const stoneGeo = createChiseledRockGeometry(2, 4.8, 0.78);
    stoneGeo.scale(0.44, 0.44, 0.44);

    // Framed wooden cargo crate with corner posts & diagonal braces
    const crateParts: THREE.BufferGeometry[] = [new THREE.BoxGeometry(0.76, 0.76, 0.76)];
    for (const sx of [-0.39, 0.39]) {
      for (const sz of [-0.39, 0.39]) {
        const post = new THREE.BoxGeometry(0.11, 0.88, 0.11);
        post.translate(sx, 0, sz);
        crateParts.push(post);
      }
    }
    for (const sy of [-0.39, 0.39]) {
      const barX1 = new THREE.BoxGeometry(0.88, 0.10, 0.10);
      barX1.translate(0, sy, 0.39);
      const barX2 = new THREE.BoxGeometry(0.88, 0.10, 0.10);
      barX2.translate(0, sy, -0.39);
      const barZ1 = new THREE.BoxGeometry(0.10, 0.10, 0.88);
      barZ1.translate(0.39, sy, 0);
      const barZ2 = new THREE.BoxGeometry(0.10, 0.10, 0.88);
      barZ2.translate(-0.39, sy, 0);
      crateParts.push(barX1, barX2, barZ1, barZ2);
    }
    const crateGeo = mergeGeometries(crateParts, false)!;
    for (const cp of crateParts) cp.dispose();
    crateGeo.computeVertexNormals();
    const crateOutlineGeo = createWeldedOutlineGeometry(crateGeo);

    const logGeo = createTaperedTubeGeometry(
      [
        new THREE.Vector3(-0.68, 0, 0),
        new THREE.Vector3(-0.22, 0.015, 0.01),
        new THREE.Vector3(0.24, -0.01, 0),
        new THREE.Vector3(0.68, 0, 0),
      ],
      10,
      14,
      (t, theta) => THREE.MathUtils.lerp(0.26, 0.23, t) * (1 + 0.03 * Math.sin(theta * 8)),
      2.0
    );

    this.disposables.push(
      pumpkinGeo,
      pumpkinOutlineGeo,
      stemGeo,
      barrelGeo,
      bandGeo,
      stoneGeo,
      crateGeo,
      crateOutlineGeo,
      logGeo
    );

    // Rich curated interactive prop vignettes across ALL biomes & trail landmarks (not only Spawn!)
    const placements: Array<{ kind: PushableProp['kind']; x: number; z: number }> = [
      // Opening Spawn Trailhead
      { kind: 'pumpkin', x: 3.4, z: 21.5 },
      { kind: 'pumpkin', x: 4.5, z: 20.6 },
      { kind: 'barrel', x: -3.6, z: 18.2 },
      { kind: 'stone', x: -2.4, z: 12.0 },
      { kind: 'log', x: 4.8, z: 14.5 },

      // Cozy Hollow Log & Amber Maple Grove Trail (34..74, 20..52)
      { kind: 'pumpkin', x: 29.5, z: 22.8 },
      { kind: 'pumpkin', x: 31.2, z: 21.2 },
      { kind: 'crate', x: 32.8, z: 27.6 },
      { kind: 'barrel', x: 37.5, z: 26.8 },
      { kind: 'barrel', x: 38.6, z: 25.5 },
      { kind: 'log', x: 31.0, z: 26.2 },
      { kind: 'barrel', x: 76.5, z: 36.0 },
      { kind: 'crate', x: 78.2, z: 37.5 },
      { kind: 'pumpkin', x: 75.2, z: 42.5 },
      { kind: 'pumpkin', x: 40.5, z: 19.8 },

      // Sunken Stone Arch (-42, -12), Waterfall Overlook (30, -34) & Elder Tree
      { kind: 'stone', x: -38.5, z: -9.5 },
      { kind: 'stone', x: -45.2, z: -15.0 },
      { kind: 'barrel', x: 7.5, z: -16.5 },
      { kind: 'pumpkin', x: -7.5, z: -19.2 },
      { kind: 'crate', x: 28.4, z: -31.8 },
      { kind: 'barrel', x: 31.5, z: -35.8 },

      // Luminous Mushroom Grove & North Emerald Trail
      { kind: 'stone', x: -42.5, z: -59.5 },
      { kind: 'log', x: -49.2, z: -61.8 },
      { kind: 'crate', x: 11.2, z: -166.5 },
      { kind: 'barrel', x: 16.5, z: -172.0 },

      // Lavender Trail Rest (-108, 108) & Cottage Garden (-210, 175)
      { kind: 'crate', x: -105.5, z: 105.2 },
      { kind: 'barrel', x: -110.2, z: 110.8 },
      { kind: 'barrel', x: -204.2, z: 179.5 },
      { kind: 'pumpkin', x: -206.0, z: 178.0 },
      { kind: 'pumpkin', x: -214.5, z: 181.2 },
      { kind: 'crate', x: -202.8, z: 176.2 },

      // Sakura Mirror Lake Approach & Pier (122..182, 92..145)
      { kind: 'barrel', x: 119.5, z: 89.5 },
      { kind: 'crate', x: 124.2, z: 94.0 },
      { kind: 'barrel', x: 176.5, z: 141.5 },
      { kind: 'crate', x: 174.8, z: 147.8 },

      // Highland Windmill (20, -285) & Megalith Sky-Bridge Trail (-145, -135)
      { kind: 'barrel', x: 16.5, z: -279.0 },
      { kind: 'crate', x: 32.0, z: -273.5 },
      { kind: 'stone', x: 24.5, z: -280.2 },
      { kind: 'crate', x: -142.2, z: -132.4 },
      { kind: 'barrel', x: -147.5, z: -137.0 },
    ];

    for (const p of placements) {
      const y = getTerrainHeight(p.x, p.z);
      const grp = new THREE.Group();
      let radius = 0.46;
      let mass = 6;
      let shape: CANNON.Shape = new CANNON.Sphere(radius);

      if (p.kind === 'pumpkin') {
        const bodyMesh = new THREE.Mesh(pumpkinGeo, pumpkinMat);
        bodyMesh.castShadow = true;
        const stem = new THREE.Mesh(stemGeo, stemMat);
        stem.position.y = 0.34;
        grp.add(bodyMesh, stem);
        radius = 0.44;
        mass = 4.5;
        shape = new CANNON.Sphere(radius);
      } else if (p.kind === 'barrel') {
        const bMesh = new THREE.Mesh(barrelGeo, barrelWoodMat);
        bMesh.castShadow = true;
        const bandT = new THREE.Mesh(bandGeo, ironBandMat);
        bandT.position.y = 0.26;
        const bandB = new THREE.Mesh(bandGeo, ironBandMat);
        bandB.position.y = -0.26;
        grp.add(bMesh, bandT, bandB);
        radius = 0.50;
        mass = 8.5;
        shape = new CANNON.Cylinder(0.44, 0.44, 0.96, 8);
      } else if (p.kind === 'crate') {
        const cMesh = new THREE.Mesh(crateGeo, barrelWoodMat);
        cMesh.castShadow = true;
        grp.add(cMesh);
        radius = 0.44;
        mass = 7.5;
        shape = new CANNON.Box(new CANNON.Vec3(0.43, 0.43, 0.43));
      } else if (p.kind === 'stone') {
        const sMesh = new THREE.Mesh(stoneGeo, stoneMat);
        sMesh.castShadow = true;
        grp.add(sMesh);
        radius = 0.40;
        mass = 9.0;
        shape = new CANNON.Sphere(radius);
      } else {
        const lMesh = new THREE.Mesh(logGeo, barrelWoodMat);
        lMesh.castShadow = true;
        grp.add(lMesh);
        radius = 0.28;
        mass = 6.5;
        shape = new CANNON.Box(new CANNON.Vec3(0.68, 0.26, 0.26));
      }

      const body = new CANNON.Body({
        mass,
        material: this.propMaterial,
        shape,
        linearDamping: 0.34,
        angularDamping: 0.42,
      });
      body.position.set(p.x, y + radius + 0.08, p.z);
      this.world.addBody(body);

      grp.position.set(p.x, y + radius + 0.08, p.z);
      this.group.add(grp);
      this.props.push({ kind: p.kind, body, mesh: grp, radius });
    }
  }

  public addStaticCylinder(x: number, y: number, z: number, radius: number, height: number): void {
    // Only register static tree/rock bodies in cannon-es near active pushable prop clearings
    let nearProp = false;
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i].body.position;
      const dx = p.x - x;
      const dz = p.z - z;
      if (dx * dx + dz * dz < 14 * 14) {
        nearProp = true;
        break;
      }
    }
    if (!nearProp) return;

    const body = new CANNON.Body({
      mass: 0,
      shape: new CANNON.Cylinder(radius, radius, height, 6),
    });
    body.position.set(x, y + height * 0.5, z);
    this.world.addBody(body);
  }

  /** Shared analytical ground + slope physics resolver for any dynamic `cannon-es` body. */
  public resolveTerrainContact(b: CANNON.Body, radius: number, dt: number): void {
    const floorY = getTerrainHeight(b.position.x, b.position.z) + radius;
    if (b.position.y < floorY) {
      b.position.y = floorY;
      if (b.velocity.y < 0) {
        b.velocity.y = -b.velocity.y * 0.22;
        if (Math.abs(b.velocity.y) < 0.35) b.velocity.y = 0;
      }
      const n = getTerrainNormal(b.position.x, b.position.z, this._normal);
      b.velocity.x += n.x * 5.0 * dt;
      b.velocity.z += n.z * 5.0 * dt;
      b.velocity.x *= 0.96;
      b.velocity.z *= 0.96;
    }
  }

  public addDynamicBody(shape: CANNON.Shape, mass: number, x: number, y: number, z: number): CANNON.Body {
    const body = new CANNON.Body({
      mass,
      material: this.propMaterial,
      shape,
      linearDamping: 0.32,
      angularDamping: 0.42,
    });
    body.position.set(x, y, z);
    this.world.addBody(body);
    return body;
  }

  public removeBody(body: CANNON.Body): void {
    this.world.removeBody(body);
  }

  /**
   * Advances `cannon-es` by one fixed timestep, applies continuous analytical terrain floor
   * contact to pushable props (faster and smoother than a giant trimesh), and syncs meshes.
   */
  public step(
    dt: number,
    heroX: number,
    heroY: number,
    heroZ: number,
    heroVx: number,
    heroVz: number
  ): void {
    this.heroBody.position.set(heroX, heroY + 0.65, heroZ);
    this.heroBody.velocity.set(heroVx, 0, heroVz);

    // Wake nearby props and apply gentle impulse when hero bumps into them
    for (let i = 0; i < this.props.length; i++) {
      const pr = this.props[i];
      const dx = pr.body.position.x - heroX;
      const dz = pr.body.position.z - heroZ;
      const dSq = dx * dx + dz * dz;
      const touchR = pr.radius + 0.65;
      if (dSq < touchR * touchR && Math.abs(pr.body.position.y - (heroY + 0.55)) < 1.25) {
        pr.body.wakeUp();
        const d = Math.max(0.05, Math.sqrt(dSq));
        const pushSpeed = Math.max(2.2, Math.hypot(heroVx, heroVz) * 0.85);
        pr.body.velocity.x += (dx / d) * pushSpeed * dt * 16;
        pr.body.velocity.z += (dz / d) * pushSpeed * dt * 16;
        pr.body.velocity.y = Math.max(pr.body.velocity.y, 0.85);
      }
    }

    this.world.step(dt);

    // Enforce smooth terrain ground surface + slope sliding on every active pushable prop
    for (let i = 0; i < this.props.length; i++) {
      const pr = this.props[i];
      const b = pr.body;
      if (PERF_FLAGS.opt_height_spatial_worker && b.sleepState === CANNON.Body.SLEEPING) {
        continue;
      }
      this.resolveTerrainContact(b, pr.radius, dt);

      pr.mesh.position.set(b.position.x, b.position.y, b.position.z);
      pr.mesh.quaternion.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
    }
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
