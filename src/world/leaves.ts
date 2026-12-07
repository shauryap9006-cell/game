import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { TreeCollider } from '../core/types';
import { WindSystem } from '../core/wind';
import { SharedPainterlyUniforms } from '../shaders/painterlyChunks';
import { createPainterlySurfaceMaterial } from '../shaders/surface.glsl';
import { BrushTextureSet } from '../textures/brushAtlas';
import { WATER_LEVEL, getTerrainHeight } from '../utils/noise';
import { SeededRandom } from '../utils/random';

interface LeafParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scale: number;
  settled: boolean;
  flutterPhase: number;
  drag: number;
}

interface DustPuff {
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
}

interface Butterfly {
  cx: number;
  cz: number;
  baseY: number;
  radius: number;
  speed: number;
  phase: number;
  color: THREE.Color;
}

interface SoaringBird {
  cx: number;
  cz: number;
  altitude: number;
  radius: number;
  speed: number;
  phase: number;
}

const _windSample = new THREE.Vector3();
const _dummy = new THREE.Object3D();

/**
 * Pooled, zero-allocation particle & physics-driven living wildlife system:
 * 1. 720 physics-driven falling & ground leaves (flutter, tumble, air drag, wind, ground settling,
 *    hero footstep swirl kick-ups, and tree-shake showers!)
 * 2. Footstep dust puffs (pooled ring buffer)
 * 3. Drifting golden pollen motes (day) & glowing fireflies (dusk/night)
 * 4. Fluttering painted butterflies & distant soaring painted birds
 */
export class LivingParticlesSystem {
  public readonly group = new THREE.Group();
  private readonly leaves: LeafParticle[] = [];
  private readonly leafInst: THREE.InstancedMesh;
  private readonly leafCount = 720;

  private readonly dustPool: DustPuff[] = [];
  private readonly dustInst: THREE.InstancedMesh;
  private dustCursor = 0;

  private readonly ambientPoints: THREE.Points;
  private readonly ambientMat: THREE.ShaderMaterial;

  private readonly butterflies: Butterfly[] = [];
  private readonly butterflyMeshL: THREE.InstancedMesh;
  private readonly butterflyMeshR: THREE.InstancedMesh;

  private readonly birds: SoaringBird[] = [];
  private readonly birdMeshL: THREE.InstancedMesh;
  private readonly birdMeshR: THREE.InstancedMesh;

  private readonly rng = new SeededRandom(60606);
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private leafInitialized = false;
  private leafMatrixInitDone: Uint8Array;
  private dustParked: Uint8Array;

  constructor(
    scene: THREE.Scene,
    shared: SharedPainterlyUniforms,
    brushes: BrushTextureSet,
    trees: readonly TreeCollider[]
  ) {
    this.leafMatrixInitDone = new Uint8Array(this.leafCount);
    this.dustParked = new Uint8Array(48);
    // 1. Curved cupped painted leaf geometry using leaf silhouette alpha cutout (24 tris)
    const leafGeo = new THREE.PlaneGeometry(0.34, 0.22, 4, 3);
    const lPos = leafGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < lPos.count; i++) {
      const lx = lPos.getX(i);
      const ly = lPos.getY(i);
      lPos.setZ(i, Math.abs(lx) * 0.28 + ly * ly * 0.45);
    }
    leafGeo.computeVertexNormals();

