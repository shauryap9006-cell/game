import { SurvivalInventory } from '../core/inventory';
import { MaterialCounts, MissionObjectiveHud } from '../core/types';

export type MonsterSpecies =
  | 'skeleton_warrior'
  | 'skeleton_mage'
  | 'skeleton_rogue'
  | 'skeleton_minion'
  | 'wolf'
  | 'spider'
  | 'wasp';

export interface PurifiedSanctuary {
  id: string;
  x: number;
  z: number;
  radius: number;
}

export interface MonumentMissionDef {
  id: string;
  landmarkId: string;
  title: string;
  x: number;
  z: number;
  triggerRadius: number;
  kind: 'delivery' | 'purify_wave' | 'hunt_wave' | 'finale';
  cost: Partial<MaterialCounts>;
  waveSpecs?: ReadonlyArray<{ species: MonsterSpecies; count: number }>;
  sanctuaryRewardRadius?: number;
  crystalReward?: number;
}

export const MONUMENT_MISSIONS: readonly MonumentMissionDef[] = [
  {
    id: 'amberleaf_timber',
    landmarkId: 'hollow_log',
    title: 'Amberleaf Timber Watch',
    x: 20,
    z: 42,
    triggerRadius: 8.5,
    kind: 'delivery',
    cost: { wood: 12, stone: 8 },
    sanctuaryRewardRadius: 12,
  },
  {
    id: 'hollow_shelter',
    landmarkId: 'lavender_cottage',
    title: 'Lavender Cottage Thatching',
    x: -210,
    z: 175,
    triggerRadius: 12.0,
    kind: 'delivery',
    cost: { thatch: 14, wood: 8 },
    sanctuaryRewardRadius: 14,
  },
  {
    id: 'purify_sunstone',
    landmarkId: 'sunstone_temple',
    title: 'Purify Sunstone Temple',
    x: 118,
    z: -68,
    triggerRadius: 11.5,
    kind: 'purify_wave',
    cost: { stone: 10, crystal: 2 },
    waveSpecs: [
      { species: 'skeleton_warrior', count: 1 },
      { species: 'skeleton_rogue', count: 1 },
      { species: 'spider', count: 1 },
      { species: 'wasp', count: 1 },
    ],
    sanctuaryRewardRadius: 20,
    crystalReward: 3,
  },
  {
    id: 'clear_mossgate',
    landmarkId: 'mossgate_crypt',
    title: 'Clear the Mossgate Pack',
    x: 96,
    z: 158,
    triggerRadius: 10.5,
    kind: 'hunt_wave',
    cost: {},
    waveSpecs: [
      { species: 'skeleton_minion', count: 2 },
      { species: 'wolf', count: 2 },
      { species: 'skeleton_warrior', count: 1 },
    ],
    sanctuaryRewardRadius: 18,
    crystalReward: 2,
  },
  {
    id: 'megalith_finale',
    landmarkId: 'megalith_ring',
    title: 'Rekindle Sunken Megalith',
    x: -245,
    z: -210,
    triggerRadius: 14.0,
    kind: 'finale',
    cost: { crystal: 4 },
    waveSpecs: [
      { species: 'skeleton_mage', count: 1 },
      { species: 'skeleton_warrior', count: 2 },
      { species: 'wolf', count: 2 },
    ],
    sanctuaryRewardRadius: 24,
  },
];

export interface MissionRuntimeState {
  id: string;
  paidCost: boolean;
  waveActive: boolean;
  killsDone: number;
  killsTotal: number;
  completed: boolean;
}

export class MissionManager {
  public readonly states = new Map<string, MissionRuntimeState>();
  public readonly purifiedSanctuaries: PurifiedSanctuary[] = [];

  constructor() {
    for (const def of MONUMENT_MISSIONS) {
      const killsTotal = def.waveSpecs ? def.waveSpecs.reduce((sum, s) => sum + s.count, 0) : 0;
      this.states.set(def.id, {
        id: def.id,
        paidCost: Object.keys(def.cost).length === 0,
        waveActive: false,
        killsDone: 0,
        killsTotal,
        completed: false,
      });
    }
  }

  public isFinaleUnlocked(): boolean {
    for (const def of MONUMENT_MISSIONS) {
      if (def.id === 'megalith_finale') continue;
      if (!this.states.get(def.id)?.completed) return false;
    }
    return true;
  }

  public getNearestAvailableMission(hx: number, hz: number): MonumentMissionDef | null {
    let best: MonumentMissionDef | null = null;
    let bestD = Infinity;
    for (const def of MONUMENT_MISSIONS) {
      const st = this.states.get(def.id);
      if (!st || st.completed || st.waveActive) continue;
      const d = Math.hypot(hx - def.x, hz - def.z);
      if (d < def.triggerRadius && d < bestD) {
        bestD = d;
        best = def;
      }
    }
    return best;
  }

