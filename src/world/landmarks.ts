import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PERF_FLAGS } from '../core/perfFlags';
import { SmartSeatAnchor, TreeCollider } from '../core/types';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import {
  SKY_BRIDGE_A,
  SKY_BRIDGE_B,
  SKY_BRIDGE_BASE_Y,
  WORLD_UPDRAFTS,
  getTerrainHeight,
  getWalkableHeight,
} from '../utils/noise';
import { SeededRandom } from '../utils/random';
import { consolidateStaticMeshesByMaterial } from './batchUtils';
import {
  CanopyClusterSpec,
  DisposableBag,
  addPaintedMesh,
  createBarkCreviceTubeGeometry,
  createCanopyCloudInstancedMesh,
  createCarvedCorbelGeometry,
  createChamferedBeamGeometry,
  createChiseledRockGeometry,
  createCurvedPagodaRoofGeometry,
  createFlutedColumnGeometry,
  createFoliageMaterial,
  createLanternHousingGeometry,
  createPleatedLatheGeometry,
  createRiverstoneStackGeometry,
  createSculptedStoneBlock,
  createShingledRoofSlopeGeometry,
  createTaperedTubeGeometry,
  createVoussoirBlockGeometry,
} from './sharedMesh';
import { VillageStructuresManager } from './villageStructures';

export interface StaticCylinderCollider {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
}

export interface CollectibleOrb {
  id: number;
  position: THREE.Vector3;
  baseY: number;
  collected: boolean;
  mesh: THREE.Group;
  phase: number;
}

/**
 * Nine hand-crafted landmarks, Sky-Bridge, Wind Updraft Vortices, Trail Waystones,
 * and 24 Sun-Dew Orbs across the expanded 1.2 km Valley of Verdantia.
 */
export class ForestLandmarks {
  public readonly group = new THREE.Group();
  public readonly staticColliders: StaticCylinderCollider[] = [];
  public readonly orbs: CollectibleOrb[] = [];
  public readonly campfirePositions: THREE.Vector3[] = [];
  public readonly smartSeats: SmartSeatAnchor[] = [];
  public readonly elderTreeCollider: TreeCollider;
  private readonly bag = new DisposableBag();
  private readonly vines: THREE.Mesh[] = [];
  private readonly updraftRings: Array<{ mesh: THREE.Mesh; baseY: number; height: number; phase: number }> = [];
  private readonly chimneyPuffs: Array<{ mesh: THREE.Mesh; basePos: THREE.Vector3; phase: number }> = [];
  private readonly campfireFlames: Array<{ mesh: THREE.Mesh; baseY: number; phase: number }> = [];
  private readonly lanternHalos: THREE.Mesh[] = [];
  private readonly staticHaloRefs: Array<{ parent: THREE.Object3D; mesh: THREE.Mesh; scale: number }> = [];
  private staticHaloMat: THREE.ShaderMaterial | null = null;
  private orbCoreInst: THREE.InstancedMesh | null = null;
  private orbRingInst: THREE.InstancedMesh | null = null;
  private orbInnerRingInst: THREE.InstancedMesh | null = null;
  private readonly orbDummy = new THREE.Object3D();
  private readonly orbChildDummy = new THREE.Object3D();
  private readonly orbWorkMat = new THREE.Matrix4();
  private lanternHaloMat: THREE.MeshBasicMaterial | null = null;
  private lanternHaloGeo: THREE.BufferGeometry | null = null;
  private windmillRotor: THREE.Group | null = null;
  public readonly villageStructures: VillageStructuresManager;

  constructor(scene: THREE.Scene, shared: SharedPainterlyUniforms, brushes: BrushTextureSet) {
    this.lanternHaloMat = this.bag.add(
      new THREE.MeshBasicMaterial({
        map: brushes.softParticleMap,
        color: 0xffd278,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      })
    );
    this.lanternHaloGeo = this.bag.add(new THREE.PlaneGeometry(1.75, 1.75));

    this.elderTreeCollider = this.buildGreatElderTree(shared, brushes);
    this.buildRuinedStoneArch(shared, brushes);
    this.buildLuminousMushroomGrove(shared, brushes);
    this.buildFallenHollowLog(shared, brushes);
    this.buildPaintersLavenderCottage(shared, brushes);
    this.buildHighlandWindmill(shared, brushes);
    this.buildSakuraShrinePavilion(shared, brushes);
    this.buildMegalithCircleAndSkyBridge(shared, brushes);
    this.buildWorldArtifacts(shared, brushes);
    this.villageStructures = new VillageStructuresManager(
      this.group,
      this.staticColliders,
      shared,
      brushes,
      this.bag,
      (parent, x, y, z, scale) => this.addLanternHalo(parent, x, y, z, scale, false)
    );
    this.buildWindUpdraftVortices(shared, brushes);
    this.buildTrailWaystones(shared, brushes);
    this.buildCollectibleOrbs(shared, brushes);

    if (PERF_FLAGS.opt_draw_batching_culling) {
      this.consolidateStaticLandmarks(brushes);
    }

    scene.add(this.group);
  }

  private consolidateStaticLandmarks(brushes: BrushTextureSet): void {
    this.group.updateMatrixWorld(true);

    // 1. Consolidate static landmark halos into 1 GPU spherical-billboard InstancedMesh
    if (this.staticHaloRefs.length > 0 && this.lanternHaloGeo) {
      this.staticHaloMat = this.bag.add(
        new THREE.ShaderMaterial({
          uniforms: {
            uMap: { value: brushes.softParticleMap },
            uColor: { value: new THREE.Color(0xffd278) },
            uOpacity: { value: 0.42 },
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() {
              vUv = uv;
              vec3 center = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
              float sc = length(instanceMatrix[0].xyz);
              vec3 zAxis = normalize(cameraPosition - center);
              vec3 upRef = abs(zAxis.y) > 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
              vec3 xAxis = normalize(cross(upRef, zAxis));
              vec3 yAxis = cross(zAxis, xAxis);
              vec3 wp = center + (xAxis * position.x + yAxis * position.y) * sc;
              gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
            }
          `,
          fragmentShader: /* glsl */ `
            uniform sampler2D uMap;
            uniform vec3 uColor;
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
              vec4 tex = texture2D(uMap, vUv);
              gl_FragColor = vec4(uColor * tex.rgb, tex.a * uOpacity);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        })
      );

      const inst = this.bag.add(new THREE.InstancedMesh(this.lanternHaloGeo, this.staticHaloMat, this.staticHaloRefs.length));
      inst.renderOrder = 4;
      inst.frustumCulled = false;
      inst.matrixAutoUpdate = false;
      const wPos = new THREE.Vector3();
      const mat = new THREE.Matrix4();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      for (let i = 0; i < this.staticHaloRefs.length; i++) {
        const ref = this.staticHaloRefs[i];
        ref.mesh.getWorldPosition(wPos);
        scl.setScalar(ref.scale);
        mat.compose(wPos, quat, scl);
        inst.setMatrixAt(i, mat);
        ref.parent.remove(ref.mesh);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.group.add(inst);
    }

    // 2. Merge windmill rotor spars/sails internally while keeping pivot animated
    const emptySkip = new Set<THREE.Object3D>();
    if (this.windmillRotor) {
      consolidateStaticMeshesByMaterial(this.windmillRotor, emptySkip, this.bag, 0);
    }

    // 3. Batch static landmark meshes across 140m spatial cells while keeping dynamic nodes intact
    const skipNodes = new Set<THREE.Object3D>();
    for (const vm of this.villageStructures.getMountNodes()) skipNodes.add(vm);
    if (this.windmillRotor) skipNodes.add(this.windmillRotor);
    for (const v of this.vines) skipNodes.add(v);
    for (const c of this.chimneyPuffs) skipNodes.add(c.mesh);
    for (const u of this.updraftRings) skipNodes.add(u.mesh);
    for (const f of this.campfireFlames) skipNodes.add(f.mesh);
    for (const o of this.orbs) skipNodes.add(o.mesh);
    for (const h of this.lanternHalos) skipNodes.add(h);
    consolidateStaticMeshesByMaterial(this.group, skipNodes, this.bag, 140);
    this.group.matrixAutoUpdate = false;
  }

  private addLanternHalo(parent: THREE.Object3D, x: number, y: number, z: number, scale = 1.0, isStatic = true): void {
    if (!this.lanternHaloMat || !this.lanternHaloGeo) return;
    const m = new THREE.Mesh(this.lanternHaloGeo, this.lanternHaloMat);
    m.position.set(x, y, z);
    m.scale.setScalar(scale);
    m.renderOrder = 4;
    parent.add(m);
    if (isStatic && PERF_FLAGS.opt_draw_batching_culling) {
      this.staticHaloRefs.push({ parent, mesh: m, scale });
    } else {
      this.lanternHalos.push(m);
    }
  }

  private buildGreatElderTree(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): TreeCollider {
    const x = 0;
    const z = -26;
    const baseY = getTerrainHeight(x, z);
    const elderGroup = new THREE.Group();
    elderGroup.position.set(x, baseY, z);

    const rng = new SeededRandom(7701);
    const barkMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x6b5042,
        accentColor: 0x456e4d,
        brushMap: brushes.barkSmearMap,
        brushScale: 0.28,
        rimStrength: 0.36,
      })
    );
    const vineMat = this.bag.add(
      createPainterlySurfaceMaterial(shared, {
        baseColor: 0x4ca662,
        accentColor: 0x8de8b8,
        emissiveColor: 0x62f5cc,
        emissiveStrength: 0.22,
        nightEmissiveBoost: 3.4,
        brushMap: brushes.impastoMap,
        brushScale: 0.6,
        rimStrength: 0.45,
      })
    );

    const t0 = new THREE.Vector3(0, -1.2, 0);
    const t1 = new THREE.Vector3(0.45, 5.2, -0.35);
    const t2 = new THREE.Vector3(-0.35, 11.4, 0.42);
    const t3 = new THREE.Vector3(0.12, 17.8, 0.0);

    const mainTrunkGeo = createTaperedTubeGeometry(
      [t0, t1, t2, t3],
      34,
      24,
      (t, theta) => {
        const taper = THREE.MathUtils.lerp(3.15, 1.05, Math.pow(t, 0.78));
        const buttressFlare = Math.pow(Math.max(0, 1 - t * 2.2), 2.0) * 0.85 * (0.58 + 0.42 * Math.sin(theta * 7));
        const barkFluting = 1.0 + 0.085 * Math.sin(theta * 7 + t * 5.8) + 0.032 * Math.cos(theta * 14 - t * 9.0);
        return taper * barkFluting + buttressFlare;
      },
      4.5
    );
    addPaintedMesh(elderGroup, mainTrunkGeo, barkMat, this.bag);

    // Anchoring sinuous primary root buttresses & secondary gnarled surface root tendrils
    for (let r = 0; r < 10; r++) {
      const ang = (r / 10) * Math.PI * 2 + rng.range(-0.18, 0.18);
      const twistAng = ang + (r % 2 === 0 ? 0.14 : -0.14);
      const rStart = new THREE.Vector3(Math.cos(ang) * 1.45, 3.85, Math.sin(ang) * 1.45);
      const rMid = new THREE.Vector3(Math.cos(twistAng) * 3.95, 1.42, Math.sin(twistAng) * 3.95);
      const rEnd = new THREE.Vector3(Math.cos(ang) * 7.85, -1.25, Math.sin(ang) * 7.85);
      const rootGeo = createBarkCreviceTubeGeometry([rStart, rMid, rEnd], 18, 12, (t) => THREE.MathUtils.lerp(1.14, 0.18, t), 0.08, 5, 2.2, 2.8);
      addPaintedMesh(elderGroup, rootGeo, barkMat, this.bag);

      if (r % 2 === 0) {
        const subAng = ang + 0.34;
        const sStart = rMid.clone().lerp(rEnd, 0.25);
        const sEnd = new THREE.Vector3(Math.cos(subAng) * 6.9, -1.05, Math.sin(subAng) * 6.9);
        const subRoot = createTaperedTubeGeometry([sStart, sStart.clone().lerp(sEnd, 0.5).add(new THREE.Vector3(0, 0.28, 0)), sEnd], 10, 8, (t) => THREE.MathUtils.lerp(0.42, 0.10, t), 1.6);
        addPaintedMesh(elderGroup, subRoot, barkMat, this.bag);
      }
    }

