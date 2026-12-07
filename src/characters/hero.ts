import * as THREE from 'three';
import { PERF_FLAGS } from '../core/perfFlags';
import { HeldItemVisualKind, HeroId } from '../core/types';
import { clamp, damp } from '../utils/random';
import {
  HeroActionKey,
  HeroAnimStateInput,
  LoadedGltfHero,
  createGltfHeroRig,
  stepGltfHero,
} from './gltfHero';

export type HeroAnimState = HeroAnimStateInput;

export function createIdleAnimState(): HeroAnimState {
  return {
    speed: 0,
    vy: 0,
    grounded: true,
    isSprinting: false,
    isGliding: false,
    isCrouching: false,
    rollTimer: 0,
    slopePitch: 0,
    slopeRoll: 0,
    landSquash: 0,
    justJumped: false,
  };
}

/**
 * Capeless CC0 GLB Hero Manager:
 * - Hosts all 6 downloaded animated rigs (Rowan, Bramble, Alden, Torin, Robin, Pip)
 * - Handles hand-socket held tool switching (axe, sword, scythe, torch, wand, hammer)
 * - Drives locomotion blending, one-shot combat/harvest actions, hurt flashes, and torch lighting.
 */
export class HeroCharacter {
  public readonly root = new THREE.Group();
  private readonly gltfHeroGroup = new THREE.Group();
  private readonly contactShadow: THREE.Mesh;
  private readonly torchLight: THREE.PointLight;
  private readonly disposables = new Set<{ dispose: () => void }>();

  private readonly gltfHeroes = new Map<HeroId, LoadedGltfHero>();
  private activeHeroId: HeroId = 'ranger';
  private activeGltfHero: LoadedGltfHero | null = null;
  private equippedVisual: HeldItemVisualKind | null = 'axe';
  private heroSwitchSeq = 0;
  private readyPromise: Promise<void>;

  private gaitPhase = 0;
  private lastFootstepSide = 0;
  private squashY = 1;
  private hurtFlashTimer = 0;

  constructor(scene: THREE.Scene, initialHeroId: HeroId = 'ranger') {
    const shadowGeo = new THREE.CircleGeometry(0.46, 20);
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x161c2e,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.disposables.add(shadowGeo);
    this.disposables.add(shadowMat);
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.03;
    this.root.add(this.contactShadow);

    this.torchLight = new THREE.PointLight(0xffcf70, 0, 12.0, 1.55);
    this.torchLight.position.set(0.35, 1.35, -0.35);
    this.gltfHeroGroup.add(this.torchLight);
    this.root.add(this.gltfHeroGroup);

    scene.add(this.root);

    this.activeHeroId = initialHeroId;
    this.readyPromise = new Promise<void>((resolve) => {
      this.setHeroModel(initialHeroId, () => resolve());
    });
  }

  public async whenReady(): Promise<void> {
    await this.readyPromise;
  }

  public get displayedHeroId(): HeroId {
    return this.activeGltfHero ? this.activeGltfHero.id : this.activeHeroId;
  }

  public setEquippedTool(kind: HeldItemVisualKind | null): void {
    this.equippedVisual = kind;
    this.activeGltfHero?.setToolVisual(kind);
  }

  public triggerAction(key: HeroActionKey, duration?: number): void {
    this.activeGltfHero?.triggerAction(key, duration);
  }

  public flashHurt(): void {
    this.hurtFlashTimer = 0.24;
  }

  public setHeroModel(id: HeroId, onActivated?: (activeId: HeroId) => void): void {
    if (id === this.activeHeroId && this.gltfHeroes.has(id)) {
      onActivated?.(id);
      return;
    }
    this.activeHeroId = id;
    const seq = ++this.heroSwitchSeq;

    if (typeof window === 'undefined') {
      onActivated?.(id);
      return;
    }

    const activateRig = (rig: LoadedGltfHero) => {
      for (const entry of this.gltfHeroes.values()) {
        entry.mount.visible = entry.id === rig.id;
      }
      this.activeGltfHero = rig;
      rig.mixer.update(0.016);
      rig.setToolVisual(this.equippedVisual);
      this.gltfHeroGroup.visible = true;
      onActivated?.(rig.id);
    };

    const cached = this.gltfHeroes.get(id);
    if (cached) {
      activateRig(cached);
      return;
    }

    void createGltfHeroRig(id)
      .then((rig) => {
        this.gltfHeroes.set(id, rig);
        this.gltfHeroGroup.add(rig.mount);
        if (seq !== this.heroSwitchSeq || this.activeHeroId !== id) {
          rig.mount.visible = false;
          return;
        }
        activateRig(rig);
      })
      .catch((err) => {
        console.warn(`Failed to switch hero to ${id}:`, err);
        onActivated?.(id);
      });
  }