  public interactWithMission(
    hx: number,
    hz: number,
    inventory: SurvivalInventory,
    onSpawnWave: (mission: MonumentMissionDef) => void,
    onSwapTempleVisual?: () => void
  ): { handled: boolean; completedMission?: MonumentMissionDef; message: string } {
    const def = this.getNearestAvailableMission(hx, hz);
    if (!def) return { handled: false, message: '' };
    const st = this.states.get(def.id)!;

    if (def.id === 'megalith_finale' && !this.isFinaleUnlocked()) {
      const remaining = MONUMENT_MISSIONS.filter((m) => m.id !== 'megalith_finale' && !this.states.get(m.id)?.completed).length;
      return {
        handled: true,
        message: `Complete all ${remaining} other Monument Missions before rekindling the Sunken Megalith.`,
      };
    }

    if (!st.paidCost) {
      if (!inventory.spend(def.cost)) {
        return {
          handled: true,
          message: `${def.title}: Need ${this.formatCost(def.cost)}.`,
        };
      }
      st.paidCost = true;
    }

    if (def.kind === 'delivery') {
      return this.completeMission(def, inventory, onSwapTempleVisual);
    }

    // Wave / Purification trial — arm & spawn monsters (safe across player defeat since paidCost persists!)
    st.waveActive = true;
    st.killsDone = 0;
    onSpawnWave(def);
    return {
      handled: true,
      message: `${def.title}: Defeat ${st.killsTotal} guardians defending the shrine!`,
    };
  }

  public onWaveMonsterDefeated(
    missionId: string,
    inventory: SurvivalInventory,
    onSwapTempleVisual?: () => void
  ): MonumentMissionDef | null {
    const def = MONUMENT_MISSIONS.find((m) => m.id === missionId);
    const st = this.states.get(missionId);
    if (!def || !st || st.completed) return null;

    st.killsDone = Math.min(st.killsTotal, st.killsDone + 1);
    if (st.killsDone >= st.killsTotal) {
      st.waveActive = false;
      this.completeMission(def, inventory, onSwapTempleVisual);
      return def;
    }
    return null;
  }

  /** Resets an interrupted active combat wave on defeat without erasing already-paid altar materials. */
  public resetActiveWavesOnDefeat(): void {
    for (const st of this.states.values()) {
      if (st.waveActive && !st.completed) {
        st.waveActive = false;
        st.killsDone = 0;
      }
    }
  }

  private completeMission(
    def: MonumentMissionDef,
    inventory: SurvivalInventory,
    onSwapTempleVisual?: () => void
  ): { handled: boolean; completedMission: MonumentMissionDef; message: string } {
    const st = this.states.get(def.id)!;
    st.completed = true;
    st.waveActive = false;

    if (def.sanctuaryRewardRadius) {
      this.purifiedSanctuaries.push({ id: def.id, x: def.x, z: def.z, radius: def.sanctuaryRewardRadius });
    }
    if (def.crystalReward) {
      inventory.addResource('crystal', def.crystalReward);
    }

    if (def.id === 'amberleaf_timber') {
      inventory.chopBonus = true;
    } else if (def.id === 'hollow_shelter') {
      inventory.staminaMissionBonus = true;
      inventory.healFull();
    } else if (def.id === 'purify_sunstone') {
      onSwapTempleVisual?.();
    } else if (def.id === 'clear_mossgate') {
      inventory.vitalityMissionBonus = true;
      inventory.hp = Math.min(inventory.maxHp, inventory.hp + 25);
    } else if (def.id === 'megalith_finale') {
      inventory.addResource('crystal', 5);
      inventory.healFull();
    }

    return {
      handled: true,
      completedMission: def,
      message: `Mission Complete: ${def.title}!`,
    };
  }

  public getPromptForHero(hx: number, hz: number): string | null {
    const def = this.getNearestAvailableMission(hx, hz);
    if (!def) return null;
    const st = this.states.get(def.id)!;
    if (def.id === 'megalith_finale' && !this.isFinaleUnlocked()) {
      return `${def.title} (Complete the 4 Monument Missions first)`;
    }
    if (!st.paidCost) {
      return `Press E — ${def.title} (${this.formatCost(def.cost)})`;
    }
    return `Press E — Begin ${def.title} Trial`;
  }

  public getActiveWaveText(): string | null {
    for (const def of MONUMENT_MISSIONS) {
      const st = this.states.get(def.id)!;
      if (st.waveActive) {
        return `${def.title}: ${st.killsDone} / ${st.killsTotal} Defeated`;
      }
    }
    return null;
  }

  public getHudMissions(): MissionObjectiveHud[] {
    const finaleUnlocked = this.isFinaleUnlocked();
    return MONUMENT_MISSIONS.map((def) => {
      const st = this.states.get(def.id)!;
      const locked = def.id === 'megalith_finale' && !finaleUnlocked;
      let progressLabel = '';
      if (st.completed) {
        progressLabel = 'Completed';
      } else if (locked) {
        progressLabel = 'Complete 4 Monuments';
      } else if (st.waveActive) {
        progressLabel = `Guardians ${st.killsDone}/${st.killsTotal}`;
      } else if (def.kind === 'delivery' || !st.paidCost) {
        progressLabel = `Offer ${this.formatCost(def.cost)}`;
      } else {
        progressLabel = `Press E at Shrine`;
      }
      return {
        id: def.id,
        landmarkId: def.landmarkId,
        title: def.title,
        description: def.kind === 'delivery' ? 'Deliver resources to restore' : 'Purify & defeat guardians',
        progressLabel,
        completed: st.completed,
        locked,
      };
    });
  }

  private formatCost(cost: Partial<MaterialCounts>): string {
    return Object.entries(cost)
      .filter(([, v]) => (v ?? 0) > 0)
      .map(([k, v]) => `${v} ${k[0].toUpperCase()}${k.slice(1)}`)
      .join(' + ');
  }
}
