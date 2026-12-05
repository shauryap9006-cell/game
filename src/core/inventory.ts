import { MaterialCounts, ResourceKey } from './types';

export function createEmptyMaterials(): MaterialCounts {
  return {
    wood: 0,
    thatch: 0,
    stone: 0,
    ore: 0,
    crystal: 0,
    bones: 0,
  };
}

export type CraftRecipeId = 'healing_tonic' | 'blade_upgrade' | 'armor_upgrade' | 'sunward_charm';

export interface CraftRecipe {
  id: CraftRecipeId;
  label: string;
  description: string;
  station: 'any' | 'smithy';
  cost: Partial<MaterialCounts>;
}

export const CRAFT_RECIPES: readonly CraftRecipe[] = [
  {
    id: 'healing_tonic',
    label: 'Healing Tonic',
    description: 'Restores +55 HP immediately (press Q or click)',
    station: 'any',
    cost: { thatch: 2, bones: 1 },
  },
  {
    id: 'blade_upgrade',
    label: 'Forged Blade & Axe',
    description: 'Boosts attack & tree-chop power by +14 dmg per tier',
    station: 'smithy',
    cost: { wood: 8, stone: 6, ore: 4 },
  },
  {
    id: 'armor_upgrade',
    label: 'Timber & Iron Mail',
    description: '+25 Max HP and reduces monster hit damage by 20%',
    station: 'smithy',
    cost: { thatch: 6, stone: 6, ore: 4 },
  },
  {
    id: 'sunward_charm',
    label: 'Sunward Lantern Charm',
    description: '+25 Max Stamina, +15 HP, & brightens personal night ward',
    station: 'smithy',
    cost: { crystal: 3, bones: 6 },
  },
];

/**
 * Pure inventory, health, stamina, crafting, and chest-banking state for the hero.
 * Zero Three.js / DOM dependencies so all rules are directly unit-tested.
 */
export class SurvivalInventory {
  public materials: MaterialCounts = createEmptyMaterials();
  public stash: MaterialCounts = createEmptyMaterials();
  public tonics = 1;
  public bladeTier = 0;
  public armorTier = 0;
  public hasCharm = false;
  public orbBonusCount = 0;

  public hp = 100;
  public stamina = 100;
  public chopBonus = false;
  public staminaMissionBonus = false;
  public vitalityMissionBonus = false;

  public get maxHp(): number {
    return (
      100 +
      this.orbBonusCount * 5 +
      this.armorTier * 25 +
      (this.hasCharm ? 15 : 0) +
      (this.vitalityMissionBonus ? 25 : 0)
    );
  }

  public get maxStamina(): number {
    return (
      100 +
      this.orbBonusCount * 5 +
      (this.hasCharm ? 25 : 0) +
      (this.staminaMissionBonus ? 20 : 0)
    );
  }

  public get attackDamageMultiplier(): number {
    return 1 + this.bladeTier * 0.42;
  }

  public get damageTakenMultiplier(): number {
    return this.armorTier >= 2 ? 0.68 : this.armorTier === 1 ? 0.80 : 1.0;
  }

  public addResource(key: ResourceKey, amount: number): void {
    if (amount <= 0) return;
    this.materials[key] += amount;
  }

  public canAfford(cost: Partial<MaterialCounts>): boolean {
    for (const [k, v] of Object.entries(cost) as Array<[ResourceKey, number | undefined]>) {
      if ((v ?? 0) > this.materials[k]) return false;
    }
    return true;
  }

  public spend(cost: Partial<MaterialCounts>): boolean {
    if (!this.canAfford(cost)) return false;
    for (const [k, v] of Object.entries(cost) as Array<[ResourceKey, number | undefined]>) {
      if (v) this.materials[k] -= v;
    }
    return true;
  }

  public awardSunDewOrb(): void {
    this.orbBonusCount += 1;
    this.materials.crystal += 1;
    this.hp = Math.min(this.maxHp, this.hp + 10);
    this.stamina = Math.min(this.maxStamina, this.stamina + 15);
  }

  public useTonic(): boolean {
    if (this.tonics <= 0 || this.hp >= this.maxHp) return false;
    this.tonics -= 1;
    this.hp = Math.min(this.maxHp, this.hp + 55);
    return true;
  }

  public craft(recipeId: CraftRecipeId, atSmithy: boolean): { ok: boolean; message: string } {
    const recipe = CRAFT_RECIPES.find((r) => r.id === recipeId);
    if (!recipe) return { ok: false, message: 'Unknown recipe' };
    if (recipe.station === 'smithy' && !atSmithy) {
      return { ok: false, message: 'Build and stand near a Smithy Shed to forge this upgrade.' };
    }
    if (recipeId === 'blade_upgrade' && this.bladeTier >= 2) {
      return { ok: false, message: 'Blade & Axe already forged to Masterwork Tier 2.' };
    }
    if (recipeId === 'armor_upgrade' && this.armorTier >= 2) {
      return { ok: false, message: 'Mail armor already forged to Tier 2.' };
    }
    if (recipeId === 'sunward_charm' && this.hasCharm) {
      return { ok: false, message: 'Sunward Charm already crafted.' };
    }
    if (!this.spend(recipe.cost)) {
      return { ok: false, message: 'Not enough materials.' };
    }
    if (recipeId === 'healing_tonic') {
      this.tonics += 1;
    } else if (recipeId === 'blade_upgrade') {
      this.bladeTier += 1;
    } else if (recipeId === 'armor_upgrade') {
      this.armorTier += 1;
      this.hp = Math.min(this.maxHp, this.hp + 25);
    } else if (recipeId === 'sunward_charm') {
      this.hasCharm = true;
      this.hp = Math.min(this.maxHp, this.hp + 15);
      this.stamina = Math.min(this.maxStamina, this.stamina + 25);
    }
    return { ok: true, message: `Crafted: ${recipe.label}` };
  }

  public depositToStash(key: ResourceKey, amount = 5): number {
    const moved = Math.min(this.materials[key], Math.max(0, amount));
    if (moved <= 0) return 0;
    this.materials[key] -= moved;
    this.stash[key] += moved;
    return moved;
  }

  public withdrawFromStash(key: ResourceKey, amount = 5): number {
    const moved = Math.min(this.stash[key], Math.max(0, amount));
    if (moved <= 0) return 0;
    this.stash[key] -= moved;
    this.materials[key] += moved;
    return moved;
  }

  public healFull(): void {
    this.hp = this.maxHp;
    this.stamina = this.maxStamina;
  }

  public takeDamage(rawAmount: number): { applied: number; defeated: boolean } {
    const applied = Math.max(1, Math.round(rawAmount * this.damageTakenMultiplier));
    this.hp = Math.max(0, this.hp - applied);
    return { applied, defeated: this.hp <= 0 };
  }

  public spendStamina(cost: number): boolean {
    if (this.stamina < cost) return false;
    this.stamina -= cost;
    return true;
  }

  public stepRegen(dt: number, inSanctuary: boolean, isSprinting: boolean): void {
    const staminaRate = isSprinting ? -8 : inSanctuary ? 36 : 22;
    this.stamina = Math.max(0, Math.min(this.maxStamina, this.stamina + staminaRate * dt));
    if (inSanctuary && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + 3.5 * dt);
    }
  }
}