    // Carved mossy spirit hollow alcove & glowing sanctuary lantern tucked into front trunk
    const hollowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x2c201b, accentColor: 0x45352b, brushMap: brushes.barkSmearMap, brushScale: 0.7, rimStrength: 0.15 }));
    const spiritGlowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe482, accentColor: 0xfff8de, emissiveColor: 0xffb840, emissiveStrength: 1.0, nightEmissiveBoost: 3.0, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.6 }));
    const bronzeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x3b3530, accentColor: 0x73634e, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.42 }));

    const hollowRimGeo = new THREE.TorusGeometry(0.76, 0.22, 10, 20);
    addPaintedMesh(elderGroup, hollowRimGeo, barkMat, this.bag, { position: [0.18, 2.25, 2.52], rotation: [0.12, 0.08, 0], scale: [0.95, 1.32, 0.85] });
    addPaintedMesh(elderGroup, new THREE.SphereGeometry(0.64, 14, 10), hollowMat, this.bag, { position: [0.18, 2.25, 2.40], scale: [0.92, 1.28, 0.55], castShadow: false });
    addPaintedMesh(elderGroup, createLanternHousingGeometry(0.22, 0.46, 6), bronzeMat, this.bag, { position: [0.18, 2.12, 2.84] });
    addPaintedMesh(elderGroup, new THREE.OctahedronGeometry(0.14, 1), spiritGlowMat, this.bag, { position: [0.18, 2.08, 2.84], castShadow: false });
    this.addLanternHalo(elderGroup, 0.18, 2.08, 2.84, 1.15);

    // Shelf bracket fungi clusters hugging the mossy trunk bark
    const fungusMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xdfbe84, accentColor: 0x997343, brushMap: brushes.impastoMap, brushScale: 1.4, rimStrength: 0.35 }));
    const bracketGeo = this.bag.add(new THREE.CylinderGeometry(0.42, 0.16, 0.10, 12, 1, false, 0, Math.PI));
    for (let f = 0; f < 6; f++) {
      const fAng = 0.7 + f * 0.92;
      const fy = 1.4 + (f % 3) * 1.15;
      addPaintedMesh(elderGroup, bracketGeo, fungusMat, this.bag, {
        position: [Math.cos(fAng) * 2.65, fy, Math.sin(fAng) * 2.65],
        rotation: [0, -fAng + Math.PI * 0.5, 0],
        scale: [0.85 + (f % 2) * 0.35, 1, 0.85 + (f % 2) * 0.35],
      });
    }

    const leafCenters: Array<{ pos: THREE.Vector3; rad: number }> = [];
    for (let b = 0; b < 8; b++) {
      const ang = (b / 8) * Math.PI * 2 + 0.3;
      const start = b % 2 === 0 ? t2.clone().lerp(t3, 0.28) : t2.clone().lerp(t3, 0.72);
      const len = 10.6 + rng.range(-1.4, 2.3);
      const mid = new THREE.Vector3(start.x + Math.cos(ang) * len * 0.55, start.y + len * 0.36, start.z + Math.sin(ang) * len * 0.55);
      const end = new THREE.Vector3(
        start.x + Math.cos(ang + rng.range(-0.22, 0.22)) * len,
        start.y + len * 0.42,
        start.z + Math.sin(ang + rng.range(-0.22, 0.22)) * len
      );
      const boughGeo = createBarkCreviceTubeGeometry([start, mid, end], 18, 12, (t) => THREE.MathUtils.lerp(0.96, 0.20, Math.pow(t, 0.85)), 0.06, 5, 2.0, 2.8);
      addPaintedMesh(elderGroup, boughGeo, barkMat, this.bag);

      // Forked secondary crooked limb per primary bough
      const forkAng = ang + (b % 2 === 0 ? 0.62 : -0.62);
      const forkStart = mid.clone().lerp(end, 0.25);
      const forkMid = new THREE.Vector3(
        forkStart.x + Math.cos(forkAng) * len * 0.28,
        forkStart.y + len * 0.16,
        forkStart.z + Math.sin(forkAng) * len * 0.28
      );
      const forkEnd = new THREE.Vector3(
        forkStart.x + Math.cos(forkAng) * len * 0.54,
        forkStart.y + len * 0.24,
        forkStart.z + Math.sin(forkAng) * len * 0.54
      );
      addPaintedMesh(elderGroup, createTaperedTubeGeometry([forkStart, forkMid, forkEnd], 10, 8, (t) => THREE.MathUtils.lerp(0.46, 0.12, t), 1.8), barkMat, this.bag);

      leafCenters.push({ pos: end, rad: 4.8 });
      leafCenters.push({ pos: forkEnd, rad: 3.6 });
      leafCenters.push({ pos: mid.clone().add(new THREE.Vector3(0, 1.8, 0)), rad: 3.9 });

      for (let v = 0; v < 3; v++) {
        const vineAnchor = mid.clone().lerp(end, 0.35 + v * 0.3);
        const vineLen = rng.range(4.2, 7.8);
        const vineGeo = this.bag.add(
          createTaperedTubeGeometry(
            [
              new THREE.Vector3(0, 0, 0),
              new THREE.Vector3(rng.range(-0.18, 0.18), -vineLen * 0.45, rng.range(-0.18, 0.18)),
              new THREE.Vector3(rng.range(-0.12, 0.12), -vineLen, rng.range(-0.12, 0.12)),
            ],
            12,
            8,
            (t) => THREE.MathUtils.lerp(0.055, 0.022, t) * (1 + (t > 0.9 ? 1.4 * Math.sin((t - 0.9) * Math.PI * 10) : 0)),
            2.4
          )
        );
        const vineMesh = new THREE.Mesh(vineGeo, vineMat);
        vineMesh.position.copy(vineAnchor);
        vineMesh.userData.phase = rng.range(0, Math.PI * 2);
        elderGroup.add(vineMesh);
        this.vines.push(vineMesh);
      }
    }
    leafCenters.push({ pos: new THREE.Vector3(0, 22.8, 0), rad: 6.4 });

    const foliageMat = createFoliageMaterial(shared, brushes.leafClusterMap, this.bag);
    const colA = new THREE.Color('#246e52');
    const colB = new THREE.Color('#4ca85d');
    const colC = new THREE.Color('#dfd64c');
    const colPink = new THREE.Color('#f29abb');

    const clusters: CanopyClusterSpec[] = [];
    for (const c of leafCenters) {
      for (let i = 0; i < 15; i++) {
        const theta = rng.range(0, Math.PI * 2);
        const phi = Math.acos(2 * rng.next() - 1);
        const r = c.rad * Math.pow(rng.range(0.25, 1.0), 0.55);
        const nx = Math.sin(phi) * Math.cos(theta);
        const ny = Math.cos(phi) * 0.72 + 0.22;
        const nz = Math.sin(phi) * Math.sin(theta);

        const depth = THREE.MathUtils.clamp((r / c.rad) * 0.65 + (ny * 0.5 + 0.5) * 0.45, 0, 1);
        const color = new THREE.Color();
        if (rng.next() < 0.14) color.copy(colPink);
        else if (depth < 0.5) color.copy(colA).lerp(colB, depth * 2);
        else color.copy(colB).lerp(colC, (depth - 0.5) * 2);
        color.offsetHSL(rng.range(-0.025, 0.025), 0, rng.range(-0.04, 0.05));

        const nVec = new THREE.Vector3(nx, Math.max(0.1, ny + 0.3), nz).normalize();
        clusters.push({
          x: c.pos.x + nx * r,
          y: c.pos.y + ny * r * 0.72,
          z: c.pos.z + nz * r,
          scale: rng.range(3.6, 5.8),
          rotX: rng.range(-0.35, 0.35),
          rotY: rng.range(0, Math.PI * 2),
          rotZ: rng.range(-0.35, 0.35),
          nx: nVec.x,
          ny: nVec.y,
          nz: nVec.z,
          depth,
          phase: rng.next(),
          color,
        });
      }
    }

    elderGroup.add(createCanopyCloudInstancedMesh(clusters, foliageMat, this.bag));
    this.group.add(elderGroup);

    return { id: 0, x, y: baseY, z, radius: 2.85, canopyY: baseY + 19, canopyRadius: 14, species: 'ancient', shakeCooldown: 0 };
  }

  private buildRuinedStoneArch(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const x = -42;
    const z = -12;
    const baseY = getTerrainHeight(x, z);
    const archGroup = new THREE.Group();
    archGroup.position.set(x, baseY - 0.2, z);
    archGroup.rotation.y = 0.52;

    const stoneMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7e8394, accentColor: 0x487a4f, brushMap: brushes.barkSmearMap, brushScale: 0.45, rimStrength: 0.32 }));
    const runeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x6cf2e3, accentColor: 0xdffcf7, emissiveColor: 0x42e8d8, emissiveStrength: 1.0, nightEmissiveBoost: 3.2, brushMap: brushes.impastoMap, brushScale: 0.8, rimStrength: 0.55 }));

    const addStoneBlock = (w: number, h: number, d: number, px: number, py: number, pz: number, rz = 0, seed = 1) => {
      addPaintedMesh(archGroup, createSculptedStoneBlock(w, h, d, 3, 4, 3, 0.04, seed), stoneMat, this.bag, { position: [px, py, pz], rotation: [0, 0, rz] });
    };

    // Stepped pedestals + fluted classical stone columns + carved impost capitals
    const pierColGeo = this.bag.add(createFlutedColumnGeometry(0.84, 0.74, 4.35, 12, 0.036, 36, 14, 2.2));
    for (const sx of [-3.4, 3.4]) {
      addStoneBlock(2.45, 0.68, 2.45, sx, 0.26, 0, 0, sx < 0 ? 1.1 : 3.3);
      addStoneBlock(2.02, 0.48, 2.02, sx, 0.78, 0, 0, sx < 0 ? 1.5 : 3.7);
      addPaintedMesh(archGroup, pierColGeo, stoneMat, this.bag, { position: [sx, 3.18, 0], rotation: [0, 0, sx < 0 ? 0.02 : -0.015] });
      addStoneBlock(1.94, 0.54, 1.94, sx, 5.58, 0, 0, sx < 0 ? 2.4 : 4.6);
      addStoneBlock(1.58, 0.34, 1.72, sx, 5.96, 0, 0, sx < 0 ? 2.8 : 4.9);
    }

    // True radial voussoir wedge arch stones + oversized sculpted keystone & glowing rune seal
    const voussoirGeo = this.bag.add(createVoussoirBlockGeometry(0.80, 1.12, 1.06, 1.64, 0.028, 0.014, 14));
    const keystoneGeo = this.bag.add(createVoussoirBlockGeometry(0.96, 1.34, 1.44, 1.92, 0.032, 0.014, 19));
    const sealGeo = this.bag.add(new THREE.OctahedronGeometry(0.24, 1));
    const archCount = 11;
    for (let i = 0; i < archCount; i++) {
      const t = (i + 0.5) / archCount;
      const ang = Math.PI * (1 - t);
      const isKey = i === 5;
      const rad = isKey ? 3.48 : 3.36;
      const vx = Math.cos(ang) * rad;
      const vy = 5.95 + Math.sin(ang) * rad;
      addPaintedMesh(archGroup, isKey ? keystoneGeo : voussoirGeo, stoneMat, this.bag, {
        position: [vx, vy, 0],
        rotation: [0, 0, ang - Math.PI * 0.5],
      });
      if (isKey) {
        addPaintedMesh(archGroup, sealGeo, runeMat, this.bag, { position: [vx, vy, 0.98], scale: [1.0, 1.35, 0.45], castShadow: false });
        addPaintedMesh(archGroup, sealGeo, runeMat, this.bag, { position: [vx, vy, -0.98], scale: [1.0, 1.35, 0.45], castShadow: false });
      }
    }

    // Carved inner column rune channels + suspended high crystal & rune ring under arch crown
    const runeGeo = this.bag.add(new THREE.OctahedronGeometry(0.22, 1));
    runeGeo.scale(0.55, 5.2, 0.85);
    addPaintedMesh(archGroup, runeGeo, runeMat, this.bag, { position: [-2.62, 3.18, 0], castShadow: false, receiveShadow: false });
    addPaintedMesh(archGroup, runeGeo, runeMat, this.bag, { position: [2.62, 3.18, 0], castShadow: false, receiveShadow: false });
    addPaintedMesh(archGroup, new THREE.OctahedronGeometry(0.42, 1), runeMat, this.bag, { position: [0, 7.62, 0], scale: [0.85, 1.45, 0.85], castShadow: false });
    addPaintedMesh(archGroup, new THREE.TorusGeometry(0.86, 0.065, 8, 24), stoneMat, this.bag, { position: [0, 7.62, 0], rotation: [Math.PI * 0.36, 0.4, 0] });
    this.addLanternHalo(archGroup, 0, 7.62, 0, 1.65);

    // Flanking mossy wing parapet blocks & fallen broken fluted column drums
    addStoneBlock(1.85, 0.92, 1.35, 5.8, 0.32, 2.3, 0.12, 21);
    addStoneBlock(1.45, 0.72, 1.25, -5.6, 0.24, -2.1, -0.10, 22);
    const drumGeo = this.bag.add(createFlutedColumnGeometry(0.68, 0.68, 1.65, 12, 0.03, 28, 6, 25));
    addPaintedMesh(archGroup, drumGeo, stoneMat, this.bag, { position: [-5.3, 0.56, 1.8], rotation: [Math.PI * 0.46, 0.35, 0.2] });
    addPaintedMesh(archGroup, drumGeo, stoneMat, this.bag, { position: [5.2, 0.54, -1.7], rotation: [Math.PI * 0.48, -0.45, -0.15] });
    this.group.add(archGroup);

    const cosR = Math.cos(0.52);
    const sinR = Math.sin(0.52);
    this.staticColliders.push(
      { x: x - 3.4 * cosR, y: baseY, z: z + 3.4 * sinR, radius: 1.25, height: 7 },
      { x: x + 3.4 * cosR, y: baseY, z: z - 3.4 * sinR, radius: 1.25, height: 7 }
    );
  }

  private buildLuminousMushroomGrove(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const cx = -46;
    const cz = -64;
    const rng = new SeededRandom(8842);
    const stemMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xe6dcc8, accentColor: 0xbcb0d6, brushMap: brushes.barkSmearMap, brushScale: 0.65, rimStrength: 0.35 }));
    const capTealMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x29a6a0, accentColor: 0x62f2db, emissiveColor: 0x38f2d4, emissiveStrength: 0.32, nightEmissiveBoost: 3.5, brushMap: brushes.impastoMap, brushScale: 0.55, rimStrength: 0.55 }));
    const capVioletMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7b4ec2, accentColor: 0xd984f5, emissiveColor: 0xb96bff, emissiveStrength: 0.28, nightEmissiveBoost: 3.4, brushMap: brushes.impastoMap, brushScale: 0.55, rimStrength: 0.52 }));

    const capGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.0, 0.86),
          new THREE.Vector2(0.42, 0.83),
          new THREE.Vector2(0.94, 0.54),
          new THREE.Vector2(1.24, 0.16),
          new THREE.Vector2(1.16, -0.04),
          new THREE.Vector2(0.32, 0.09),
        ],
        28,
        0.055,
        7
      )
    );
    const stemGeo = this.bag.add(
      createTaperedTubeGeometry(
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.04, 0.48, -0.03), new THREE.Vector3(0, 1.0, 0)],
        12,
        16,
        (t) => THREE.MathUtils.lerp(0.42, 0.22, t) + Math.exp(-Math.pow((t - 0.78) * 14, 2)) * 0.07,
        2.0
      )
    );

    const spots: Array<{ dx: number; dz: number; h: number; r: number; violet: boolean }> = [
      { dx: 0, dz: 0, h: 4.8, r: 2.4, violet: false },
      { dx: -4.2, dz: 2.6, h: 3.5, r: 1.75, violet: true },
      { dx: 4.6, dz: 2.1, h: 3.2, r: 1.65, violet: false },
      { dx: -2.5, dz: -4.4, h: 3.9, r: 1.9, violet: true },
      { dx: 3.8, dz: -3.9, h: 2.7, r: 1.4, violet: true },
      { dx: -6.4, dz: -1.8, h: 2.2, r: 1.15, violet: false },
      { dx: 6.2, dz: -0.6, h: 2.3, r: 1.2, violet: true },
      { dx: 0.8, dz: 5.5, h: 1.9, r: 1.0, violet: false },
    ];

    const gillMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xd8ebe6, accentColor: 0x8ef5e4, emissiveColor: 0x42ebd4, emissiveStrength: 0.24, nightEmissiveBoost: 2.2, brushMap: brushes.impastoMap, brushScale: 1.4, rimStrength: 0.45 }));
    const gillGeo = this.bag.add(new THREE.CylinderGeometry(1.12, 0.34, 0.14, 24, 1, false));
    const mossRingGeo = this.bag.add(new THREE.TorusGeometry(0.48, 0.12, 8, 16));
    mossRingGeo.rotateX(Math.PI * 0.5);

    for (const s of spots) {
      const mx = cx + s.dx;
      const mz = cz + s.dz;
      const my = getTerrainHeight(mx, mz);
      const mGroup = new THREE.Group();
      mGroup.position.set(mx, my - 0.18, mz);
      mGroup.rotation.set(rng.range(-0.1, 0.1), rng.range(0, Math.PI * 2), rng.range(-0.1, 0.1));
      addPaintedMesh(mGroup, stemGeo, stemMat, this.bag, { scale: [s.r * 0.55, s.h, s.r * 0.55], receiveShadow: false });
      addPaintedMesh(mGroup, mossRingGeo, s.violet ? capVioletMat : capTealMat, this.bag, { position: [0, 0.18, 0], scale: [s.r * 0.52, 0.65, s.r * 0.52], castShadow: false });
      addPaintedMesh(mGroup, gillGeo, gillMat, this.bag, { position: [0, s.h * 0.90, 0], scale: [s.r * 0.92, s.r * 0.45, s.r * 0.92], castShadow: false, receiveShadow: false });
      addPaintedMesh(mGroup, capGeo, s.violet ? capVioletMat : capTealMat, this.bag, { position: [0, s.h * 0.92, 0], scale: [s.r, s.r * 0.85, s.r], receiveShadow: false });
      this.group.add(mGroup);
      if (s.h > 2.5) this.staticColliders.push({ x: mx, y: my, z: mz, radius: s.r * 0.25, height: s.h });
    }
  }

  private buildFallenHollowLog(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const x = 34;
    const z = 24;
    const rotY = -0.58;
    const baseY = getTerrainHeight(x, z);
    const logGroup = new THREE.Group();
    logGroup.position.set(x, baseY, z);
    logGroup.rotation.y = rotY;

    const barkMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x6b4730, accentColor: 0x4b7843, brushMap: brushes.barkSmearMap, brushScale: 0.44, rimStrength: 0.30 }));
    const innerWoodMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xc2935e, accentColor: 0x8a5d34, brushMap: brushes.impastoMap, brushScale: 0.65, rimStrength: 0.2 }));
    innerWoodMat.side = THREE.BackSide;
    const ironMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x353b4a, accentColor: 0x5d667a, brushMap: brushes.impastoMap, brushScale: 1.4, rimStrength: 0.38 }));
    const lanternGlowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffd266, accentColor: 0xfff5cc, emissiveColor: 0xffae38, emissiveStrength: 0.85, nightEmissiveBoost: 2.6, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.5 }));

    const outerGeo = new THREE.CylinderGeometry(1.35, 1.55, 8.6, 24, 4, true);
    outerGeo.rotateZ(Math.PI * 0.5);
    addPaintedMesh(logGroup, outerGeo, barkMat, this.bag, { position: [0, 0.92, 0] });

    const innerGeo = new THREE.CylinderGeometry(1.12, 1.25, 8.55, 24, 4, true);
    innerGeo.rotateZ(Math.PI * 0.5);
    addPaintedMesh(logGroup, innerGeo, innerWoodMat, this.bag, { position: [0, 0.92, 0], castShadow: false, receiveShadow: false });

    // Thick carved log end-rim collars, gnarly western root buttresses & mossy side branch stubs
    const endRimL = new THREE.TorusGeometry(1.40, 0.16, 10, 24);
    endRimL.rotateY(Math.PI * 0.5);
    addPaintedMesh(logGroup, endRimL, barkMat, this.bag, { position: [-4.28, 0.92, 0] });
    const endRimR = new THREE.TorusGeometry(1.24, 0.14, 10, 24);
    endRimR.rotateY(Math.PI * 0.5);
    addPaintedMesh(logGroup, endRimR, barkMat, this.bag, { position: [4.28, 0.92, 0] });

    for (let r = 0; r < 4; r++) {
      const ang = (r / 4) * Math.PI * 2 + 0.4;
      const rStart = new THREE.Vector3(-4.1, 0.92 + Math.sin(ang) * 1.25, Math.cos(ang) * 1.25);
      const rEnd = new THREE.Vector3(-5.85, 0.15, Math.cos(ang) * 2.15);
      addPaintedMesh(logGroup, createBarkCreviceTubeGeometry([rStart, rStart.clone().lerp(rEnd, 0.5).add(new THREE.Vector3(-0.3, 0.25, 0)), rEnd], 10, 8, (t) => THREE.MathUtils.lerp(0.32, 0.10, t)), barkMat, this.bag);
    }
    addPaintedMesh(logGroup, createBarkCreviceTubeGeometry([new THREE.Vector3(-1.4, 2.1, 0.6), new THREE.Vector3(-1.1, 2.9, 1.35)], 8, 8, (t) => THREE.MathUtils.lerp(0.28, 0.12, t)), barkMat, this.bag);
    addPaintedMesh(logGroup, createBarkCreviceTubeGeometry([new THREE.Vector3(1.8, 2.0, -0.7), new THREE.Vector3(2.3, 2.75, -1.4)], 8, 8, (t) => THREE.MathUtils.lerp(0.25, 0.11, t)), barkMat, this.bag);

    // Gnarled curved lantern post & framed iron lantern housing at eastern entrance
    const crookGeo = createTaperedTubeGeometry(
      [new THREE.Vector3(4.8, 0.0, 1.8), new THREE.Vector3(4.85, 1.8, 1.82), new THREE.Vector3(4.65, 3.25, 1.8), new THREE.Vector3(3.95, 3.35, 1.8)],
      14,
      10,
      (t) => THREE.MathUtils.lerp(0.16, 0.065, t),
      2.0
    );
    addPaintedMesh(logGroup, crookGeo, barkMat, this.bag);
    addPaintedMesh(logGroup, createLanternHousingGeometry(0.22, 0.46, 6), ironMat, this.bag, { position: [3.92, 2.96, 1.8] });
    addPaintedMesh(logGroup, new THREE.OctahedronGeometry(0.14, 1), lanternGlowMat, this.bag, { position: [3.92, 2.94, 1.8], castShadow: false, receiveShadow: false });
    this.addLanternHalo(logGroup, 3.92, 2.94, 1.8, 1.25);
    this.group.add(logGroup);

    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    for (const axial of [-2.4, 0, 2.4]) {
      for (const side of [-1, 1]) {
        const wallOffset = side * 1.48;
        this.staticColliders.push({ x: x + axial * cosR + wallOffset * sinR, y: baseY, z: z - axial * sinR + wallOffset * cosR, radius: 0.44, height: 2.3 });
      }
    }
  }

  /**
   * 6. Painter's Lavender Cottage (-210, 175) — storybook Provence stone-and-timber home
   *    with carved beam corbels, shuttered glowing windows, shingled ridge roof, riverstone
   *    chimney, covered porch lantern & barrel, painter's easel, and split-rail lavender garden.
   */
  private buildPaintersLavenderCottage(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const cx = -210;
    const cz = 175;
    const baseY = getTerrainHeight(cx, cz);
    const house = new THREE.Group();
    house.position.set(cx, baseY - 0.1, cz);
    house.rotation.y = 0.68;

    const stuccoMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xf0e4cf, accentColor: 0xd9c29e, brushMap: brushes.impastoMap, brushScale: 0.48, rimStrength: 0.3 }));
    const roofMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x9e4b3c, accentColor: 0x5c7847, brushMap: brushes.barkSmearMap, brushScale: 0.55, rimStrength: 0.34 }));
    const timberMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x5c3e2c, accentColor: 0x3b271d, brushMap: brushes.barkSmearMap, brushScale: 0.65, rimStrength: 0.25 }));
    const shutterMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x456b5e, accentColor: 0x679480, brushMap: brushes.barkSmearMap, brushScale: 0.85, rimStrength: 0.30 }));
    const ironMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x303642, accentColor: 0x5d667a, brushMap: brushes.impastoMap, brushScale: 1.5, rimStrength: 0.42 }));
    const windowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe485, accentColor: 0xfff8dc, emissiveColor: 0xffb847, emissiveStrength: 0.92, nightEmissiveBoost: 3.1, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.45 }));
    const lavMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7b5ac9, accentColor: 0xc29eff, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.45 }));
    const foliageMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x4b784e, accentColor: 0x76a868, brushMap: brushes.impastoMap, brushScale: 1.1, rimStrength: 0.32 }));
    const canvasArtMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xf5d693, accentColor: 0x74a3cf, emissiveColor: 0xffcb78, emissiveStrength: 0.16, nightEmissiveBoost: 1.2, brushMap: brushes.impastoMap, brushScale: 1.4, rimStrength: 0.35 }));
    const stonePlinthMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7a8090, accentColor: 0x557555, brushMap: brushes.barkSmearMap, brushScale: 0.45, rimStrength: 0.28 }));

    // Stone foundation + front porch terrace & steps
    addPaintedMesh(house, createSculptedStoneBlock(7.45, 0.92, 6.05, 5, 2, 5, 0.045, 31), stonePlinthMat, this.bag, { position: [0, 0.36, 0] });
    addPaintedMesh(house, createSculptedStoneBlock(3.15, 0.72, 1.65, 3, 2, 2, 0.035, 311), stonePlinthMat, this.bag, { position: [0, 0.32, 3.65] });
    addPaintedMesh(house, createSculptedStoneBlock(2.65, 0.34, 0.65, 3, 1, 1, 0.025, 312), stonePlinthMat, this.bag, { position: [0, 0.14, 4.62] });

    // Stucco walls + matching triangular gable end walls
    addPaintedMesh(house, new THREE.BoxGeometry(6.8, 4.0, 5.4, 4, 3, 4), stuccoMat, this.bag, { position: [0, 2.30, 0] });
    const gableShape = new THREE.Shape();
    gableShape.moveTo(-2.72, 0);
    gableShape.lineTo(2.72, 0);
    gableShape.lineTo(0, 2.04);
    gableShape.closePath();
    const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 6.76, steps: 1, bevelEnabled: false });
    gableGeo.translate(0, 0, -3.38);
    gableGeo.rotateY(Math.PI * 0.5);
    gableGeo.computeVertexNormals();
    addPaintedMesh(house, gableGeo, stuccoMat, this.bag, { position: [0, 4.24, 0] });

    // Full Tudor half-timber framing: corner posts, bay studs, wall plates, sill beams & diagonal braces
    const vPostGeo = this.bag.add(createChamferedBeamGeometry(0.26, 4.10, 0.26, 0.024));
    for (const px of [-3.36, -1.16, 1.16, 3.36]) {
      for (const pz of [-2.66, 2.66]) {
        addPaintedMesh(house, vPostGeo, timberMat, this.bag, { position: [px, 2.32, pz] });
      }
    }
    for (const sx of [-3.36, 3.36]) {
      addPaintedMesh(house, vPostGeo, timberMat, this.bag, { position: [sx, 2.32, 0] });
    }
    const frontBeamGeo = this.bag.add(createChamferedBeamGeometry(7.06, 0.24, 0.26, 0.024));
    const sideBeamGeo = this.bag.add(createChamferedBeamGeometry(0.26, 0.24, 5.62, 0.024));
    for (const by of [0.84, 4.24]) {
      addPaintedMesh(house, frontBeamGeo, timberMat, this.bag, { position: [0, by, 2.68] });
      addPaintedMesh(house, frontBeamGeo, timberMat, this.bag, { position: [0, by, -2.68] });
      addPaintedMesh(house, sideBeamGeo, timberMat, this.bag, { position: [-3.38, by, 0] });
      addPaintedMesh(house, sideBeamGeo, timberMat, this.bag, { position: [3.38, by, 0] });
    }
    const midSideBeamGeo = this.bag.add(createChamferedBeamGeometry(0.22, 0.20, 5.56, 0.02));
    addPaintedMesh(house, midSideBeamGeo, timberMat, this.bag, { position: [-3.38, 2.38, 0] });
    addPaintedMesh(house, midSideBeamGeo, timberMat, this.bag, { position: [3.38, 2.38, 0] });

    // Diagonal Tudor corner cross-braces & gable king-posts
    const braceGeo = this.bag.add(createChamferedBeamGeometry(0.14, 1.48, 0.16, 0.015));
    for (const sx of [-1, 1]) {
      for (const sz of [-2.68, 2.68]) {
        addPaintedMesh(house, braceGeo, timberMat, this.bag, { position: [sx * 2.84, 3.64, sz], rotation: [0, 0, sx * 0.72] });
      }
      addPaintedMesh(house, braceGeo, timberMat, this.bag, { position: [sx * 3.38, 3.64, -1.96], rotation: [0.72, 0, 0] });
      addPaintedMesh(house, braceGeo, timberMat, this.bag, { position: [sx * 3.38, 3.64, 1.96], rotation: [-0.72, 0, 0] });
      addPaintedMesh(house, createChamferedBeamGeometry(0.22, 1.96, 0.22, 0.02), timberMat, this.bag, { position: [sx * 3.36, 5.18, 0] });
      addPaintedMesh(house, createChamferedBeamGeometry(0.22, 0.22, 1.15, 0.02), timberMat, this.bag, { position: [sx * 3.40, 5.18, 0] });
      addPaintedMesh(house, createChamferedBeamGeometry(0.18, 0.62, 0.56, 0.02), timberMat, this.bag, { position: [sx * 3.41, 5.18, 0] });
      addPaintedMesh(house, createChamferedBeamGeometry(0.20, 0.50, 0.44, 0.015), windowMat, this.bag, { position: [sx * 3.43, 5.18, 0], castShadow: false });
    }

    // Carved S-scroll timber corbels beneath overhanging roof eaves
    const corbelGeo = this.bag.add(createCarvedCorbelGeometry(0.18, 0.58, 0.46));
    for (const px of [-3.36, -1.16, 1.16, 3.36]) {
      addPaintedMesh(house, corbelGeo, timberMat, this.bag, { position: [px, 3.92, 2.94] });
      addPaintedMesh(house, corbelGeo, timberMat, this.bag, { position: [px, 3.92, -2.94], rotation: [0, Math.PI, 0] });
    }

    // Shingled curved storybook gable roof + carved ridge beam, finials & stacked riverstone chimney
    const roofSlopeGeo = this.bag.add(createShingledRoofSlopeGeometry(8.4, 4.55, 0.24, 5, 11, 0.09, 34));
    addPaintedMesh(house, roofSlopeGeo, roofMat, this.bag, { position: [0, 5.18, 1.56], rotation: [0.56, 0, 0] });
    addPaintedMesh(house, roofSlopeGeo, roofMat, this.bag, { position: [0, 5.18, -1.56], rotation: [0.56, Math.PI, 0] });
    addPaintedMesh(house, createChamferedBeamGeometry(8.6, 0.28, 0.30, 0.03), timberMat, this.bag, { position: [0, 6.28, 0] });
    const finialGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.12, -0.35), new THREE.Vector2(0.08, 0.0), new THREE.Vector2(0.14, 0.22), new THREE.Vector2(0.04, 0.42), new THREE.Vector2(0.0, 0.55)],
        12
      )
    );
    addPaintedMesh(house, finialGeo, timberMat, this.bag, { position: [-4.16, 6.68, 0] });
    addPaintedMesh(house, finialGeo, timberMat, this.bag, { position: [4.16, 6.68, 0] });

    // Stacked riverstone chimney + twin clay pots
    addPaintedMesh(house, createRiverstoneStackGeometry(1.22, 3.95, 1.22, 8, 3, 32), stonePlinthMat, this.bag, { position: [-2.15, 6.22, -1.25] });
    const potGeo = this.bag.add(createPleatedLatheGeometry([new THREE.Vector2(0.18, 0), new THREE.Vector2(0.14, 0.32), new THREE.Vector2(0.19, 0.46), new THREE.Vector2(0.15, 0.50)], 12));
    addPaintedMesh(house, potGeo, roofMat, this.bag, { position: [-2.36, 8.18, -1.25] });
    addPaintedMesh(house, potGeo, roofMat, this.bag, { position: [-1.94, 8.18, -1.25] });

    // Covered timber porch canopy + turned porch posts + hanging wrought-iron porch lantern
    const porchSlopeGeo = this.bag.add(createShingledRoofSlopeGeometry(3.05, 1.75, 0.16, 3, 6, 0.04, 37));
    addPaintedMesh(house, porchSlopeGeo, roofMat, this.bag, { position: [0, 3.34, 3.46], rotation: [0.44, 0, 0] });
    const porchPostGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.14, -1.15), new THREE.Vector2(0.10, -0.8), new THREE.Vector2(0.09, 0.75), new THREE.Vector2(0.13, 1.0), new THREE.Vector2(0.13, 1.15)],
        12
      )
    );
    for (const px of [-1.22, 1.22]) {
      addPaintedMesh(house, porchPostGeo, timberMat, this.bag, { position: [px, 1.82, 4.02] });
      addPaintedMesh(house, corbelGeo, timberMat, this.bag, { position: [px, 2.74, 3.74], rotation: [0, Math.PI, 0], scale: [0.85, 0.85, 0.9] });
    }
    addPaintedMesh(house, createChamferedBeamGeometry(2.85, 0.18, 0.18, 0.02), timberMat, this.bag, { position: [0, 2.98, 4.02] });
    addPaintedMesh(house, createLanternHousingGeometry(0.18, 0.38, 6), ironMat, this.bag, { position: [0.98, 2.66, 4.02] });
    addPaintedMesh(house, new THREE.OctahedronGeometry(0.11, 1), windowMat, this.bag, { position: [0.98, 2.64, 4.02], castShadow: false });
    this.addLanternHalo(house, 0.98, 2.64, 4.02, 1.15);

    // Arched plank oak front door with iron strap hinges & brass ring
    addPaintedMesh(house, createChamferedBeamGeometry(1.42, 2.38, 0.26, 0.025), timberMat, this.bag, { position: [0, 1.62, 2.74] });
    addPaintedMesh(house, new THREE.CylinderGeometry(0.71, 0.71, 0.26, 16, 1, false, 0, Math.PI), timberMat, this.bag, { position: [0, 2.78, 2.74], rotation: [Math.PI * 0.5, 0, 0] });
    for (const sy of [1.22, 2.18]) {
      addPaintedMesh(house, createChamferedBeamGeometry(0.88, 0.09, 0.05, 0.008), ironMat, this.bag, { position: [-0.12, sy, 2.88] });
    }
    addPaintedMesh(house, new THREE.TorusGeometry(0.08, 0.02, 6, 12), windowMat, this.bag, { position: [0.36, 1.72, 2.90] });

    // Shuttered warm-glowing windows + flower boxes (front & sides)
    const winFrameGeo = this.bag.add(createChamferedBeamGeometry(1.36, 1.36, 0.24, 0.022));
    const shutterGeo = this.bag.add(createChamferedBeamGeometry(0.54, 1.24, 0.08, 0.015));
    const flowerBoxGeo = this.bag.add(createChamferedBeamGeometry(1.46, 0.28, 0.38, 0.02));
    const lavSpikeGeo = this.bag.add(createPleatedLatheGeometry([new THREE.Vector2(0.0, 0.0), new THREE.Vector2(0.055, 0.14), new THREE.Vector2(0.04, 0.34), new THREE.Vector2(0.0, 0.44)], 8));
    const buildWindowSet = (parent: THREE.Object3D, x: number, y: number, z: number, ry: number) => {
      const wg = new THREE.Group();
      wg.position.set(x, y, z);
      wg.rotation.y = ry;
      addPaintedMesh(wg, winFrameGeo, timberMat, this.bag, { position: [0, 0, 0] });
      addPaintedMesh(wg, new THREE.BoxGeometry(1.10, 1.10, 0.26), windowMat, this.bag, { position: [0, 0, 0.03], castShadow: false });
      addPaintedMesh(wg, createChamferedBeamGeometry(1.16, 0.08, 0.30, 0.01), timberMat, this.bag, { position: [0, 0, 0.04] });
      addPaintedMesh(wg, createChamferedBeamGeometry(0.08, 1.16, 0.30, 0.01), timberMat, this.bag, { position: [0, 0, 0.04] });
      addPaintedMesh(wg, shutterGeo, shutterMat, this.bag, { position: [-0.90, 0, 0.12], rotation: [0, 0.34, 0] });
      addPaintedMesh(wg, shutterGeo, shutterMat, this.bag, { position: [0.90, 0, 0.12], rotation: [0, -0.34, 0] });
      addPaintedMesh(wg, flowerBoxGeo, timberMat, this.bag, { position: [0, -0.78, 0.18] });
      for (let b = -2; b <= 2; b++) {
        addPaintedMesh(wg, new THREE.SphereGeometry(0.14, 8, 6), foliageMat, this.bag, { position: [b * 0.24, -0.58, 0.20], scale: [1.1, 0.72, 0.9] });
        addPaintedMesh(wg, lavSpikeGeo, lavMat, this.bag, { position: [b * 0.24, -0.52, 0.22], rotation: [0.15, b, b * 0.1] });
      }
      parent.add(wg);
    };
    buildWindowSet(house, -2.14, 2.42, 2.70, 0);
    buildWindowSet(house, 2.14, 2.42, 2.70, 0);
    buildWindowSet(house, -3.40, 2.42, 0.0, -Math.PI * 0.5);
    buildWindowSet(house, 3.40, 2.42, 0.0, Math.PI * 0.5);

    // Porch oak barrel + stacked firewood logs beside stoop
    const barrelGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0, -0.44), new THREE.Vector2(0.32, -0.44), new THREE.Vector2(0.39, -0.18), new THREE.Vector2(0.42, 0.0), new THREE.Vector2(0.39, 0.18), new THREE.Vector2(0.32, 0.44), new THREE.Vector2(0, 0.44)],
        18,
        0.008,
        12
      )
    );
    addPaintedMesh(house, barrelGeo, timberMat, this.bag, { position: [-1.72, 1.08, 3.28] });
    const hoopGeo = this.bag.add(new THREE.TorusGeometry(0.39, 0.024, 6, 18));
    hoopGeo.rotateX(Math.PI * 0.5);
    addPaintedMesh(house, hoopGeo, ironMat, this.bag, { position: [-1.72, 1.32, 3.28] });
    addPaintedMesh(house, hoopGeo, ironMat, this.bag, { position: [-1.72, 0.84, 3.28] });

    const fireLogGeo = this.bag.add(new THREE.CylinderGeometry(0.11, 0.12, 0.68, 8));
    fireLogGeo.rotateX(Math.PI * 0.5);
    for (let row = 0; row < 2; row++) {
      for (let k = 0; k < 3 - row; k++) {
        addPaintedMesh(house, fireLogGeo, timberMat, this.bag, { position: [-2.68 + k * 0.24 + row * 0.12, 0.90 + row * 0.19, 3.12] });
      }
    }

    // Painter's outdoor 3-legged A-frame easel + palette ledge + framed landscape canvas + stool
    addPaintedMesh(house, createChamferedBeamGeometry(0.10, 2.25, 0.10, 0.012), timberMat, this.bag, { position: [4.35, 1.04, 3.65], rotation: [-0.18, 0.4, 0.14] });
    addPaintedMesh(house, createChamferedBeamGeometry(0.10, 2.25, 0.10, 0.012), timberMat, this.bag, { position: [4.85, 1.04, 3.45], rotation: [-0.18, 0.4, -0.14] });
    addPaintedMesh(house, createChamferedBeamGeometry(0.09, 2.18, 0.09, 0.012), timberMat, this.bag, { position: [4.45, 0.98, 4.15], rotation: [0.34, 0.4, 0] });
    addPaintedMesh(house, createChamferedBeamGeometry(1.38, 0.10, 0.24, 0.014), timberMat, this.bag, { position: [4.64, 0.98, 3.64], rotation: [-0.18, 0.4, 0] });
    addPaintedMesh(house, createChamferedBeamGeometry(1.36, 1.06, 0.09, 0.015), timberMat, this.bag, { position: [4.62, 1.48, 3.74], rotation: [-0.18, 0.4, 0] });
    addPaintedMesh(house, new THREE.BoxGeometry(1.18, 0.88, 0.11), canvasArtMat, this.bag, { position: [4.62, 1.48, 3.76], rotation: [-0.18, 0.4, 0] });
    addPaintedMesh(house, new THREE.CylinderGeometry(0.28, 0.28, 0.08, 12), timberMat, this.bag, { position: [5.42, 0.56, 4.35] });
    addPaintedMesh(house, new THREE.CylinderGeometry(0.05, 0.04, 0.54, 8), timberMat, this.bag, { position: [5.42, 0.28, 4.35] });

    // Split-rail garden fence & sculpted multi-spike lavender bush rows
    const fencePostGeo = this.bag.add(createChamferedBeamGeometry(0.16, 1.15, 0.16, 0.02));
    const fenceRailGeo = this.bag.add(createChamferedBeamGeometry(2.25, 0.11, 0.09, 0.014));
    for (let p = 0; p < 5; p++) {
      const fx = -7.2 + p * 2.2;
      addPaintedMesh(house, fencePostGeo, timberMat, this.bag, { position: [fx, 0.52, 10.6] });
      if (p < 4) {
        addPaintedMesh(house, fenceRailGeo, timberMat, this.bag, { position: [fx + 1.1, 0.42, 10.6] });
        addPaintedMesh(house, fenceRailGeo, timberMat, this.bag, { position: [fx + 1.1, 0.78, 10.6] });
      }
    }

    const lavMoundGeo = this.bag.add(createChiseledRockGeometry(2, 41.2, 0.72));
    for (let r = -2; r <= 2; r++) {
      for (let c = 0; c < 3; c++) {
        const lx = -6.5 + r * 2.1;
        const lz = 5.3 + c * 1.8;
        addPaintedMesh(house, lavMoundGeo, foliageMat, this.bag, { position: [lx, 0.34, lz], scale: [0.76, 0.48, 0.82] });
        for (let sp = 0; sp < 5; sp++) {
          const sa = (sp / 5) * Math.PI * 2 + r * 0.4;
          addPaintedMesh(house, lavSpikeGeo, lavMat, this.bag, {
            position: [lx + Math.cos(sa) * 0.32, 0.56, lz + Math.sin(sa) * 0.32],
            rotation: [Math.sin(sa) * 0.22, sa, -Math.cos(sa) * 0.22],
            scale: [1.15, 1.35, 1.15],
          });
        }
      }
    }

    // Chimney smoke puffs animated in update()
    const smokeGeo = this.bag.add(new THREE.SphereGeometry(0.52, 8, 6));
    const smokeMat = this.bag.add(new THREE.MeshBasicMaterial({ color: 0xf4eee6, transparent: true, opacity: 0.42, depthWrite: false }));
    for (let i = 0; i < 4; i++) {
      const puff = new THREE.Mesh(smokeGeo, smokeMat);
      house.add(puff);
      this.chimneyPuffs.push({ mesh: puff, basePos: new THREE.Vector3(-2.15, 8.45, -1.25), phase: i * 0.25 });
    }

    this.group.add(house);
    this.staticColliders.push({ x: cx, y: baseY, z: cz, radius: 4.1, height: 6 });
  }

  /**
   * 7. Skyward Windmill & Observatory (20, -285) — coursed stone tower, timber gallery balcony,
   *    arched doorway & dormer windows, plus rotating lattice canvas sails.
   */
  private buildHighlandWindmill(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const wx = 20;
    const wz = -285;
    const baseY = getTerrainHeight(wx, wz);
    const mill = new THREE.Group();
    mill.position.set(wx, baseY - 0.2, wz);

    const towerMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xcfc7b8, accentColor: 0x7c8396, brushMap: brushes.barkSmearMap, brushScale: 0.35, rimStrength: 0.32 }));
    const plinthMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7a8191, accentColor: 0x566e56, brushMap: brushes.barkSmearMap, brushScale: 0.42, rimStrength: 0.30 }));
    const woodMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x69452c, accentColor: 0x94623d, brushMap: brushes.barkSmearMap, brushScale: 0.5, rimStrength: 0.28 }));
    const sailMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xfff3de, accentColor: 0xf2c985, brushMap: brushes.impastoMap, brushScale: 0.9, rimStrength: 0.45, side: THREE.DoubleSide }));
    const beaconMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffdf78, accentColor: 0xffffff, emissiveColor: 0xffb33d, emissiveStrength: 1.0, nightEmissiveBoost: 3.4, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.6 }));

    // Coursed stone tower with stepped masonry base & raised stone belt rings
    const millTowerGeo = createPleatedLatheGeometry(
      [
        new THREE.Vector2(4.22, 0.0),
        new THREE.Vector2(4.12, 1.35),
        new THREE.Vector2(3.85, 1.60),
        new THREE.Vector2(3.45, 4.8),
        new THREE.Vector2(3.52, 5.0),
        new THREE.Vector2(3.38, 5.2),
        new THREE.Vector2(2.96, 9.4),
        new THREE.Vector2(2.68, 12.8),
        new THREE.Vector2(3.08, 13.1),
        new THREE.Vector2(2.75, 13.55),
      ],
      28
    );
    const millRoofGeo = createPleatedLatheGeometry(
      [
        new THREE.Vector2(3.52, 0.0),
        new THREE.Vector2(2.70, 1.12),
        new THREE.Vector2(1.48, 2.52),
        new THREE.Vector2(0.28, 3.55),
        new THREE.Vector2(0.0, 3.76),
      ],
      28
    );
    addPaintedMesh(mill, millTowerGeo, towerMat, this.bag, { position: [0, 0, 0] });
    for (let b = 0; b < 6; b++) {
      const bAng = (b / 6) * Math.PI * 2 + 0.52;
      addPaintedMesh(mill, createSculptedStoneBlock(0.86, 3.8, 0.86, 2, 4, 2, 0.04, 40 + b), plinthMat, this.bag, {
        position: [Math.cos(bAng) * 3.85, 1.85, Math.sin(bAng) * 3.85],
        rotation: [0, -bAng, 0],
      });
    }

    // Timber observatory gallery balcony at y = 9.45 (r = 2.86..3.60, cleanly clearing rotor blades at z >= 4.0)
    const galleryDeck = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(2.86, -0.10), new THREE.Vector2(3.60, -0.10), new THREE.Vector2(3.64, 0.08), new THREE.Vector2(2.86, 0.08)],
        28
      )
    );
    addPaintedMesh(mill, galleryDeck, woodMat, this.bag, { position: [0, 9.48, 0] });
    const railRing = this.bag.add(new THREE.TorusGeometry(3.54, 0.068, 8, 28));
    railRing.rotateX(Math.PI * 0.5);
    addPaintedMesh(mill, railRing, woodMat, this.bag, { position: [0, 10.34, 0] });
    const corbelGeo = this.bag.add(createCarvedCorbelGeometry(0.18, 0.65, 0.65));
    const balusterGeo = this.bag.add(createChamferedBeamGeometry(0.11, 0.84, 0.11, 0.015));
    for (let k = 0; k < 14; k++) {
      const ang = (k / 14) * Math.PI * 2;
      addPaintedMesh(mill, balusterGeo, woodMat, this.bag, { position: [Math.cos(ang) * 3.54, 9.94, Math.sin(ang) * 3.54] });
      if (k % 2 === 0) {
        addPaintedMesh(mill, corbelGeo, woodMat, this.bag, { position: [Math.cos(ang) * 3.16, 9.10, Math.sin(ang) * 3.16], rotation: [0, Math.atan2(Math.cos(ang), Math.sin(ang)), 0] });
      }
    }

    // Conical roof, ornate observatory lantern housing & beacon crystal
    addPaintedMesh(mill, millRoofGeo, woodMat, this.bag, { position: [0, 13.45, 0] });
    addPaintedMesh(mill, createLanternHousingGeometry(0.48, 1.05, 8), plinthMat, this.bag, { position: [0, 17.55, 0] });
    addPaintedMesh(mill, new THREE.OctahedronGeometry(0.36, 1), beaconMat, this.bag, { position: [0, 17.50, 0], castShadow: false });
    this.addLanternHalo(mill, 0, 17.50, 0, 1.85);

    // Framed arched timber doorway + steps + framed glowing windows
    addPaintedMesh(mill, createSculptedStoneBlock(2.4, 0.42, 1.15, 3, 1, 2, 0.03, 49), plinthMat, this.bag, { position: [0, 0.22, 4.32] });
    addPaintedMesh(mill, createChamferedBeamGeometry(1.72, 2.48, 0.62, 0.03), woodMat, this.bag, { position: [0, 1.45, 3.82] });
    addPaintedMesh(mill, new THREE.CylinderGeometry(0.86, 0.86, 0.62, 16, 1, false, 0, Math.PI), plinthMat, this.bag, { position: [0, 2.66, 3.82], rotation: [Math.PI * 0.5, 0, 0] });
    for (const [wxPos, wyPos, wzPos, wry] of [
      [0, 8.6, 3.04, 0],
      [0, 5.2, 3.38, 0],
      [-3.38, 5.2, 0, -Math.PI * 0.5],
      [3.38, 5.2, 0, Math.PI * 0.5],
    ] as Array<[number, number, number, number]>) {
      const wg = new THREE.Group();
      wg.position.set(wxPos, wyPos, wzPos);
      wg.rotation.y = wry;
      addPaintedMesh(wg, createChamferedBeamGeometry(1.36, 1.48, 0.46, 0.025), woodMat, this.bag, { position: [0, 0, 0] });
      addPaintedMesh(wg, new THREE.BoxGeometry(1.06, 1.18, 0.50), beaconMat, this.bag, { position: [0, 0, 0.04], castShadow: false });
      addPaintedMesh(wg, createChamferedBeamGeometry(1.14, 0.09, 0.54, 0.01), woodMat, this.bag, { position: [0, 0, 0.06] });
      addPaintedMesh(wg, createChamferedBeamGeometry(0.09, 1.24, 0.54, 0.01), woodMat, this.bag, { position: [0, 0, 0.06] });
      mill.add(wg);
    }

    // Rotating Windmill Sails with extended spindle hub, full lattice frame & curved billowing sails
    const rotor = new THREE.Group();
    rotor.position.set(0, 11.8, 3.24);
    addPaintedMesh(rotor, new THREE.CylinderGeometry(0.50, 0.54, 1.75, 16), woodMat, this.bag, { position: [0, 0, 0.25], rotation: [Math.PI * 0.5, 0, 0] });
    addPaintedMesh(rotor, new THREE.SphereGeometry(0.50, 16, 12), woodMat, this.bag, { position: [0, 0, 1.05] });
    const sparGeo = this.bag.add(createChamferedBeamGeometry(0.28, 7.6, 0.24, 0.02));
    const rungGeo = this.bag.add(createChamferedBeamGeometry(1.75, 0.12, 0.12, 0.012));
    const edgeRailGeo = this.bag.add(createChamferedBeamGeometry(0.10, 6.2, 0.10, 0.01));
    const clothGeo = this.bag.add(new THREE.PlaneGeometry(1.68, 6.0, 4, 10));
    const cp = clothGeo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < cp.count; v++) {
      const lx = cp.getX(v);
      const ly = cp.getY(v);
      const uNorm = (lx + 0.84) / 1.68;
      const vNorm = (ly + 3.0) / 6.0;
      cp.setZ(v, Math.sin(uNorm * Math.PI) * 0.22 * (0.5 + 0.5 * Math.sin(vNorm * Math.PI)));
    }
    clothGeo.computeVertexNormals();
    for (let i = 0; i < 4; i++) {
      const bladeHolder = new THREE.Group();
      bladeHolder.rotation.z = (i * Math.PI) * 0.5 + 0.35;
      addPaintedMesh(bladeHolder, sparGeo, woodMat, this.bag, { position: [0, 3.9, 0.78] });
      addPaintedMesh(bladeHolder, edgeRailGeo, woodMat, this.bag, { position: [1.74, 4.4, 0.82] });
      for (let r = 0; r < 6; r++) {
        addPaintedMesh(bladeHolder, rungGeo, woodMat, this.bag, { position: [0.9, 1.55 + r * 1.15, 0.82] });
      }
      addPaintedMesh(bladeHolder, clothGeo, sailMat, this.bag, { position: [0.92, 4.4, 0.86], rotation: [0, 0.16, 0] });
      rotor.add(bladeHolder);
    }
    mill.add(rotor);
    this.windmillRotor = rotor;

    this.group.add(mill);
    this.staticColliders.push({ x: wx, y: baseY, z: wz, radius: 4.0, height: 14 });
  }

  /**
   * 8. Starlight Sakura Pavilion (256, 145) — lake island temple with tokyō eaves brackets,
   *    cardinal stone steps, gilded sōrin spire, sacred bell & shimenawa Torii gate.
   */
  private buildSakuraShrinePavilion(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const sx = 256;
    const sz = 145;
    const baseY = getTerrainHeight(sx, sz);
    const shrine = new THREE.Group();
    shrine.position.set(sx, baseY - 0.1, sz);

    const vermilionMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xc93b2b, accentColor: 0xe86448, brushMap: brushes.barkSmearMap, brushScale: 0.55, rimStrength: 0.38 }));
    const stoneMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7c8291, accentColor: 0x4b784e, brushMap: brushes.barkSmearMap, brushScale: 0.5, rimStrength: 0.28 }));
    const roofMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x33405c, accentColor: 0x5c7199, brushMap: brushes.impastoMap, brushScale: 0.65, rimStrength: 0.42 }));
    const goldMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xe6b54c, accentColor: 0xfff0a8, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.55 }));
    const ropeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xdec892, accentColor: 0xa68952, brushMap: brushes.impastoMap, brushScale: 1.3, rimStrength: 0.26 }));
    const paperMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xfbf8f2, accentColor: 0xe3dcd0, brushMap: brushes.impastoMap, brushScale: 1.4, rimStrength: 0.38, side: THREE.DoubleSide }));
    const lanternMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffdf78, accentColor: 0xfff8de, emissiveColor: 0xffb342, emissiveStrength: 1.0, nightEmissiveBoost: 3.2, brushMap: brushes.impastoMap, brushScale: 1.1, rimStrength: 0.55 }));

    // 2-tier chamfered stepped stone dais + cardinal stair flights + corner perimeter stone markers
    addPaintedMesh(shrine, new THREE.CylinderGeometry(6.15, 6.65, 0.52, 16), stoneMat, this.bag, { position: [0, 0.26, 0] });
    addPaintedMesh(shrine, new THREE.CylinderGeometry(5.32, 5.75, 0.52, 16), stoneMat, this.bag, { position: [0, 0.72, 0] });
    const stepGeo = this.bag.add(createChamferedBeamGeometry(2.35, 0.26, 0.65, 0.024));
    for (const sAng of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
      const stair = new THREE.Group();
      stair.rotation.y = sAng;
      for (let st = 0; st < 4; st++) {
        addPaintedMesh(stair, stepGeo, stoneMat, this.bag, { position: [0, 0.15 + st * 0.23, 6.45 - st * 0.42] });
      }
      shrine.add(stair);
    }

    // 4 vermilion shrine columns on carved kamebara pedestals + nuki tie-beams + tokyō brackets
    const kamebaraGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.48, -0.22), new THREE.Vector2(0.45, -0.04), new THREE.Vector2(0.35, 0.14), new THREE.Vector2(0.32, 0.24)],
        12
      )
    );
    const armShort = this.bag.add(createChamferedBeamGeometry(1.15, 0.18, 0.24, 0.02));
    const armLong = this.bag.add(createChamferedBeamGeometry(1.65, 0.18, 0.24, 0.02));
    const blockGeo = this.bag.add(createChamferedBeamGeometry(0.32, 0.18, 0.32, 0.02));
    for (const px of [-2.8, 2.8]) {
      for (const pz of [-2.8, 2.8]) {
        addPaintedMesh(shrine, kamebaraGeo, stoneMat, this.bag, { position: [px, 1.15, pz] });
        addPaintedMesh(shrine, new THREE.CylinderGeometry(0.24, 0.29, 4.65, 16), vermilionMat, this.bag, { position: [px, 3.45, pz] });
        // Tokyō bracket complex under roof eaves
        addPaintedMesh(shrine, blockGeo, vermilionMat, this.bag, { position: [px, 5.72, pz] });
        addPaintedMesh(shrine, armShort, vermilionMat, this.bag, { position: [px, 5.88, pz] });
        addPaintedMesh(shrine, armShort, vermilionMat, this.bag, { position: [px, 5.88, pz], rotation: [0, Math.PI * 0.5, 0] });
        addPaintedMesh(shrine, armLong, vermilionMat, this.bag, { position: [px, 6.06, pz] });
        addPaintedMesh(shrine, armLong, vermilionMat, this.bag, { position: [px, 6.06, pz], rotation: [0, Math.PI * 0.5, 0] });
      }
    }
    // Horizontal nuki tie-beams framing the upper shrine arcade
    const nukiBeamGeo = this.bag.add(createChamferedBeamGeometry(6.2, 0.22, 0.22, 0.02));
    addPaintedMesh(shrine, nukiBeamGeo, vermilionMat, this.bag, { position: [0, 5.22, -2.8] });
    addPaintedMesh(shrine, nukiBeamGeo, vermilionMat, this.bag, { position: [0, 5.22, 2.8] });
    addPaintedMesh(shrine, nukiBeamGeo, vermilionMat, this.bag, { position: [-2.8, 5.22, 0], rotation: [0, Math.PI * 0.5, 0] });
    addPaintedMesh(shrine, nukiBeamGeo, vermilionMat, this.bag, { position: [2.8, 5.22, 0], rotation: [0, Math.PI * 0.5, 0] });

    // Double upturned Irimoya swept pagoda roofs + ornate gilded sōrin spire finial
    const lowerRoof = createCurvedPagodaRoofGeometry(4.55, 2.15, 28, 10);
    const upperRoof = createCurvedPagodaRoofGeometry(3.05, 1.75, 28, 10);
    addPaintedMesh(shrine, lowerRoof, roofMat, this.bag, { position: [0, 6.22, 0] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(3.65, 1.25, 3.65, 0.04), vermilionMat, this.bag, { position: [0, 7.05, 0] });
    addPaintedMesh(shrine, upperRoof, roofMat, this.bag, { position: [0, 8.05, 0] });

    const sorinBaseGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.46, 0.0), new THREE.Vector2(0.36, 0.26), new THREE.Vector2(0.16, 0.44), new THREE.Vector2(0.12, 1.48), new THREE.Vector2(0.24, 1.66), new THREE.Vector2(0.0, 1.98)],
        16
      )
    );
    addPaintedMesh(shrine, sorinBaseGeo, goldMat, this.bag, { position: [0, 8.85, 0] });
    const sorinRingGeo = this.bag.add(new THREE.TorusGeometry(0.26, 0.036, 8, 16));
    sorinRingGeo.rotateX(Math.PI * 0.5);
    for (let r = 0; r < 5; r++) {
      addPaintedMesh(shrine, sorinRingGeo, goldMat, this.bag, { position: [0, 9.42 + r * 0.16, 0], scale: [1 - r * 0.09, 1, 1 - r * 0.09] });
    }
    addPaintedMesh(shrine, new THREE.OctahedronGeometry(0.24, 1), lanternMat, this.bag, { position: [0, 10.95, 0], castShadow: false });

    // Sanctuary interior: hanging ornate lantern housing, sacred suzu bell & carved offering box
    addPaintedMesh(shrine, createLanternHousingGeometry(0.34, 0.72, 6), goldMat, this.bag, { position: [0, 3.45, 0] });
    addPaintedMesh(shrine, new THREE.OctahedronGeometry(0.22, 1), lanternMat, this.bag, { position: [0, 3.40, 0], castShadow: false });
    this.addLanternHalo(shrine, 0, 3.40, 0, 1.65);
    addPaintedMesh(shrine, new THREE.SphereGeometry(0.28, 14, 10), goldMat, this.bag, { position: [-1.4, 4.48, 0] });
    addPaintedMesh(shrine, new THREE.CylinderGeometry(0.04, 0.05, 1.85, 8), ropeMat, this.bag, { position: [-1.4, 3.45, 0] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(1.18, 0.62, 0.72, 0.025), vermilionMat, this.bag, { position: [-1.4, 1.28, 0] });

    // Entrance Torii Gate with kamebara pedestals, curved kasagi + shimagi tile cap, nuki + wedges, gakuzuka plaque & shimenawa rope
    const toriiX = -11.5;
    addPaintedMesh(shrine, kamebaraGeo, stoneMat, this.bag, { position: [toriiX, 0.25, -2.1], scale: [1.18, 1.2, 1.18] });
    addPaintedMesh(shrine, kamebaraGeo, stoneMat, this.bag, { position: [toriiX, 0.25, 2.1], scale: [1.18, 1.2, 1.18] });
    addPaintedMesh(shrine, new THREE.CylinderGeometry(0.24, 0.31, 5.65, 16), vermilionMat, this.bag, { position: [toriiX, 2.95, -2.1], rotation: [-0.035, 0, 0] });
    addPaintedMesh(shrine, new THREE.CylinderGeometry(0.24, 0.31, 5.65, 16), vermilionMat, this.bag, { position: [toriiX, 2.95, 2.1], rotation: [0.035, 0, 0] });
    const kasagiCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(toriiX, 5.95, -3.65),
      new THREE.Vector3(toriiX, 5.64, -1.85),
      new THREE.Vector3(toriiX, 5.56, 0),
      new THREE.Vector3(toriiX, 5.64, 1.85),
      new THREE.Vector3(toriiX, 5.95, 3.65),
    ]);
    addPaintedMesh(shrine, createTaperedTubeGeometry(kasagiCurve.getPoints(16), 24, 8, (t) => 0.26 + Math.pow(Math.abs(t - 0.5) * 2, 2) * 0.08, 2.0), vermilionMat, this.bag);
    addPaintedMesh(shrine, createTaperedTubeGeometry(kasagiCurve.getPoints(16), 24, 8, (t) => 0.30 + Math.pow(Math.abs(t - 0.5) * 2, 2) * 0.09, 2.0), roofMat, this.bag, { position: [0, 0.16, 0] });
    addPaintedMesh(shrine, new THREE.CylinderGeometry(0.18, 0.20, 5.55, 12), vermilionMat, this.bag, { position: [toriiX, 4.55, 0], rotation: [Math.PI * 0.5, 0, 0] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(0.32, 0.30, 0.24, 0.02), roofMat, this.bag, { position: [toriiX, 4.55, -2.1] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(0.32, 0.30, 0.24, 0.02), roofMat, this.bag, { position: [toriiX, 4.55, 2.1] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(0.28, 0.96, 0.66, 0.025), goldMat, this.bag, { position: [toriiX, 5.05, 0] });
    addPaintedMesh(shrine, createChamferedBeamGeometry(0.30, 0.78, 0.48, 0.015), roofMat, this.bag, { position: [toriiX, 5.05, 0] });

    // Braided sacred shimenawa rope & folded white shide zigzags
    const shimCurve = [
      new THREE.Vector3(toriiX, 4.46, -2.0),
      new THREE.Vector3(toriiX, 4.18, -1.0),
      new THREE.Vector3(toriiX, 4.08, 0),
      new THREE.Vector3(toriiX, 4.18, 1.0),
      new THREE.Vector3(toriiX, 4.46, 2.0),
    ];
    addPaintedMesh(shrine, createTaperedTubeGeometry(shimCurve, 18, 10, (t) => 0.06 + Math.sin(t * Math.PI) * 0.13, 3.0), ropeMat, this.bag);
    const shideGeo = this.bag.add(createChamferedBeamGeometry(0.03, 0.32, 0.14, 0.005));
    for (const szOff of [-1.05, -0.35, 0.35, 1.05]) {
      const syOff = 4.08 + Math.pow(szOff / 2.0, 2) * 0.32;
      addPaintedMesh(shrine, shideGeo, paperMat, this.bag, { position: [toriiX, syOff - 0.22, szOff], rotation: [0.16, 0, 0], castShadow: false });
    }

    // Twin flanking stone tōrō approach lanterns outside Torii gate
    const toroPostGeo = this.bag.add(createFlutedColumnGeometry(0.24, 0.18, 1.25, 8, 0.018, 20, 8, 92));
    const toroRoofGeo = this.bag.add(createCurvedPagodaRoofGeometry(0.56, 0.38, 16, 5));
    const toroFrameGeo = this.bag.add(createLanternHousingGeometry(0.24, 0.44, 4));
    for (const lz of [-2.85, 2.85]) {
      addPaintedMesh(shrine, createSculptedStoneBlock(0.75, 0.36, 0.75, 2, 1, 2, 0.025, 93), stoneMat, this.bag, { position: [toriiX - 2.2, 0.18, lz] });
      addPaintedMesh(shrine, toroPostGeo, stoneMat, this.bag, { position: [toriiX - 2.2, 0.96, lz] });
      addPaintedMesh(shrine, toroFrameGeo, stoneMat, this.bag, { position: [toriiX - 2.2, 1.78, lz] });
      addPaintedMesh(shrine, new THREE.OctahedronGeometry(0.14, 1), lanternMat, this.bag, { position: [toriiX - 2.2, 1.76, lz], castShadow: false });
      addPaintedMesh(shrine, toroRoofGeo, stoneMat, this.bag, { position: [toriiX - 2.2, 2.12, lz] });
      this.addLanternHalo(shrine, toriiX - 2.2, 1.76, lz, 1.05);
    }

    this.group.add(shrine);
    this.staticColliders.push(
      { x: sx - 2.8, y: baseY, z: sz - 2.8, radius: 0.45, height: 5 },
      { x: sx + 2.8, y: baseY, z: sz - 2.8, radius: 0.45, height: 5 },
      { x: sx - 2.8, y: baseY, z: sz + 2.8, radius: 0.45, height: 5 },
      { x: sx + 2.8, y: baseY, z: sz + 2.8, radius: 0.45, height: 5 }
    );
  }

  /**
   * 9. Sunken Megalith Circle (-245, -210) + Ravine Cloud-Bridge (-188,-162 -> -214,-184).
   */
  private buildMegalithCircleAndSkyBridge(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const mx = -245;
    const mz = -210;
    const baseY = getTerrainHeight(mx, mz);
    const circle = new THREE.Group();
    circle.position.set(mx, baseY - 0.15, mz);

    const stoneMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x6f778a, accentColor: 0x456e52, brushMap: brushes.barkSmearMap, brushScale: 0.36, rimStrength: 0.32 }));
    const runeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7af2e4, accentColor: 0xe6fffc, emissiveColor: 0x4ae8d8, emissiveStrength: 1.0, nightEmissiveBoost: 3.2, brushMap: brushes.impastoMap, brushScale: 0.9, rimStrength: 0.55 }));

    const count = 9;
    const rad = 11.5;
    const stonePositions: Array<{ sx: number; sz: number; h: number; ang: number }> = [];
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const sx = Math.cos(ang) * rad;
      const sz = Math.sin(ang) * rad;
      const h = 4.6 + (i % 3) * 1.2;
      stonePositions.push({ sx, sz, h, ang });
      addPaintedMesh(circle, createSculptedStoneBlock(1.85, 0.72, 1.55, 3, 2, 3, 0.05, 58 + i), stoneMat, this.bag, {
        position: [sx, 0.25, sz],
        rotation: [0, -ang, 0],
      });
      addPaintedMesh(circle, createSculptedStoneBlock(1.48, h, 1.18, 4, 8, 4, 0.08, 60 + i * 2.1), stoneMat, this.bag, {
        position: [sx, h * 0.46 + 0.2, sz],
        rotation: [(i % 2 === 0 ? 0.04 : -0.03), -ang, 0],
      });
      addPaintedMesh(circle, createChamferedBeamGeometry(1.52, 0.26, 1.22, 0.03), runeMat, this.bag, {
        position: [sx, h * 0.54 + 0.2, sz],
        rotation: [0, -ang, 0],
        castShadow: false,
      });
      this.staticColliders.push({ x: mx + sx, y: baseY, z: mz + sz, radius: 1.0, height: h });
    }

    // Sculpted trilithon lintel capstones spanning three standing pairs
    for (const pairIdx of [0, 3, 6]) {
      const a = stonePositions[pairIdx];
      const b = stonePositions[(pairIdx + 1) % count];
      const midX = (a.sx + b.sx) * 0.5;
      const midZ = (a.sz + b.sz) * 0.5;
      const spanLen = Math.hypot(b.sx - a.sx, b.sz - a.sz) + 2.1;
      const yaw = Math.atan2(-(b.sz - a.sz), b.sx - a.sx);
      const topY = Math.min(a.h, b.h) + 0.52;
      addPaintedMesh(circle, createSculptedStoneBlock(spanLen, 0.88, 1.52, 6, 2, 3, 0.06, 75 + pairIdx), stoneMat, this.bag, {
        position: [midX, topY, midZ],
        rotation: [0, yaw, 0],
      });
    }

    // 2-tier ritual center dais with inlaid sun-rune ring & perimeter beacon crystals
    addPaintedMesh(circle, new THREE.CylinderGeometry(3.2, 3.6, 0.42, 24), stoneMat, this.bag, { position: [0, 0.21, 0] });
    addPaintedMesh(circle, new THREE.CylinderGeometry(2.45, 2.75, 0.34, 24), stoneMat, this.bag, { position: [0, 0.54, 0] });
    const runeDiskRing = this.bag.add(new THREE.TorusGeometry(1.85, 0.075, 8, 32));
    runeDiskRing.rotateX(Math.PI * 0.5);
    addPaintedMesh(circle, runeDiskRing, runeMat, this.bag, { position: [0, 0.72, 0], castShadow: false });
    const smallCrystalGeo = this.bag.add(new THREE.OctahedronGeometry(0.28, 0));
    for (let c = 0; c < 3; c++) {
      const cAng = (c / 3) * Math.PI * 2 + 0.3;
      addPaintedMesh(circle, smallCrystalGeo, runeMat, this.bag, {
        position: [Math.cos(cAng) * 2.15, 0.92, Math.sin(cAng) * 2.15],
        scale: [0.85, 1.65, 0.85],
        castShadow: false,
      });
    }
    this.group.add(circle);

    // Suspended Cloud-Bridge: chamfered planks, side stringers, turned posts, catenary ropes, lanterns & stone abutments
    const [ax, az] = SKY_BRIDGE_A;
    const [bx, bz] = SKY_BRIDGE_B;
    const dx = bx - ax;
    const dz = bz - az;
    const bridgeYaw = Math.atan2(-dz, dx);
    const woodMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x805536, accentColor: 0xb0804f, brushMap: brushes.barkSmearMap, brushScale: 0.65, rimStrength: 0.28 }));
    const ropeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xd9be84, accentColor: 0xa6834c, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.24 }));
    const ironMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x353b4a, accentColor: 0x616c82, brushMap: brushes.impastoMap, brushScale: 1.5, rimStrength: 0.42 }));
    const amberLanternMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe07a, accentColor: 0xfff8dc, emissiveColor: 0xffb33d, emissiveStrength: 1.0, nightEmissiveBoost: 3.0, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.6 }));

    const skyBridge = new THREE.Group();
    const plankGeo = this.bag.add(createChamferedBeamGeometry(0.92, 0.16, 3.16, 0.022));
    const postGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.14, -0.78), new THREE.Vector2(0.11, -0.4), new THREE.Vector2(0.10, 0.62), new THREE.Vector2(0.15, 0.74), new THREE.Vector2(0.08, 0.88), new THREE.Vector2(0, 0.92)],
        12
      )
    );
    const lanternFrameGeo = this.bag.add(createLanternHousingGeometry(0.17, 0.36, 6));
    const lanternCoreGeo = this.bag.add(new THREE.OctahedronGeometry(0.11, 1));
    const ropeDropGeo = this.bag.add(new THREE.CylinderGeometry(0.024, 0.024, 1.28, 6));
    const planks = 30;
    const ropeTopA: THREE.Vector3[] = [];
    const ropeTopB: THREE.Vector3[] = [];
    const ropeMidA: THREE.Vector3[] = [];
    const ropeMidB: THREE.Vector3[] = [];
    const deckEdgeA: THREE.Vector3[] = [];
    const deckEdgeB: THREE.Vector3[] = [];
    const perpX = Math.sin(bridgeYaw) * 1.48;
    const perpZ = Math.cos(bridgeYaw) * 1.48;

    for (let i = 0; i < planks; i++) {
      const t = i / (planks - 1);
      const px = ax + dx * t;
      const pz = az + dz * t;
      const py = SKY_BRIDGE_BASE_Y + Math.sin(t * Math.PI) * 1.35 - 0.08;
      addPaintedMesh(skyBridge, plankGeo, woodMat, this.bag, { position: [px, py, pz], rotation: [0, bridgeYaw, 0] });
      ropeTopA.push(new THREE.Vector3(px + perpX, py + 1.36, pz + perpZ));
      ropeTopB.push(new THREE.Vector3(px - perpX, py + 1.36, pz - perpZ));
      ropeMidA.push(new THREE.Vector3(px + perpX, py + 0.72, pz + perpZ));
      ropeMidB.push(new THREE.Vector3(px - perpX, py + 0.72, pz - perpZ));
      deckEdgeA.push(new THREE.Vector3(px + perpX * 0.94, py + 0.08, pz + perpZ * 0.94));
      deckEdgeB.push(new THREE.Vector3(px - perpX * 0.94, py + 0.08, pz - perpZ * 0.94));

      if (i % 5 === 0 || i === planks - 1) {
        addPaintedMesh(skyBridge, postGeo, woodMat, this.bag, { position: [px + perpX, py + 0.72, pz + perpZ] });
        addPaintedMesh(skyBridge, postGeo, woodMat, this.bag, { position: [px - perpX, py + 0.72, pz - perpZ] });
        if (i === 0 || i === 10 || i === 20 || i === planks - 1) {
          for (const side of [-1, 1]) {
            const lx = px + side * perpX;
            const lz = pz + side * perpZ;
            addPaintedMesh(skyBridge, lanternFrameGeo, ironMat, this.bag, { position: [lx, py + 1.82, lz], castShadow: false });
            addPaintedMesh(skyBridge, lanternCoreGeo, amberLanternMat, this.bag, { position: [lx, py + 1.80, lz], castShadow: false });
            this.addLanternHalo(skyBridge, lx, py + 1.80, lz, 1.15);
          }
        }
      } else if (i % 2 === 1) {
        addPaintedMesh(skyBridge, ropeDropGeo, ropeMat, this.bag, { position: [px + perpX, py + 0.72, pz + perpZ], castShadow: false });
        addPaintedMesh(skyBridge, ropeDropGeo, ropeMat, this.bag, { position: [px - perpX, py + 0.72, pz - perpZ], castShadow: false });
      }
    }
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeTopA), 36, 0.056, 8, false), ropeMat, this.bag, { castShadow: false });
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeTopB), 36, 0.056, 8, false), ropeMat, this.bag, { castShadow: false });
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeMidA), 32, 0.036, 7, false), ropeMat, this.bag, { castShadow: false });
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeMidB), 32, 0.036, 7, false), ropeMat, this.bag, { castShadow: false });
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(deckEdgeA), 32, 0.075, 8, false), woodMat, this.bag);
    addPaintedMesh(skyBridge, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(deckEdgeB), 32, 0.075, 8, false), woodMat, this.bag);

    // Mossy stone anchor abutment pylons flanking both ends cleanly outside walkway width
    const abutmentGeo = this.bag.add(createSculptedStoneBlock(1.25, 2.8, 1.25, 3, 4, 3, 0.05, 88));
    const abPerpX = Math.sin(bridgeYaw) * 2.15;
    const abPerpZ = Math.cos(bridgeYaw) * 2.15;
    for (const [ex, ez] of [SKY_BRIDGE_A, SKY_BRIDGE_B]) {
      for (const side of [-1, 1]) {
        addPaintedMesh(skyBridge, abutmentGeo, stoneMat, this.bag, {
          position: [ex + side * abPerpX, SKY_BRIDGE_BASE_Y - 0.55, ez + side * abPerpZ],
          rotation: [0, bridgeYaw, 0],
        });
      }
    }
    this.group.add(skyBridge);
  }

  /**
   * Rich painted ruins, Guardian Fox shrines, luminous crystal spires, traveler arbors,
   * painter camps, and fairy rings distributed through every biome beyond Spawn.
   */
  private buildWorldArtifacts(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const stoneMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7a8191, accentColor: 0x48784e, brushMap: brushes.barkSmearMap, brushScale: 0.42, rimStrength: 0.32 }));
    const woodMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x785134, accentColor: 0x4f3525, brushMap: brushes.barkSmearMap, brushScale: 0.55, rimStrength: 0.28 }));
    const roofMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x456352, accentColor: 0x739c62, brushMap: brushes.impastoMap, brushScale: 0.72, rimStrength: 0.36 }));
    const vermilionMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xc9422e, accentColor: 0xeb7052, brushMap: brushes.impastoMap, brushScale: 0.8, rimStrength: 0.4 }));
    const amberGlowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe07a, accentColor: 0xfff8de, emissiveColor: 0xffb33d, emissiveStrength: 1.0, nightEmissiveBoost: 3.0, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.6 }));
    const crystalTealMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x3ef0db, accentColor: 0xdcfcf8, emissiveColor: 0x26d9c4, emissiveStrength: 0.85, nightEmissiveBoost: 3.2, brushMap: brushes.impastoMap, brushScale: 0.9, rimStrength: 0.62 }));
    const crystalVioletMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xb16ef5, accentColor: 0xf4dcff, emissiveColor: 0x9b54eb, emissiveStrength: 0.82, nightEmissiveBoost: 3.2, brushMap: brushes.impastoMap, brushScale: 0.9, rimStrength: 0.62 }));
    const canvasArtMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xf5d693, accentColor: 0x74a3cf, emissiveColor: 0xffcb78, emissiveStrength: 0.18, nightEmissiveBoost: 1.4, brushMap: brushes.impastoMap, brushScale: 1.5, rimStrength: 0.35 }));
    const flameMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xff9d2e, accentColor: 0xfff3a8, emissiveColor: 0xff7722, emissiveStrength: 1.3, nightEmissiveBoost: 2.6, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.5 }));

    // 1. Mossy Ruined Stone Arches with Fluted Columns, Voussoir Keystones & Floating Rune Crystals
    const archSpots: Array<[number, number, number]> = [
      [82, 46, 0.45],
      [-24, -52, -0.35],
      [18, -98, 0.82],
      [-118, 112, 0.62],
      [138, 102, -0.52],
      [-92, -110, 0.25],
      [78, -42, -0.78],
      [-148, 56, 1.1],
    ];
    const plinthBlockGeo = this.bag.add(createSculptedStoneBlock(1.48, 0.56, 1.48, 3, 2, 3, 0.035, 50));
    const colGeo = this.bag.add(createFlutedColumnGeometry(0.62, 0.52, 3.45, 10, 0.028, 28, 10, 51));
    const impostGeo = this.bag.add(createSculptedStoneBlock(1.36, 0.42, 1.36, 3, 2, 3, 0.035, 52));
    const archVoussoirGeo = this.bag.add(createVoussoirBlockGeometry(0.64, 0.88, 0.72, 1.18, 0.024, 0.014, 53));
    const archKeyGeo = this.bag.add(createVoussoirBlockGeometry(0.72, 1.04, 0.96, 1.36, 0.026, 0.014, 54));
    const runeGeo = this.bag.add(new THREE.OctahedronGeometry(0.16, 1));
    runeGeo.scale(0.6, 4.4, 0.9);
    const archCrystalGeo = this.bag.add(new THREE.OctahedronGeometry(0.32, 1));
    const archRingGeo = this.bag.add(new THREE.TorusGeometry(0.56, 0.048, 8, 20));
    const fallenDrumGeo = this.bag.add(createFlutedColumnGeometry(0.52, 0.52, 1.25, 10, 0.025, 22, 5, 55));

    for (const [ax, az, rot] of archSpots) {
      const ay = getTerrainHeight(ax, az);
      const g = new THREE.Group();
      g.position.set(ax, ay - 0.12, az);
      g.rotation.y = rot;
      addPaintedMesh(g, plinthBlockGeo, stoneMat, this.bag, { position: [-2.0, 0.28, 0] });
      addPaintedMesh(g, plinthBlockGeo, stoneMat, this.bag, { position: [2.0, 0.28, 0] });
      addPaintedMesh(g, colGeo, stoneMat, this.bag, { position: [-2.0, 2.26, 0], rotation: [0, 0, 0.03] });
      addPaintedMesh(g, colGeo, stoneMat, this.bag, { position: [2.0, 2.26, 0], rotation: [0, 0, -0.025] });
      addPaintedMesh(g, impostGeo, stoneMat, this.bag, { position: [-2.0, 4.12, 0] });
      addPaintedMesh(g, impostGeo, stoneMat, this.bag, { position: [2.0, 4.12, 0] });

      for (let v = 0; v < 7; v++) {
        const vt = (v + 0.5) / 7;
        const ang = Math.PI * (1 - vt);
        const isKey = v === 3;
        const rad = isKey ? 2.08 : 2.0;
        addPaintedMesh(g, isKey ? archKeyGeo : archVoussoirGeo, stoneMat, this.bag, {
          position: [Math.cos(ang) * rad, 4.28 + Math.sin(ang) * rad, 0],
          rotation: [0, 0, ang - Math.PI * 0.5],
        });
      }

      addPaintedMesh(g, runeGeo, crystalTealMat, this.bag, { position: [-1.48, 2.25, 0], castShadow: false });
      addPaintedMesh(g, runeGeo, crystalTealMat, this.bag, { position: [1.48, 2.25, 0], castShadow: false });
      addPaintedMesh(g, archCrystalGeo, crystalTealMat, this.bag, { position: [0, 5.18, 0], scale: [0.85, 1.45, 0.85], castShadow: false });
      addPaintedMesh(g, archRingGeo, stoneMat, this.bag, { position: [0, 5.18, 0], rotation: [Math.PI * 0.35, 0.4, 0] });
      addPaintedMesh(g, fallenDrumGeo, stoneMat, this.bag, { position: [3.2, 0.45, 1.3], rotation: [Math.PI * 0.46, 0.4, 0.15] });
      this.group.add(g);

      const c = Math.cos(rot);
      const s = Math.sin(rot);
      this.staticColliders.push(
        { x: ax - 2.0 * c, y: ay, z: az + 2.0 * s, radius: 0.65, height: 4.2 },
        { x: ax + 2.0 * c, y: ay, z: az - 2.0 * s, radius: 0.65, height: 4.2 }
      );
    }

    // 2. Guardian Spirit Shrines with sculpted fox-jizō statues, vermilion sashes & stone lantern hoods
    const shrineSpots: Array<[number, number, number]> = [
      [42, 18, -0.8],
      [78, 60, -0.4],
      [92, 22, 0.3],
      [-76, 84, 0.75],
      [-158, 142, 0.55],
      [28, -58, -1.1],
      [12, -125, 0.1],
      [18, -205, -0.25],
      [158, 114, -0.65],
      [164, 154, -0.4],
    ];
    const plinthGeo = this.bag.add(createSculptedStoneBlock(1.42, 0.72, 1.42, 3, 2, 3, 0.04, 71));
    const plinthCapGeo = this.bag.add(createSculptedStoneBlock(1.56, 0.24, 1.56, 3, 1, 3, 0.03, 72));
    const statueGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.46, -0.58),
          new THREE.Vector2(0.36, -0.25),
          new THREE.Vector2(0.28, 0.14),
          new THREE.Vector2(0.18, 0.28),
          new THREE.Vector2(0.26, 0.44),
          new THREE.Vector2(0.16, 0.60),
          new THREE.Vector2(0.0, 0.65),
        ],
        18
      )
    );
    const foxEarGeo = this.bag.add(new THREE.ConeGeometry(0.085, 0.24, 8));
    const bibGeo = this.bag.add(new THREE.TorusGeometry(0.26, 0.075, 8, 18));
    bibGeo.rotateX(Math.PI * 0.5);
    const beadGeo = this.bag.add(new THREE.OctahedronGeometry(0.22, 1));
    const shrineHoodGeo = this.bag.add(createCurvedPagodaRoofGeometry(0.56, 0.34, 16, 5));
    const shrineStrutGeo = this.bag.add(createChamferedBeamGeometry(0.06, 0.42, 0.06, 0.01));
    for (const [sx, sz, rot] of shrineSpots) {
      const sy = getTerrainHeight(sx, sz);
      const sg = new THREE.Group();
      sg.position.set(sx, sy - 0.08, sz);
      sg.rotation.y = rot;
      addPaintedMesh(sg, plinthGeo, stoneMat, this.bag, { position: [0, 0.36, 0] });
      addPaintedMesh(sg, plinthCapGeo, stoneMat, this.bag, { position: [0, 0.80, 0] });
      addPaintedMesh(sg, statueGeo, stoneMat, this.bag, { position: [0, 1.52, 0] });
      addPaintedMesh(sg, foxEarGeo, stoneMat, this.bag, { position: [-0.14, 2.16, 0], rotation: [0, 0, 0.24] });
      addPaintedMesh(sg, foxEarGeo, stoneMat, this.bag, { position: [0.14, 2.16, 0], rotation: [0, 0, -0.24] });
      addPaintedMesh(sg, bibGeo, vermilionMat, this.bag, { position: [0, 1.70, 0] });
      addPaintedMesh(sg, beadGeo, amberGlowMat, this.bag, { position: [0, 1.18, 0.56], castShadow: false });
      for (const ox of [-0.16, 0.16]) {
        addPaintedMesh(sg, shrineStrutGeo, stoneMat, this.bag, { position: [ox, 1.18, 0.56], castShadow: false });
      }
      addPaintedMesh(sg, shrineHoodGeo, stoneMat, this.bag, { position: [0, 1.46, 0.56] });
      this.addLanternHalo(sg, 0, 1.18, 0.56, 1.05);
      this.group.add(sg);
      this.staticColliders.push({ x: sx, y: sy, z: sz, radius: 0.78, height: 2.3 });
    }

    // 3. Glowing Hexagonal Faceted Quartz Crystal Clusters on mossy stone beds with floating shard rings
    const crystalSpots: Array<[number, number, boolean]> = [
      [-64, -44, true],
      [-32, -88, false],
      [-8, -118, true],
      [-188, 152, false],
      [98, 38, true],
      [52, 74, false],
      [-155, -142, true],
      [-230, -182, false],
      [212, 92, false],
      [-58, 92, true],
    ];
    const crystalBedGeo = this.bag.add(createChiseledRockGeometry(2, 62.4, 0.42));
    const spireGeo = this.bag.add(
      new THREE.LatheGeometry(
        [
          new THREE.Vector2(0.32, 0.0),
          new THREE.Vector2(0.38, 1.55),
          new THREE.Vector2(0.24, 2.05),
          new THREE.Vector2(0.0, 2.48),
        ],
        6
      )
    );
    const shardGeo = this.bag.add(new THREE.OctahedronGeometry(0.18, 0));
    for (let i = 0; i < crystalSpots.length; i++) {
      const [cx, cz, teal] = crystalSpots[i];
      const cy = getTerrainHeight(cx, cz);
      const cg = new THREE.Group();
      cg.position.set(cx, cy - 0.1, cz);
      const mat = teal ? crystalTealMat : crystalVioletMat;
      addPaintedMesh(cg, crystalBedGeo, stoneMat, this.bag, { position: [0, 0.14, 0], scale: [1.15, 0.85, 1.05] });
      addPaintedMesh(cg, spireGeo, mat, this.bag, { position: [0, 0.1, 0], rotation: [0.1, i, -0.08], scale: [1.1, 1.25, 1.1], castShadow: false });
      addPaintedMesh(cg, spireGeo, mat, this.bag, { position: [0.55, 0.05, 0.25], rotation: [0.28, i + 1, -0.35], scale: [0.75, 0.8, 0.75], castShadow: false });
      addPaintedMesh(cg, spireGeo, mat, this.bag, { position: [-0.48, 0.05, -0.3], rotation: [-0.25, i + 2, 0.32], scale: [0.8, 0.9, 0.8], castShadow: false });
      addPaintedMesh(cg, spireGeo, mat, this.bag, { position: [0.22, 0.02, -0.45], rotation: [-0.32, i + 3, -0.2], scale: [0.52, 0.58, 0.52], castShadow: false });
      addPaintedMesh(cg, shardGeo, mat, this.bag, { position: [0, 3.48, 0], scale: [0.8, 1.65, 0.8], castShadow: false });
      this.group.add(cg);
      this.staticColliders.push({ x: cx, y: cy, z: cz, radius: 0.9, height: 2.5 });
    }

    // 4. Cozy Traveler Resting Arbors with carved corbels, solid-eave pagoda roof, slatted benches & lanterns
    const arborSpots: Array<[number, number, number]> = [
      [84, 34, -0.6],
      [-115, 103, 0.65],
      [20, -170, 0.12],
      [127, 87, -0.45],
      [-140, -141, 0.85],
    ];
    const postGeo = this.bag.add(createChamferedBeamGeometry(0.28, 3.2, 0.28, 0.028));
    const postBaseGeo = this.bag.add(createSculptedStoneBlock(0.52, 0.34, 0.52, 2, 1, 2, 0.025, 76));
    const arborCorbelGeo = this.bag.add(createCarvedCorbelGeometry(0.16, 0.52, 0.44));
    const arborRoofGeo = this.bag.add(createCurvedPagodaRoofGeometry(2.85, 1.55, 24, 8));
    const arborLanternGeo = this.bag.add(createLanternHousingGeometry(0.20, 0.42, 6));
    const benchPlankGeo = this.bag.add(createChamferedBeamGeometry(2.28, 0.12, 0.68, 0.02));
    const benchLegGeo = this.bag.add(createChamferedBeamGeometry(0.18, 0.56, 0.56, 0.02));
    const signPostGeo = this.bag.add(createChamferedBeamGeometry(0.18, 2.2, 0.18, 0.02));
    const signBoardGeo = this.bag.add(createChamferedBeamGeometry(1.18, 0.34, 0.10, 0.015));
    const arborBeamGeo = this.bag.add(createChamferedBeamGeometry(3.48, 0.20, 0.22, 0.02));
    for (const [rx, rz, rot] of arborSpots) {
      const ry = getTerrainHeight(rx, rz);
      const ag = new THREE.Group();
      ag.position.set(rx, ry - 0.05, rz);
      ag.rotation.y = rot;
      const cosA = Math.cos(rot);
      const sinA = Math.sin(rot);
      for (const px of [-1.6, 1.6]) {
        for (const pz of [-1.4, 1.4]) {
          addPaintedMesh(ag, postBaseGeo, stoneMat, this.bag, { position: [px, 0.16, pz] });
          addPaintedMesh(ag, postGeo, woodMat, this.bag, { position: [px, 1.72, pz] });
          addPaintedMesh(ag, arborCorbelGeo, woodMat, this.bag, { position: [px, 3.04, pz + (pz > 0 ? -0.28 : 0.28)], rotation: [0, pz > 0 ? Math.PI : 0, 0] });
          this.staticColliders.push({
            x: rx + px * cosA + pz * sinA,
            y: ry,
            z: rz - px * sinA + pz * cosA,
            radius: 0.24,
            height: 3.2,
          });
        }
      }
      addPaintedMesh(ag, arborBeamGeo, woodMat, this.bag, { position: [0, 3.28, -1.4] });
      addPaintedMesh(ag, arborBeamGeo, woodMat, this.bag, { position: [0, 3.28, 1.4] });
      addPaintedMesh(ag, arborRoofGeo, roofMat, this.bag, { position: [0, 3.92, 0] });
      addPaintedMesh(ag, benchPlankGeo, woodMat, this.bag, { position: [0, 0.62, -0.78] });
      addPaintedMesh(ag, benchLegGeo, stoneMat, this.bag, { position: [-0.82, 0.30, -0.78] });
      addPaintedMesh(ag, benchLegGeo, stoneMat, this.bag, { position: [0.82, 0.30, -0.78] });
      addPaintedMesh(ag, arborLanternGeo, woodMat, this.bag, { position: [0, 2.75, 0.9] });
      addPaintedMesh(ag, beadGeo, amberGlowMat, this.bag, { position: [0, 2.72, 0.9], scale: [0.58, 0.58, 0.58], castShadow: false });
      this.addLanternHalo(ag, 0, 2.72, 0.9, 1.25);
      addPaintedMesh(ag, signPostGeo, woodMat, this.bag, { position: [2.4, 1.10, 1.8] });
      addPaintedMesh(ag, signBoardGeo, canvasArtMat, this.bag, { position: [2.4, 1.82, 1.8], rotation: [0, 0.28, 0.04] });
      this.group.add(ag);
      if (PERF_FLAGS.feat_anim_smart_sitting) {
        const sx = rx - 0.78 * sinA;
        const sz = rz - 0.78 * cosA;
        this.smartSeats.push({
          id: `arbor_bench_${arborSpots.indexOf([rx, rz, rot]) >= 0 ? arborSpots.indexOf([rx, rz, rot]) : Math.round(rx)}_${Math.round(rz)}`,
          label: 'Traveler Arbor Bench',
          x: sx,
          y: ry,
          z: sz,
          seatHeightY: ry - 0.05 + 0.68,
          facingYaw: rot + Math.PI,
          kind: 'bench',
        });
      }
    }

    if (PERF_FLAGS.feat_anim_smart_sitting) {
      // Cozy Meadow Overlook Bench beside Spawn Trail + Creekside Gazebo Overlook Bench + Trail Shrine Meditation Step
      const customBenches: Array<{ id: string; label: string; x: number; z: number; rotY: number; facingYaw: number }> = [
        { id: 'spawn_meadow_bench', label: 'Meadow Trail Bench', x: 5.8, z: 22.0, rotY: 0.14, facingYaw: 0.14 },
        { id: 'inn_porch_bench', label: 'Meadowbrook Inn Bench', x: -20.2, z: 23.6, rotY: 2.35, facingYaw: 2.35 + Math.PI },
        { id: 'gazebo_overlook_bench', label: 'Creekside Gazebo Bench', x: 20.6, z: 8.2, rotY: 1.05, facingYaw: 1.05 + Math.PI },
      ];
      for (const b of customBenches) {
        const by = getTerrainHeight(b.x, b.z);
        const bg = new THREE.Group();
        bg.position.set(b.x, by - 0.02, b.z);
        bg.rotation.y = b.rotY;
        addPaintedMesh(bg, benchPlankGeo, woodMat, this.bag, { position: [0, 0.50, 0] });
        addPaintedMesh(bg, benchLegGeo, stoneMat, this.bag, { position: [-0.82, 0.22, 0] });
        addPaintedMesh(bg, benchLegGeo, stoneMat, this.bag, { position: [0.82, 0.22, 0] });
        this.group.add(bg);
        this.staticColliders.push({ x: b.x, y: by, z: b.z, radius: 0.72, height: 0.7 });
        this.smartSeats.push({
          id: b.id,
          label: b.label,
          x: b.x,
          y: by,
          z: b.z,
          seatHeightY: by - 0.02 + 0.56,
          facingYaw: b.facingYaw,
          kind: 'bench',
        });
      }

      const stepX = 109.5;
      const stepZ = 82.8;
      const stepY = getTerrainHeight(stepX, stepZ);
      const stepGeo = this.bag.add(createSculptedStoneBlock(1.4, 0.36, 0.9, 2, 1, 2, 0.02, 77));
      addPaintedMesh(this.group, stepGeo, stoneMat, this.bag, {
        position: [stepX, stepY + 0.16, stepZ],
        rotation: [0, 0.42, 0],
      });
      this.smartSeats.push({
        id: 'sakura_shrine_step',
        label: 'Shrine Meditation Stone',
        x: stepX,
        y: stepY,
        z: stepZ,
        seatHeightY: stepY + 0.34,
        facingYaw: Math.atan2(-(107 - stepX), -(81 - stepZ)),
        kind: 'step',
      });
    }

    // 5. Plein-Air Painter's Campsites with ringed stone firepit, cooking tripod & framed canvas
    const campSpots: Array<[number, number, number]> = [
      [172, 122, -0.5],
      [30, -34, 0.9],
      [34, -276, 0.25],
    ];
    const logGeo = this.bag.add(new THREE.CylinderGeometry(0.14, 0.16, 1.35, 10));
    logGeo.rotateZ(Math.PI * 0.5);
    const pitStoneGeo = this.bag.add(createChiseledRockGeometry(1, 88.1, 0.72));
    const flameGeo = this.bag.add(new THREE.ConeGeometry(0.32, 0.85, 12));
    const tripodPoleGeo = this.bag.add(new THREE.CylinderGeometry(0.04, 0.05, 1.95, 8));
    const potGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.0, -0.18), new THREE.Vector2(0.24, -0.12), new THREE.Vector2(0.26, 0.06), new THREE.Vector2(0.20, 0.16), new THREE.Vector2(0.24, 0.20)],
        14
      )
    );
    const potMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x2c303a, accentColor: 0x4e5466, brushMap: brushes.impastoMap, brushScale: 1.5, rimStrength: 0.42 }));
    const easelLegGeo = this.bag.add(createChamferedBeamGeometry(0.10, 2.08, 0.10, 0.012));
    const easelCanvasGeo = this.bag.add(createChamferedBeamGeometry(1.22, 0.92, 0.09, 0.015));
    for (let i = 0; i < campSpots.length; i++) {
      const [kx, kz, rot] = campSpots[i];
      const ky = getTerrainHeight(kx, kz);
      const cg = new THREE.Group();
      cg.position.set(kx, ky - 0.05, kz);
      cg.rotation.y = rot;

      for (let st = 0; st < 10; st++) {
        const ang = (st / 10) * Math.PI * 2;
        addPaintedMesh(cg, pitStoneGeo, stoneMat, this.bag, { position: [Math.cos(ang) * 0.78, 0.12, Math.sin(ang) * 0.78], rotation: [0, st * 1.1, 0], scale: [0.24, 0.18, 0.22] });
      }
      addPaintedMesh(cg, logGeo, woodMat, this.bag, { position: [0, 0.18, 0], rotation: [0, 0.4, 0] });
      addPaintedMesh(cg, logGeo, woodMat, this.bag, { position: [0, 0.18, 0], rotation: [0, -0.6, 0] });
      for (let tp = 0; tp < 3; tp++) {
        const tAng = (tp / 3) * Math.PI * 2 + 0.4;
        addPaintedMesh(cg, tripodPoleGeo, woodMat, this.bag, {
          position: [Math.cos(tAng) * 0.48, 0.85, Math.sin(tAng) * 0.48],
          rotation: [Math.sin(tAng) * 0.34, 0, -Math.cos(tAng) * 0.34],
        });
      }
      addPaintedMesh(cg, potGeo, potMat, this.bag, { position: [0, 1.05, 0] });
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(0, 0.52, 0);
      cg.add(flame);
      this.campfireFlames.push({ mesh: flame, baseY: 0.52, phase: i * 1.4 });
      this.campfirePositions.push(new THREE.Vector3(kx, ky + 0.55, kz));
      this.addLanternHalo(cg, 0, 0.65, 0, 1.55);

      addPaintedMesh(cg, easelLegGeo, woodMat, this.bag, { position: [2.05, 0.95, -0.68], rotation: [-0.2, -0.4, 0.14] });
      addPaintedMesh(cg, easelLegGeo, woodMat, this.bag, { position: [2.35, 0.95, -0.52], rotation: [-0.2, -0.4, -0.14] });
      addPaintedMesh(cg, easelLegGeo, woodMat, this.bag, { position: [2.15, 0.92, -0.10], rotation: [0.32, -0.4, 0] });
      addPaintedMesh(cg, easelCanvasGeo, woodMat, this.bag, { position: [2.2, 1.38, -0.5], rotation: [-0.18, -0.4, 0] });
      addPaintedMesh(cg, new THREE.BoxGeometry(1.06, 0.76, 0.11), canvasArtMat, this.bag, { position: [2.2, 1.38, -0.5], rotation: [-0.18, -0.4, 0] });
      addPaintedMesh(cg, benchPlankGeo, woodMat, this.bag, { position: [-1.8, 0.52, 0.5], rotation: [0, 0.8, 0] });
      addPaintedMesh(cg, benchLegGeo, stoneMat, this.bag, { position: [-2.25, 0.24, 0.98], rotation: [0, 0.8, 0] });
      addPaintedMesh(cg, benchLegGeo, stoneMat, this.bag, { position: [-1.35, 0.24, 0.02], rotation: [0, 0.8, 0] });
      this.group.add(cg);
      if (PERF_FLAGS.feat_anim_smart_sitting) {
        const cosC = Math.cos(rot);
        const sinC = Math.sin(rot);
        const sbX = kx + -1.8 * cosC + 0.5 * sinC;
        const sbZ = kz - -1.8 * sinC + 0.5 * cosC;
        this.smartSeats.push({
          id: `camp_log_${i}`,
          label: 'Campfire Timber Bench',
          x: sbX,
          y: ky,
          z: sbZ,
          seatHeightY: ky - 0.05 + 0.58,
          facingYaw: Math.atan2(-(kx - sbX), -(kz - sbZ)),
          kind: 'log',
        });
      }
    }

    // 6. Undulating Fairy-Ring Toadstools with underside gill collars scattered beneath biome canopies
    const ringRng = new SeededRandom(31415);
    const mushStemGeo = this.bag.add(new THREE.CylinderGeometry(0.06, 0.09, 0.35, 10));
    mushStemGeo.translate(0, 0.175, 0);
    const mushCapGeo = this.bag.add(
      createPleatedLatheGeometry(
        [
          new THREE.Vector2(0.0, 0.14),
          new THREE.Vector2(0.14, 0.12),
          new THREE.Vector2(0.25, 0.02),
          new THREE.Vector2(0.22, -0.02),
        ],
        16,
        0.014,
        6
      )
    );
    const mushGillGeo = this.bag.add(new THREE.CylinderGeometry(0.20, 0.07, 0.05, 14));
    const ringCenters: Array<[number, number]> = [
      [48, 34],
      [82, 12],
      [-28, -48],
      [-72, -32],
      [-148, 124],
      [-196, 156],
      [154, 152],
      [284, 134],
      [-8, -162],
      [-218, -196],
    ];
    for (const [rx, rz] of ringCenters) {
      const nMush = 7;
      for (let m = 0; m < nMush; m++) {
        const ang = (m / nMush) * Math.PI * 2 + ringRng.range(-0.18, 0.18);
        const rad = ringRng.range(2.2, 3.1);
        const mx = rx + Math.cos(ang) * rad;
        const mz = rz + Math.sin(ang) * rad;
        const my = getTerrainHeight(mx, mz);
        const mg = new THREE.Group();
        mg.position.set(mx, my - 0.02, mz);
        const sc = ringRng.range(0.8, 1.45);
        mg.scale.setScalar(sc);
        addPaintedMesh(mg, mushStemGeo, crystalTealMat, this.bag, { castShadow: false });
        addPaintedMesh(mg, mushGillGeo, crystalTealMat, this.bag, { position: [0, 0.36, 0], castShadow: false });
        addPaintedMesh(mg, mushCapGeo, m % 2 === 0 ? crystalVioletMat : amberGlowMat, this.bag, { position: [0, 0.38, 0], castShadow: false });
        this.group.add(mg);
      }
    }
  }

  private buildWindUpdraftVortices(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const useSubtleRibbons = PERF_FLAGS.feat_waterfall_multilayer_mist;
    const ringGeo = this.bag.add(
      useSubtleRibbons
        ? new THREE.TorusGeometry(2.55, 0.035, 5, 28, Math.PI * 1.35)
        : new THREE.TorusGeometry(2.6, 0.09, 6, 28)
    );
    ringGeo.rotateX(Math.PI * 0.5);
    const windMat: THREE.Material = useSubtleRibbons
      ? this.bag.add(
          new THREE.MeshBasicMaterial({
            color: 0xaef6ee,
            transparent: true,
            opacity: 0.30,
            depthWrite: false,
            side: THREE.DoubleSide,
          })
        )
      : this.bag.add(
          createPainterlySurfaceMaterial(shared, {
            baseColor: 0x9ef8f0,
            accentColor: 0xfff8d4,
            emissiveColor: 0x62f5dc,
            emissiveStrength: 0.72,
            nightEmissiveBoost: 1.8,
            brushMap: brushes.impastoMap,
            brushScale: 1.2,
            rimStrength: 0.6,
          })
        );

    for (let u = 0; u < WORLD_UPDRAFTS.length; u++) {
      const zone = WORLD_UPDRAFTS[u];
      const baseY = getTerrainHeight(zone.x, zone.z);
      for (let r = 0; r < 3; r++) {
        const mesh = new THREE.Mesh(ringGeo, windMat);
        mesh.position.set(zone.x, baseY + 2.0 + r * 6.0, zone.z);
        mesh.scale.setScalar(zone.radius / 3.0);
        if (useSubtleRibbons) mesh.renderOrder = 3;
        this.group.add(mesh);
        this.updraftRings.push({ mesh, baseY, height: zone.height, phase: (u * 0.27 + r / 3) % 1 });
      }
    }
  }

  private buildTrailWaystones(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const stoneMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7c8291, accentColor: 0x4b784e, brushMap: brushes.barkSmearMap, brushScale: 0.65, rimStrength: 0.34 }));
    const runeMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x6cf2e3, accentColor: 0xdffcf7, emissiveColor: 0x42e8d8, emissiveStrength: 0.85, nightEmissiveBoost: 2.8, brushMap: brushes.impastoMap, brushScale: 0.9, rimStrength: 0.55 }));
    const amberGlowMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe07a, accentColor: 0xfff8dc, emissiveColor: 0xffb33d, emissiveStrength: 0.95, nightEmissiveBoost: 2.9, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.6 }));

    // Toro-strut trail waystones: stepped beveled plinth, fluted pillar, glowing rune collar, 4 chamfered struts, nested crystal+rune ring, pagoda cap & lotus finial
    const baseLowGeo = this.bag.add(createSculptedStoneBlock(1.04, 0.24, 1.04, 2, 1, 2, 0.025, 91));
    const baseTopGeo = this.bag.add(createSculptedStoneBlock(0.82, 0.22, 0.82, 2, 1, 2, 0.02, 92));
    const pillarGeo = this.bag.add(createFlutedColumnGeometry(0.28, 0.22, 1.22, 8, 0.02, 24, 10, 93));
    const collarRuneGeo = this.bag.add(new THREE.TorusGeometry(0.24, 0.032, 8, 16));
    collarRuneGeo.rotateX(Math.PI * 0.5);
    const trayGeo = this.bag.add(createSculptedStoneBlock(0.74, 0.16, 0.74, 2, 1, 2, 0.02, 94));
    const coreGeo = this.bag.add(new THREE.OctahedronGeometry(0.19, 1));
    const coreRingGeo = this.bag.add(new THREE.TorusGeometry(0.23, 0.022, 6, 16));
    const strutGeo = this.bag.add(createChamferedBeamGeometry(0.068, 0.56, 0.068, 0.012));
    const roofGeo = this.bag.add(createCurvedPagodaRoofGeometry(0.74, 0.48, 16, 6));
    const hojuGeo = this.bag.add(
      createPleatedLatheGeometry(
        [new THREE.Vector2(0.14, 0), new THREE.Vector2(0.16, 0.10), new THREE.Vector2(0.09, 0.22), new THREE.Vector2(0.0, 0.30)],
        12
      )
    );

    const waystones: Array<[number, number]> = [
      [-4.2, 20.5],
      [4.4, 14.2],
      [-4.6, 4.5],
      [5.2, -5.8],
      [-5.6, -15.5],
      [-18.5, -18.0],
      [-31.5, -14.2],
      [16.5, -12.0],
      [27.5, -6.5],
      [22.5, 16.5],
      [-105, 102],
      [-170, 148],
      [115, 88],
      [172, 138],
      [10, -140],
      [18, -225],
      [-125, -118],
      [-180, -154],
    ];

    for (let i = 0; i < waystones.length; i++) {
      const [wx, wz] = waystones[i];
      const wy = getTerrainHeight(wx, wz);
      const wGroup = new THREE.Group();
      wGroup.position.set(wx, wy - 0.08, wz);
      wGroup.rotation.y = i * 0.95;

      addPaintedMesh(wGroup, baseLowGeo, stoneMat, this.bag, { position: [0, 0.12, 0] });
      addPaintedMesh(wGroup, baseTopGeo, stoneMat, this.bag, { position: [0, 0.34, 0] });
      addPaintedMesh(wGroup, pillarGeo, stoneMat, this.bag, { position: [0, 1.04, 0] });
      addPaintedMesh(wGroup, collarRuneGeo, runeMat, this.bag, { position: [0, 1.54, 0], castShadow: false });
      addPaintedMesh(wGroup, trayGeo, stoneMat, this.bag, { position: [0, 1.72, 0] });
      addPaintedMesh(wGroup, coreGeo, amberGlowMat, this.bag, { position: [0, 2.02, 0], scale: [0.85, 1.25, 0.85], castShadow: false, receiveShadow: false });
      addPaintedMesh(wGroup, coreRingGeo, runeMat, this.bag, { position: [0, 2.02, 0], rotation: [Math.PI * 0.32, i, 0], castShadow: false });
      for (const sx of [-0.25, 0.25]) {
        for (const sz of [-0.25, 0.25]) {
          addPaintedMesh(wGroup, strutGeo, stoneMat, this.bag, { position: [sx, 2.04, sz], castShadow: false, receiveShadow: false });
        }
      }
      addPaintedMesh(wGroup, roofGeo, stoneMat, this.bag, { position: [0, 2.42, 0], receiveShadow: false });
      addPaintedMesh(wGroup, hojuGeo, stoneMat, this.bag, { position: [0, 2.68, 0], receiveShadow: false });
      this.addLanternHalo(wGroup, 0, 2.02, 0, 1.05);

      this.group.add(wGroup);
      this.staticColliders.push({ x: wx, y: wy, z: wz, radius: 0.48, height: 2.5 });
    }
  }

  private buildCollectibleOrbs(shared: SharedPainterlyUniforms, brushes: BrushTextureSet): void {
    const orbCoords: Array<[number, number]> = [
      // 12 Inner Valley Orbs
      [3.6, 11.5],
      [6, -15],
      [-12, -26],
      [-42, -12],
      [-26, -34],
      [-46, -64],
      [-62, -40],
      [25, -18],
      [42, -6],
      [34, 24],
      [76, 16],
      [14, -56],
      // 12 Outer Expanded World Orbs
      [-108, 108],    // Lavender Roadway
      [-175, 152],    // Lavender Hilltop
      [-210, 175],    // Painter's Lavender Cottage
      [122, 92],      // Maple Coast Approach
      [194, 145],     // Mirror Lake Wooden Pier
      [256, 145],     // Starlight Sakura Pavilion
      [14, -148],     // North Highland Trail
      [20, -285],     // Skyward Windmill Summit
      [46, -305],     // Observatory Overlook
      [-145, -135],   // Megalith Waypoint
      [-201, -173],   // Center of Highland Sky-Bridge
      [-245, -210],   // Center of Sunken Megalith Circle
    ];

    const coreGeo = this.bag.add(new THREE.OctahedronGeometry(0.42, 2));
    const ringGeo = this.bag.add(new THREE.TorusGeometry(0.68, 0.052, 8, 28));
    const innerRingGeo = this.bag.add(new THREE.TorusGeometry(0.52, 0.032, 6, 20));
    const orbMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0xffe478, accentColor: 0xffffff, emissiveColor: 0xffc847, emissiveStrength: 1.15, nightEmissiveBoost: 1.6, brushMap: brushes.impastoMap, brushScale: 1.2, rimStrength: 0.7 }));
    const ringMat = this.bag.add(createPainterlySurfaceMaterial(shared, { baseColor: 0x7ef2e6, accentColor: 0xfff3c4, emissiveColor: 0x5be8d8, emissiveStrength: 0.85, nightEmissiveBoost: 1.8, brushMap: brushes.impastoMap, brushScale: 1.0, rimStrength: 0.5 }));

    if (PERF_FLAGS.opt_draw_batching_culling) {
      const n = orbCoords.length;
      this.orbCoreInst = this.bag.add(new THREE.InstancedMesh(coreGeo, orbMat, n));
      this.orbRingInst = this.bag.add(new THREE.InstancedMesh(ringGeo, ringMat, n));
      this.orbInnerRingInst = this.bag.add(new THREE.InstancedMesh(innerRingGeo, orbMat, n));
      this.orbCoreInst.frustumCulled = false;
      this.orbRingInst.frustumCulled = false;
      this.orbInnerRingInst.frustumCulled = false;
      this.group.add(this.orbCoreInst, this.orbRingInst, this.orbInnerRingInst);

      const dummyHolder = new THREE.Group();
      for (let i = 0; i < n; i++) {
        const [ox, oz] = orbCoords[i];
        const baseY = getWalkableHeight(ox, oz) + 1.45;
        this.orbs.push({ id: i + 1, position: new THREE.Vector3(ox, baseY, oz), baseY, collected: false, mesh: dummyHolder, phase: i * 0.85 });
      }
      return;
    }

    for (let i = 0; i < orbCoords.length; i++) {
      const [ox, oz] = orbCoords[i];
      const baseY = getWalkableHeight(ox, oz) + 1.45;
      const holder = new THREE.Group();
      holder.position.set(ox, baseY, oz);

      holder.add(new THREE.Mesh(coreGeo, orbMat));
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI * 0.35;
      holder.add(ring);
      const innerRing = new THREE.Mesh(innerRingGeo, orbMat);
      innerRing.rotation.set(-Math.PI * 0.28, 0.6, 0);
      holder.add(innerRing);
      this.group.add(holder);

      this.orbs.push({ id: i + 1, position: new THREE.Vector3(ox, baseY, oz), baseY, collected: false, mesh: holder, phase: i * 0.85 });
    }
  }

  public update(
    time: number,
    dt: number,
    windStrength: number,
    heroPos: THREE.Vector3,
    cameraPos?: THREE.Vector3,
    nightFactor = 0
  ): {
    newlyCollected: CollectibleOrb | null;
    collectedCount: number;
  } {
    for (let i = 0; i < this.vines.length; i++) {
      const v = this.vines[i];
      const p = v.userData.phase as number;
      v.rotation.z = Math.sin(time * 1.4 + p) * 0.14 * windStrength;
      v.rotation.x = Math.cos(time * 1.1 + p * 1.3) * 0.09 * windStrength;
    }

    if (this.windmillRotor) {
      this.windmillRotor.rotation.z -= dt * 0.58 * windStrength;
    }

    for (let i = 0; i < this.chimneyPuffs.length; i++) {
      const c = this.chimneyPuffs[i];
      const life = (time * 0.28 + c.phase) % 1;
      c.mesh.position.set(c.basePos.x + life * 1.4, c.basePos.y + life * 4.5, c.basePos.z - life * 0.8);
      c.mesh.scale.setScalar(0.6 + life * 1.6);
    }

    for (let i = 0; i < this.updraftRings.length; i++) {
      const u = this.updraftRings[i];
      const life = (time * 0.55 + u.phase) % 1;
      u.mesh.position.y = u.baseY + 1.2 + life * (u.height - 2.0);
      u.mesh.rotation.y = time * 2.4 + u.phase * Math.PI * 2;
    }

    for (let i = 0; i < this.campfireFlames.length; i++) {
      const f = this.campfireFlames[i];
      const flicker = 0.85 + Math.sin(time * 9.5 + f.phase) * 0.22 + Math.cos(time * 15.2 + f.phase) * 0.12;
      f.mesh.scale.set(0.95 + (flicker - 1) * 0.4, flicker, 0.95 + (flicker - 1) * 0.4);
      f.mesh.position.y = f.baseY + (flicker - 1) * 0.15;
    }

    const haloOpacity = 0.22 + nightFactor * 0.46 + Math.sin(time * 3.1) * 0.04;
    if (this.lanternHaloMat) {
      this.lanternHaloMat.opacity = haloOpacity;
    }
    if (this.staticHaloMat) {
      this.staticHaloMat.uniforms.uOpacity.value = haloOpacity;
    }
    this.villageStructures.update(nightFactor);
    if (cameraPos) {
      for (let i = 0; i < this.lanternHalos.length; i++) {
        this.lanternHalos[i].lookAt(cameraPos);
      }
    }

    let newlyCollected: CollectibleOrb | null = null;
    let collectedCount = 0;

    if (this.orbCoreInst && this.orbRingInst && this.orbInnerRingInst) {
      let dirty = false;
      for (let i = 0; i < this.orbs.length; i++) {
        const orb = this.orbs[i];
        if (orb.collected) {
          collectedCount++;
          continue;
        }
        const bob = Math.sin(time * 2.2 + orb.phase) * 0.28;
        const curY = orb.baseY + bob;
        const dx = orb.position.x - heroPos.x;
        const dy = curY - heroPos.y;
        const dz = orb.position.z - heroPos.z;
        if (dx * dx + dy * dy + dz * dz < 2.05 * 2.05) {
          orb.collected = true;
          newlyCollected = orb;
          collectedCount++;
          this.orbWorkMat.makeScale(0, 0, 0);
          this.orbCoreInst.setMatrixAt(i, this.orbWorkMat);
          this.orbRingInst.setMatrixAt(i, this.orbWorkMat);
          this.orbInnerRingInst.setMatrixAt(i, this.orbWorkMat);
          dirty = true;
          continue;
        }

        this.orbDummy.position.set(orb.position.x, curY, orb.position.z);
        this.orbDummy.rotation.set(0, time * 1.2 + orb.phase, 0);
        this.orbDummy.scale.setScalar(1);
        this.orbDummy.updateMatrix();
        this.orbCoreInst.setMatrixAt(i, this.orbDummy.matrix);

        this.orbChildDummy.position.set(0, 0, 0);
        this.orbChildDummy.rotation.set(Math.PI * 0.35, 0, time * 1.8);
        this.orbChildDummy.scale.setScalar(1);
        this.orbChildDummy.updateMatrix();
        this.orbWorkMat.multiplyMatrices(this.orbDummy.matrix, this.orbChildDummy.matrix);
        this.orbRingInst.setMatrixAt(i, this.orbWorkMat);

        this.orbChildDummy.rotation.set(-Math.PI * 0.28, 0.6, 0);
        this.orbChildDummy.updateMatrix();
        this.orbWorkMat.multiplyMatrices(this.orbDummy.matrix, this.orbChildDummy.matrix);
        this.orbInnerRingInst.setMatrixAt(i, this.orbWorkMat);
        dirty = true;
      }
      if (dirty) {
        this.orbCoreInst.instanceMatrix.needsUpdate = true;
        this.orbRingInst.instanceMatrix.needsUpdate = true;
        this.orbInnerRingInst.instanceMatrix.needsUpdate = true;
      }
      return { newlyCollected, collectedCount };
    }

    for (let i = 0; i < this.orbs.length; i++) {
      const orb = this.orbs[i];
      if (orb.collected) {
        collectedCount++;
        continue;
      }
      const bob = Math.sin(time * 2.2 + orb.phase) * 0.28;
      orb.mesh.position.y = orb.baseY + bob;
      orb.mesh.rotation.y = time * 1.2 + orb.phase;
      orb.mesh.children[1].rotation.z = time * 1.8;

      if (orb.mesh.position.distanceTo(heroPos) < 2.05) {
        orb.collected = true;
        orb.mesh.visible = false;
        newlyCollected = orb;
        collectedCount++;
      }
    }

    return { newlyCollected, collectedCount };
  }

  public dispose(): void {
    this.villageStructures.dispose();
    this.bag.dispose();
  }
}