  public getLoadedHeroAudit(): Array<{ id: HeroId; groundMinY: number; clips: string[]; maxRecentSlideM: number }> {
    const out: Array<{ id: HeroId; groundMinY: number; clips: string[]; maxRecentSlideM: number }> = [];
    for (const [id, rig] of this.gltfHeroes) {
      out.push({
        id,
        groundMinY: rig.groundMinY,
        clips: Object.keys(rig.actions),
        maxRecentSlideM: Math.round(rig.locomotion.maxRecentSlideM * 10000) / 10000,
      });
    }
    return out;
  }

  public update(
    dt: number,
    time: number,
    pos: THREE.Vector3,
    yaw: number,
    anim: HeroAnimState,
    nightFactor: number,
    groundY: number,
    hasSunCharm = false
  ): boolean {
    this.root.position.copy(pos);
    this.root.rotation.y = yaw;

    const altitude = Math.max(0, pos.y - groundY);
    this.contactShadow.position.y = -altitude + 0.03;
    const shadowScale = clamp(1 - altitude * 0.12, 0.35, 1.0);
    this.contactShadow.scale.setScalar(shadowScale);
    (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = 0.42 * shadowScale;

    if (this.hurtFlashTimer > 0) {
      this.hurtFlashTimer = Math.max(0, this.hurtFlashTimer - dt);
      this.activeGltfHero?.setFlash(this.hurtFlashTimer / 0.24);
    }

    // Torch / Charm warm fill at night
    const isTorchOut = this.equippedVisual === 'torch' || this.equippedVisual === 'wand';
    const baseNightGlow = nightFactor * (isTorchOut ? 3.8 : 1.45) + (hasSunCharm ? 1.1 * nightFactor : 0);
    this.torchLight.intensity = baseNightGlow * (0.94 + Math.sin(time * 9.0) * 0.06);
    this.torchLight.color.setHex(this.equippedVisual === 'wand' ? 0x99f2ff : 0xffcb6e);

    if (anim.justJumped) {
      this.squashY = 1.16;
    } else if (anim.landSquash > 0.01) {
      this.squashY = Math.min(this.squashY, 1.0 - anim.landSquash * 0.22);
    }
    this.squashY = damp(this.squashY, 1.0, 11.0, dt);
    const squashXZ = 1.0 / Math.sqrt(Math.max(0.65, this.squashY));

    if (!this.activeGltfHero) return false;

    const isSitting = PERF_FLAGS.feat_anim_smart_sitting && anim.sitPhase !== undefined && anim.sitPhase !== 'none';
    const crouchScale = anim.isCrouching && !isSitting ? 0.86 : 1.0;
    this.gltfHeroGroup.scale.set(squashXZ, this.squashY * crouchScale, squashXZ);
    this.gltfHeroGroup.rotation.x = damp(
      this.gltfHeroGroup.rotation.x,
      isSitting ? 0 : anim.isGliding ? -0.18 : anim.slopePitch * 0.28,
      10,
      dt
    );
    this.gltfHeroGroup.rotation.z = damp(this.gltfHeroGroup.rotation.z, isSitting ? 0 : anim.slopeRoll * 0.24, 10, dt);

    stepGltfHero(this.activeGltfHero, dt, anim, pos, yaw);

    if (PERF_FLAGS.feat_anim_locomotion_ik) {
      return this.activeGltfHero.locomotion.pendingFootstep;
    }

    let footstep = false;
    if (anim.grounded && !anim.isSwimming && anim.speed > 0.25) {
      this.gaitPhase += anim.speed * dt * (anim.isSprinting ? 1.55 : 1.85);
      const swing = Math.sin(this.gaitPhase);
      const side = swing >= 0 ? 1 : -1;
      if (side !== this.lastFootstepSide && Math.abs(swing) > 0.35) {
        this.lastFootstepSide = side;
        footstep = true;
      }
    }

    return footstep;
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.clear();
    for (const rig of this.gltfHeroes.values()) {
      rig.dispose();
    }
    this.gltfHeroes.clear();
  }
}
