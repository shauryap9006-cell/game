export type GameMode = 'loading' | 'title' | 'playing' | 'paused' | 'photo';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export type HeroId = 'ranger' | 'mage' | 'knight' | 'barbarian' | 'traveler' | 'mascot';

export interface HeroOption {
  id: HeroId;
  label: string;
  subtitle: string;
}

export const HERO_OPTIONS: readonly HeroOption[] = [
  { id: 'ranger', label: 'Rowan', subtitle: 'Hooded Ranger' },
  { id: 'mage', label: 'Bramble', subtitle: 'Arcane Mage' },
  { id: 'knight', label: 'Alden', subtitle: 'Iron Knight' },
  { id: 'barbarian', label: 'Torin', subtitle: 'Oak Barbarian' },
  { id: 'traveler', label: 'Robin', subtitle: 'Field Traveler' },
  { id: 'mascot', label: 'Pip', subtitle: 'Bunny Mascot' },
];

export type BiomeId =
  | 'meadow'
  | 'emerald'
  | 'autumn'
  | 'mystical'
  | 'lavender'
  | 'highland'
  | 'sakura';

export type SurfaceType = 'grass' | 'dirt' | 'leaves' | 'stone' | 'water';

export type TreeSpecies =
  | 'pine'
  | 'oak'
  | 'birch'
  | 'blossom'
  | 'ancient'
  | 'maple'
  | 'cypress';

export type HotbarSlotId = 1 | 2 | 3 | 4;

export type ToolKind = 'axe_blade' | 'scythe' | 'torch_bolt' | 'build_hammer';

export type HeldItemVisualKind = 'axe' | 'sword' | 'scythe' | 'torch' | 'wand' | 'hammer';

export type ResourceKey = 'wood' | 'thatch' | 'stone' | 'ore' | 'crystal' | 'bones';

export type MaterialCounts = Record<ResourceKey, number>;

export type BlueprintKind =
  | 'cottage'
  | 'watchtower'
  | 'smithy'
  | 'campfire'
  | 'lantern'
  | 'fence'
  | 'chest';

export interface MissionObjectiveHud {
  id: string;
  landmarkId: string;
  title: string;
  description: string;
  progressLabel: string;
  completed: boolean;
  locked: boolean;
}

export interface StashedBuildingHud {
  id: string;
  kind: BlueprintKind;
  name: string;
  stage: number;
  maxStage: number;
  x: number;
  z: number;
  sanctuaryRadius: number;
}

export type SitPhase = 'none' | 'approach' | 'align' | 'sitDown' | 'sitIdle' | 'standUp';

export interface SmartSeatAnchor {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  seatHeightY: number;
  facingYaw: number;
  kind: 'bench' | 'log' | 'pier' | 'step';
}

export interface HudSnapshot {
  headingDeg: number; // 0 = N, 90 = E, 180 = S, 270 = W
  timeOfDay: number; // 0..24
  timeLabel: string;
  dayCount: number;
  isNight: boolean;
  biome: BiomeId;
  biomeLabel: string;
  orbsCollected: number;
  orbsTotal: number;
  discoveredLandmarks: string[];
  totalLandmarks: number;
  isGliding: boolean;
  isCrouching: boolean;
  inUpdraft: boolean;
  nearbyPrompt: string | null;
  pointerLocked: boolean;
  heroX: number;
  heroZ: number;
  heroSpeed: number;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  inSanctuary: boolean;
  activeSlot: HotbarSlotId;
  activeBlueprint: BlueprintKind;
  materials: MaterialCounts;
  stash: MaterialCounts;
  tonics: number;
  bladeTier: number;
  armorTier: number;
  hasCharm: boolean;
  missions: MissionObjectiveHud[];
  activeMissionText: string | null;
  activeWaveText: string | null;
  nearbyMonsters: number;
  playerStructures: StashedBuildingHud[];
  nearStation: 'chest' | 'smithy' | 'hearth' | null;
  inventoryOpen: boolean;
}

export interface GameSettings {
  hero: HeroId;
  quality: QualityPreset;
  renderScale: number; // 0.65 - 1.5
  shadows: boolean;
  painterlyIntensity: number; // 0.0 - 1.0
  leafPhysics: boolean;
  autoDayCycle: boolean;
  timeOfDay: number; // 0..24 hours (default 11.0 late morning)
  windStrength: number; // 0.2 - 2.0
  muted: boolean;
}

export interface LoadingProgress {
  percent: number;
  stage: string;
}

export interface LandmarkInfo {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  biome: BiomeId;
}

export interface UpdraftZone {
  x: number;
  z: number;
  radius: number;
  height: number;
  liftAccel: number;
}

export interface TreeCollider {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  canopyY: number;
  canopyRadius: number;
  species: TreeSpecies;
  shakeCooldown: number;
  hp?: number;
  felled?: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  hero: 'ranger',
  quality: 'high',
  renderScale: 1.0,
  shadows: true,
  painterlyIntensity: 0.62,
  leafPhysics: true,
  autoDayCycle: true,
  timeOfDay: 11.0,
  windStrength: 1.0,
  muted: false,
};

export const BIOME_LABELS: Record<BiomeId, string> = {
  meadow: 'Sunlit Flower Meadow',
  emerald: 'Deep Emerald Woods',
  autumn: 'Amber Maple Grove',
  mystical: 'Twilight Glade',
  lavender: 'Lavender Cottage Heath',
  highland: 'Highland Observatory Ridge',
  sakura: 'Sakura Mirror Sanctuary',
};