    const leafMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0xffffff,
      accentColor: 0xfff2d6,
      brushMap: brushes.impastoMap,
      alphaMap: brushes.leafSilhouetteMap,
      brushScale: 2.0,
      strokeContrast: 0.45,
      rimStrength: 0.45,
      side: THREE.DoubleSide,
    });
    this.disposables.push(leafGeo, leafMat);

    this.leafInst = new THREE.InstancedMesh(leafGeo, leafMat, this.leafCount);
    this.leafInst.frustumCulled = false;

    const leafColors = [
      0x58a642, // sunlit green
      0x99c93c, // chartreuse
      0xf2ba36, // birch gold
      0xe66a2e, // autumn orange
      0xd93b38, // crimson maple
      0xf28db8, // blossom pink
      0xba82ed, // lavender petal
    ];
    const tmpCol = new THREE.Color();

    for (let i = 0; i < this.leafCount; i++) {
      // Half start falling from canopy, half start nestled on the forest floor ready to kick up!
      const isGround = i < this.leafCount * 0.55;
      let x = this.rng.range(-85, 85);
      let z = this.rng.range(-85, 75);
      let y = getTerrainHeight(x, z) + 0.06;

      if (!isGround && trees.length > 0) {
        const tr = trees[i % trees.length];
        x = tr.x + this.rng.range(-tr.canopyRadius, tr.canopyRadius);
        z = tr.z + this.rng.range(-tr.canopyRadius, tr.canopyRadius);
        y = tr.canopyY + this.rng.range(-2.5, 2.5);
      } else if (isGround && i < 160) {
        // Extra leaf piles near spawn trail & autumn grove so hero immediately kicks up leaves!
        x = this.rng.range(-24, 38);
        z = this.rng.range(-28, 34);
        y = getTerrainHeight(x, z) + 0.06;
      }

      this.leaves.push({
        x,
        y,
        z,
        vx: 0,
        vy: isGround ? 0 : this.rng.range(-0.9, -0.35),
        vz: 0,
        rx: isGround ? -Math.PI * 0.5 + this.rng.range(-0.18, 0.18) : this.rng.range(0, Math.PI * 2),
        ry: this.rng.range(0, Math.PI * 2),
        rz: this.rng.range(0, Math.PI * 2),
        vrx: this.rng.range(-2.5, 2.5),
        vry: this.rng.range(-2.2, 2.2),
        vrz: this.rng.range(-2.5, 2.5),
        scale: this.rng.range(0.75, 1.45),
        settled: isGround,
        flutterPhase: this.rng.range(0, Math.PI * 2),
        drag: this.rng.range(0.92, 0.965),
      });

      tmpCol.setHex(this.rng.pick(leafColors)).offsetHSL(this.rng.range(-0.02, 0.02), 0, this.rng.range(-0.05, 0.05));
      this.leafInst.setColorAt(i, tmpCol);
    }
    if (this.leafInst.instanceColor) this.leafInst.instanceColor.needsUpdate = true;
    this.group.add(this.leafInst);

    // 2. Pooled footstep dust puffs
    const dustGeo = new THREE.PlaneGeometry(0.65, 0.65);
    const dustMat = new THREE.MeshBasicMaterial({
      map: brushes.softParticleMap,
      color: 0xe8dcc2,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.disposables.push(dustGeo, dustMat);

    const dustCount = 48;
    this.dustInst = new THREE.InstancedMesh(dustGeo, dustMat, dustCount);
    this.dustInst.frustumCulled = false;
    for (let i = 0; i < dustCount; i++) {
      this.dustPool.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.6,
        scale: 0.5,
      });
    }
    this.group.add(this.dustInst);

    // 3. Drifting golden pollen motes (day) & bioluminescent fireflies (dusk/night)
    const moteCount = 340;
    const motePos = new Float32Array(moteCount * 3);
    const motePhase = new Float32Array(moteCount);
    const moteType = new Float32Array(moteCount); // 0 = pollen, 1 = firefly
    for (let i = 0; i < moteCount; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const rad = Math.sqrt(this.rng.next()) * 95;
      const mx = Math.cos(ang) * rad;
      const mz = Math.sin(ang) * rad;
      const my = getTerrainHeight(mx, mz) + this.rng.range(0.7, 9.5);
      motePos[i * 3] = mx;
      motePos[i * 3 + 1] = my;
      motePos[i * 3 + 2] = mz;
      motePhase[i] = this.rng.range(0, Math.PI * 2);
      moteType[i] = i % 2 === 0 ? 1.0 : 0.0;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    moteGeo.setAttribute('aPhase', new THREE.BufferAttribute(motePhase, 1));
    moteGeo.setAttribute('aType', new THREE.BufferAttribute(moteType, 1));

    this.ambientMat = new THREE.ShaderMaterial({
      uniforms: {
        uSprite: { value: brushes.softParticleMap },
        uTime: shared.uTime,
        uNightFactor: shared.uNightFactor,
        uWindDir: shared.uWindDir,
        uHeroPos: shared.uHeroPos,
      },
      vertexShader: /* glsl */ `
        attribute float aPhase;
        attribute float aType;
        uniform float uTime;
        uniform float uNightFactor;
        uniform vec2 uWindDir;
        uniform vec3 uHeroPos;
        varying float vAlpha;
        varying vec3 vColor;

        void main() {
          vec3 p = position;
          // Wrap pollen & firefly volume seamlessly around Lyra across the 1.2km valley
          p.xz = uHeroPos.xz + mod(position.xz - uHeroPos.xz + 85.0, 170.0) - 85.0;
          p.y = max(position.y, uHeroPos.y - 2.0 + mod(aPhase * 9.0, 8.0));
          float t = uTime * (0.45 + aType * 0.35) + aPhase;
          p.x += sin(t) * (1.2 + aType * 1.1) + uWindDir.x * sin(uTime * 0.3 + aPhase) * 1.4;
          p.y += sin(t * 1.4 + aPhase) * 0.75;
          p.z += cos(t * 0.9) * (1.2 + aType * 1.1) + uWindDir.y * cos(uTime * 0.3 + aPhase) * 1.4;

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;

          float pulse = 0.55 + 0.45 * sin(uTime * (2.2 + aType * 2.4) + aPhase * 3.0);
          float distScale = clamp(160.0 / max(-mv.z, 1.0), 3.0, 26.0);
          gl_PointSize = distScale * mix(0.65, 1.25, aType) * (0.75 + 0.25 * pulse);

          float pollenVis = (1.0 - uNightFactor * 0.85) * 0.62;
          float fireflyVis = (0.18 + uNightFactor * 0.92) * pulse;
          vAlpha = mix(pollenVis, fireflyVis, aType);
          vColor = mix(vec3(1.0, 0.95, 0.72), vec3(0.75, 1.0, 0.48), aType);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSprite;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uSprite, gl_PointCoord);
          if (tex.a < 0.05) discard;
          gl_FragColor = vec4(vColor * 1.3, tex.a * vAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.ambientPoints = new THREE.Points(moteGeo, this.ambientMat);
    this.ambientPoints.frustumCulled = false;
    this.disposables.push(moteGeo, this.ambientMat);
    this.group.add(this.ambientPoints);

    // 4. Sculpted Swallowtail Butterflies fluttering around wildflowers
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.04);
    wingShape.bezierCurveTo(0.08, 0.16, 0.22, 0.15, 0.24, 0.03);
    wingShape.bezierCurveTo(0.22, -0.02, 0.14, -0.04, 0.11, -0.05);
    wingShape.bezierCurveTo(0.18, -0.08, 0.17, -0.17, 0.07, -0.18);
    wingShape.bezierCurveTo(0.02, -0.16, 0.01, -0.08, 0, -0.05);
    wingShape.closePath();
    const wingGeo = new THREE.ShapeGeometry(wingShape, 8);
    wingGeo.rotateX(-Math.PI * 0.5);
    const wingMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const bfCount = 26;
    this.butterflyMeshL = new THREE.InstancedMesh(wingGeo, wingMat, bfCount);
    this.butterflyMeshR = new THREE.InstancedMesh(wingGeo, wingMat, bfCount);
    this.butterflyMeshL.frustumCulled = false;
    this.butterflyMeshR.frustumCulled = false;
    const bfPalette = [0xffbe42, 0x6cd8ff, 0xff7eb3, 0xfff0a8, 0xb58cff];
    for (let i = 0; i < bfCount; i++) {
      const bx = this.rng.range(-48, 48);
      const bz = this.rng.range(-42, 42);
      const c = new THREE.Color(this.rng.pick(bfPalette));
      this.butterflies.push({
        cx: bx,
        cz: bz,
        baseY: getTerrainHeight(bx, bz) + this.rng.range(0.9, 2.6),
        radius: this.rng.range(2.0, 5.5),
        speed: this.rng.range(0.65, 1.25),
        phase: this.rng.range(0, Math.PI * 2),
        color: c,
      });
      this.butterflyMeshL.setColorAt(i, c);
      this.butterflyMeshR.setColorAt(i, c);
    }
    this.disposables.push(wingGeo, wingMat);
    this.group.add(this.butterflyMeshL, this.butterflyMeshR);

    // 5. Distant soaring painted birds with swept cambered gull wings
    const birdWingGeo = new THREE.PlaneGeometry(1.06, 0.36, 6, 3);
    birdWingGeo.rotateX(-Math.PI * 0.5);
    birdWingGeo.translate(0.53, 0, 0);
    const bwPos = birdWingGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bwPos.count; i++) {
      const wx = bwPos.getX(i);
      const wz = bwPos.getZ(i);
      const spanT = THREE.MathUtils.clamp(wx / 1.06, 0, 1);
      const chordTaper = 1.0 - Math.pow(spanT, 1.45) * 0.72;
      const sweepZ = Math.sin(spanT * Math.PI * 0.75) * -0.14 + Math.pow(spanT, 2.0) * 0.24;
      const dihedralY = Math.sin(spanT * Math.PI * 0.85) * 0.14 - Math.pow(spanT, 2.2) * 0.08;
      bwPos.setXYZ(i, wx, dihedralY + (1 - Math.abs(wz) / 0.18) * 0.035, wz * chordTaper + sweepZ);
    }
    birdWingGeo.computeVertexNormals();
    const birdMat = createPainterlySurfaceMaterial(shared, {
      baseColor: 0x2a3352,
      accentColor: 0x5c6d99,
      brushMap: brushes.impastoMap,
      brushScale: 1.0,
      rimStrength: 0.45,
      side: THREE.DoubleSide,
    });
    const birdCount = 24;
    this.birdMeshL = new THREE.InstancedMesh(birdWingGeo, birdMat, birdCount);
    this.birdMeshR = new THREE.InstancedMesh(birdWingGeo, birdMat, birdCount);
    this.birdMeshL.frustumCulled = false;
    this.birdMeshR.frustumCulled = false;
    for (let i = 0; i < birdCount; i++) {
      this.birds.push({
        cx: this.rng.range(-240, 240),
        cz: this.rng.range(-280, 220),
        altitude: this.rng.range(28, 56),
        radius: this.rng.range(22, 58),
        speed: this.rng.range(0.16, 0.30) * (i % 2 === 0 ? 1 : -1),
        phase: this.rng.range(0, Math.PI * 2),
      });
    }
    this.disposables.push(birdWingGeo, birdMat);
    this.group.add(this.birdMeshL, this.birdMeshR);

    scene.add(this.group);
  }

  public spawnFootstepDust(x: number, y: number, z: number, count = 4): void {
    for (let i = 0; i < count; i++) {
      const p = this.dustPool[this.dustCursor];
      this.dustCursor = (this.dustCursor + 1) % this.dustPool.length;
      p.active = true;
      p.x = x + this.rng.range(-0.28, 0.28);
      p.y = y + 0.14;
      p.z = z + this.rng.range(-0.28, 0.28);
      p.vx = this.rng.range(-0.8, 0.8);
      p.vy = this.rng.range(0.45, 1.15);
      p.vz = this.rng.range(-0.8, 0.8);
      p.age = 0;
      p.life = this.rng.range(0.42, 0.72);
      p.scale = this.rng.range(0.55, 1.05);
    }
  }

  /**
   * Tree-shake bonus interaction: bursts ~65 fluttering leaves from the tree canopy!
   */
  public burstFromTree(tree: TreeCollider): void {
    let released = 0;
    for (let i = 0; i < this.leaves.length && released < 65; i++) {
      const l = this.leaves[i];
      if (l.settled || released < 35) {
        const ang = this.rng.range(0, Math.PI * 2);
        const rad = this.rng.range(0.6, tree.canopyRadius * 0.9);
        l.x = tree.x + Math.cos(ang) * rad;
        l.z = tree.z + Math.sin(ang) * rad;
        l.y = tree.canopyY + this.rng.range(-2.2, 2.0);
        l.vx = Math.cos(ang) * this.rng.range(1.2, 3.8);
        l.vy = this.rng.range(-0.5, 1.4);
        l.vz = Math.sin(ang) * this.rng.range(1.2, 3.8);
        l.vrx = this.rng.range(-5, 5);
        l.vry = this.rng.range(-5, 5);
        l.vrz = this.rng.range(-5, 5);
        l.settled = false;
        released++;
      }
    }
  }

  public update(
    dt: number,
    time: number,
    wind: WindSystem,
    heroPos: THREE.Vector3,
    heroVel: THREE.Vector3,
    cameraPos: THREE.Vector3,
    leafPhysicsEnabled: boolean
  ): void {
    const heroSpeed = Math.hypot(heroVel.x, heroVel.z);

    // 1. Update physics-driven falling & ground-swirl leaves
    const useDirty = PERF_FLAGS.opt_dirty_uploads_anim_warmup;
    if (!useDirty || !this.leafInitialized || leafPhysicsEnabled) {
      let minLeafDirty = this.leafCount;
      let maxLeafDirty = -1;
      for (let i = 0; i < this.leafCount; i++) {
        const l = this.leaves[i];
        let leafDirty = !useDirty || !this.leafInitialized || this.leafMatrixInitDone[i] === 0;

        if (leafPhysicsEnabled) {
          // Kick up settled or low leaves in a vortex burst when Lyra runs through them!
          if (heroSpeed > 1.2) {
            const dx = l.x - heroPos.x;
            const dz = l.z - heroPos.z;
            const dy = l.y - heroPos.y;
            const d2 = dx * dx + dz * dz;
            if (d2 < 6.25 && Math.abs(dy) < 2.2) {
              const d = Math.max(0.25, Math.sqrt(d2));
              const impulse = (1 - d / 2.5) * Math.min(heroSpeed, 10) * 0.72;
              l.vx += (dx / d) * impulse + (-dz / d) * impulse * 0.75 + heroVel.x * 0.25;
              l.vz += (dz / d) * impulse + (dx / d) * impulse * 0.75 + heroVel.z * 0.25;
              l.vy += 1.8 + impulse * 0.65;
              l.vrx = this.rng.range(-7, 7);
              l.vry = this.rng.range(-7, 7);
              l.settled = false;
            }
          }

          if (!l.settled) {
            wind.sampleAt(l.x, l.y, l.z, _windSample);

            const flutter = Math.sin(time * 3.8 + l.flutterPhase);
            const sideFlutter = Math.cos(time * 2.9 + l.flutterPhase * 1.4);

            l.vx += (_windSample.x * 0.42 + flutter * 1.25 - l.vx * 1.4) * dt;
            l.vz += (_windSample.z * 0.42 + sideFlutter * 1.25 - l.vz * 1.4) * dt;
            const targetSink = -0.78 + Math.sin(time * 4.5 + l.flutterPhase) * 0.35;
            l.vy += (targetSink - l.vy) * 2.2 * dt;

            l.x += l.vx * dt;
            l.y += l.vy * dt;
            l.z += l.vz * dt;

            l.rx += (l.vrx + flutter * 1.8) * dt;
            l.ry += l.vry * dt;
            l.rz += (l.vrz + sideFlutter * 1.6) * dt;

            const floorY = Math.max(getTerrainHeight(l.x, l.z), WATER_LEVEL) + 0.05;
            if (l.y <= floorY) {
              l.y = floorY;
              l.vx = 0;
              l.vy = 0;
              l.vz = 0;
              l.rx = -Math.PI * 0.5;
              l.settled = true;
            }
            leafDirty = true;
          } else {
            const dxH = l.x - heroPos.x;
            const dzH = l.z - heroPos.z;
            if (dxH * dxH + dzH * dzH > 72 * 72 || (i % 7 === 0 && Math.sin(time * 0.3 + l.flutterPhase) > 0.996)) {
              l.x = heroPos.x + this.rng.range(-38, 38);
              l.z = heroPos.z + this.rng.range(-38, 38);
              l.y = getTerrainHeight(l.x, l.z) + this.rng.range(9.0, 18.0);
              l.vy = -0.5;
              l.settled = false;
              leafDirty = true;
            }
          }
        }

        if (leafDirty) {
          _dummy.position.set(l.x, l.y, l.z);
          _dummy.rotation.set(l.rx, l.ry, l.rz);
          _dummy.scale.setScalar(l.scale);
          _dummy.updateMatrix();
          this.leafInst.setMatrixAt(i, _dummy.matrix);
          this.leafMatrixInitDone[i] = 1;
          if (i < minLeafDirty) minLeafDirty = i;
          if (i > maxLeafDirty) maxLeafDirty = i;
        }
      }
      this.leafInitialized = true;
      if (maxLeafDirty >= minLeafDirty) {
        if (useDirty) {
          this.leafInst.instanceMatrix.clearUpdateRanges();
          this.leafInst.instanceMatrix.addUpdateRange(minLeafDirty * 16, (maxLeafDirty - minLeafDirty + 1) * 16);
        }
        this.leafInst.instanceMatrix.needsUpdate = true;
      }
    }

    // 2. Update pooled footstep dust puffs
    let minDustDirty = this.dustPool.length;
    let maxDustDirty = -1;
    for (let i = 0; i < this.dustPool.length; i++) {
      const p = this.dustPool[i];
      if (!p.active) {
        if (!useDirty || this.dustParked[i] === 0) {
          _dummy.position.set(0, -999, 0);
          _dummy.scale.setScalar(0.001);
          _dummy.updateMatrix();
          this.dustInst.setMatrixAt(i, _dummy.matrix);
          this.dustParked[i] = 1;
          if (i < minDustDirty) minDustDirty = i;
          if (i > maxDustDirty) maxDustDirty = i;
        }
        continue;
      }
      this.dustParked[i] = 0;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.dustInst.setMatrixAt(i, _dummy.matrix);
        this.dustParked[i] = 1;
        if (i < minDustDirty) minDustDirty = i;
        if (i > maxDustDirty) maxDustDirty = i;
        continue;
      }
      const t = p.age / p.life;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vy *= 0.94;

      _dummy.position.set(p.x, p.y, p.z);
      _dummy.lookAt(cameraPos);
      _dummy.scale.setScalar(p.scale * (0.4 + t * 1.45) * (1 - t * 0.65));
      _dummy.updateMatrix();
      this.dustInst.setMatrixAt(i, _dummy.matrix);
      if (i < minDustDirty) minDustDirty = i;
      if (i > maxDustDirty) maxDustDirty = i;
    }
    if (maxDustDirty >= minDustDirty) {
      if (useDirty) {
        this.dustInst.instanceMatrix.clearUpdateRanges();
        this.dustInst.instanceMatrix.addUpdateRange(minDustDirty * 16, (maxDustDirty - minDustDirty + 1) * 16);
      }
      this.dustInst.instanceMatrix.needsUpdate = true;
    }

    // 3. Butterflies fluttering over nearby wildflowers (re-center smoothly as hero travels)
    for (let i = 0; i < this.butterflies.length; i++) {
      const b = this.butterflies[i];
      if (Math.abs(b.cx - heroPos.x) > 72 || Math.abs(b.cz - heroPos.z) > 72) {
        b.cx = heroPos.x + this.rng.range(-48, 48);
        b.cz = heroPos.z + this.rng.range(-48, 48);
        b.baseY = Math.max(getTerrainHeight(b.cx, b.cz), WATER_LEVEL) + this.rng.range(0.9, 2.6);
      }
      const ang = time * b.speed + b.phase;
      const bx = b.cx + Math.cos(ang) * b.radius;
      const bz = b.cz + Math.sin(ang * 1.3) * b.radius;
      const by = b.baseY + Math.sin(time * 3.2 + b.phase) * 0.55;
      const heading = Math.atan2(-Math.sin(ang) * b.radius, Math.cos(ang * 1.3) * b.radius * 1.3);
      const flap = Math.sin(time * 16.0 + b.phase) * 0.95;

      _dummy.position.set(bx, by, bz);
      _dummy.rotation.set(0, heading, flap);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      this.butterflyMeshL.setMatrixAt(i, _dummy.matrix);

      _dummy.rotation.set(0, heading + Math.PI, flap);
      _dummy.updateMatrix();
      this.butterflyMeshR.setMatrixAt(i, _dummy.matrix);
    }
    this.butterflyMeshL.instanceMatrix.needsUpdate = true;
    this.butterflyMeshR.instanceMatrix.needsUpdate = true;

    // 4. Distant soaring painted birds
    for (let i = 0; i < this.birds.length; i++) {
      const bd = this.birds[i];
      const ang = time * bd.speed + bd.phase;
      const bx = bd.cx + Math.cos(ang) * bd.radius;
      const bz = bd.cz + Math.sin(ang) * bd.radius;
      const by = bd.altitude + Math.sin(time * 0.9 + bd.phase) * 2.5;
      const yaw = ang + (bd.speed > 0 ? Math.PI : 0);
      const wingFlap = Math.sin(time * 6.5 + bd.phase) * 0.42;

      _dummy.position.set(bx, by, bz);
      _dummy.rotation.set(0, yaw, wingFlap);
      _dummy.scale.setScalar(1.3);
      _dummy.updateMatrix();
      this.birdMeshL.setMatrixAt(i, _dummy.matrix);

      _dummy.rotation.set(0, yaw + Math.PI, wingFlap);
      _dummy.updateMatrix();
      this.birdMeshR.setMatrixAt(i, _dummy.matrix);
    }
    this.birdMeshL.instanceMatrix.needsUpdate = true;
    this.birdMeshR.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
