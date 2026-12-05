import { CRAFT_RECIPES, CraftRecipeId } from '../core/inventory';
import { BlueprintKind, HudSnapshot, ResourceKey } from '../core/types';
import { BLUEPRINT_CATALOG, BLUEPRINT_ORDER } from '../world/buildingCatalog';

interface InventoryModalProps {
  hud: HudSnapshot;
  onCraft: (id: CraftRecipeId) => void;
  onUseTonic: () => void;
  onDepositStash: (key: ResourceKey) => void;
  onWithdrawStash: (key: ResourceKey) => void;
  onSelectBlueprint: (kind: BlueprintKind) => void;
  onClose: () => void;
}

const RESOURCE_META: Array<{ key: ResourceKey; label: string; color: string }> = [
  { key: 'wood', label: 'Wood Logs', color: '#c48a4c' },
  { key: 'thatch', label: 'Grass Thatch', color: '#a8cf59' },
  { key: 'stone', label: 'Stone', color: '#9aa8bd' },
  { key: 'ore', label: 'Iron Ore', color: '#6cbcf2' },
  { key: 'crystal', label: 'Sun-Crystals', color: '#ffe066' },
  { key: 'bones', label: 'Monster Bones', color: '#dfd6f7' },
];

export function InventoryModal({
  hud,
  onCraft,
  onUseTonic,
  onDepositStash,
  onWithdrawStash,
  onSelectBlueprint,
  onClose,
}: InventoryModalProps) {
  const atSmithy = hud.nearStation === 'smithy';
  const atChest = hud.nearStation === 'chest';

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(14, 19, 34, 0.74)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="inventory-title"
      data-testid="inventory-modal"
    >
      <div
        className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-[#f2b749]/50 p-5 text-[#f8f3e6] shadow-2xl"
        style={{ backgroundColor: '#1b2338' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f8f3e6]/12 pb-3">
          <div>
            <h2 id="inventory-title" className="font-display text-2xl font-bold text-[#fff8e8]">
              Adventurer Backpack &amp; Crafting
            </h2>
            <p className="text-xs text-[#c5d0e3]">
              Blade Tier {hud.bladeTier}/2 · Mail Tier {hud.armorTier}/2 ·{' '}
              {hud.hasCharm ? 'Sunward Charm Active' : 'No Charm'} · Tonics:{' '}
              <span className="font-semibold text-[#89f59d]">{hud.tonics}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onUseTonic}
              disabled={hud.tonics <= 0 || hud.hp >= hud.maxHp}
              className="cursor-pointer rounded-md border border-[#89f59d]/50 bg-[#233a35] px-3 py-1.5 text-xs font-semibold text-[#c9ffda] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Drink Tonic ({hud.tonics}) [Q]
            </button>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-md border border-[#f8f3e6]/25 bg-[#25304a] px-3 py-1.5 text-xs font-bold text-[#fff6e0] hover:border-[#f2b749]"
            >
              Close (B)
            </button>
          </div>
        </div>

        {/* Material Counts */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {RESOURCE_META.map((r) => (
            <div
              key={r.key}
              className="flex items-center justify-between rounded-md border border-[#f8f3e6]/10 bg-[#222c46] px-3 py-2 text-xs"
            >
              <span className="flex items-center gap-2 font-medium text-[#e6edf7]">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: r.color }} />
                {r.label}
              </span>
              <span className="tabular-nums text-sm font-bold text-[#fff6db]">{hud.materials[r.key]}</span>
            </div>
          ))}
        </div>

        {/* Crafting & Smithy Forge */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-bold tracking-wider text-[#f2d699] uppercase">
              Crafting &amp; Forging
            </h3>
            <span className="text-[11px] text-[#9eb0cf]">
              {atSmithy ? 'Smithy Anvil Connected' : 'Stand beside a completed Smithy Shed to forge Tier upgrades'}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CRAFT_RECIPES.map((rec) => {
              const costText = Object.entries(rec.cost)
                .filter(([, v]) => (v ?? 0) > 0)
                .map(([k, v]) => `${v} ${k}`)
                .join(' · ');
              const canAfford = Object.entries(rec.cost).every(
                ([k, v]) => (v ?? 0) <= hud.materials[k as ResourceKey]
              );
              const needsSmithy = rec.station === 'smithy' && !atSmithy;
              return (
                <div
                  key={rec.id}
                  className="flex flex-col justify-between rounded-md border border-[#f8f3e6]/12 bg-[#232d48] p-3 text-xs"
                >
                  <div>
                    <div className="flex items-center justify-between font-bold text-[#fff8e8]">
                      <span>{rec.label}</span>
                      <span className="rounded bg-[#182034] px-1.5 py-0.5 text-[10px] font-semibold text-[#f2b749]">
                        {rec.station === 'smithy' ? 'Smithy' : 'Portable'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[#c5d0e3]">{rec.description}</p>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between border-t border-[#f8f3e6]/10 pt-2">
                    <span className="text-[11px] text-[#f2d699]">{costText}</span>
                    <button
                      type="button"
                      data-testid={`craft-${rec.id}`}
                      onClick={() => onCraft(rec.id)}
                      disabled={!canAfford || needsSmithy}
                      className="cursor-pointer rounded bg-[#f2b749] px-2.5 py-1 text-[11px] font-bold text-[#182032] disabled:cursor-not-allowed disabled:bg-[#3a4560] disabled:text-[#98a6bf]"
                    >
                      {needsSmithy ? 'Need Smithy' : 'Craft'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Oak Storage Chest Transfer UI when standing near Chest */}
        {atChest && (
          <div className="mt-5 rounded-md border border-[#f2b749]/35 bg-[#202942] p-3">
            <h3 className="mb-2 text-xs font-bold tracking-wider text-[#f2d699] uppercase">
              Oak Storage Chest Bank (Transfer ±5)
            </h3>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {RESOURCE_META.map((r) => (
                <div key={r.key} className="flex items-center justify-between rounded bg-[#182034] px-2.5 py-1.5 text-xs">
                  <span>
                    {r.label}: <strong className="text-[#fff6db]">{hud.stash[r.key]}</strong>
                  </span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onDepositStash(r.key)}
                      disabled={hud.materials[r.key] <= 0}
                      className="cursor-pointer rounded bg-[#334162] px-2 py-0.5 text-[11px] font-semibold text-[#fff6e0] disabled:opacity-40"
                    >
                      +5 Store
                    </button>
                    <button
                      type="button"
                      onClick={() => onWithdrawStash(r.key)}
                      disabled={hud.stash[r.key] <= 0}
                      className="cursor-pointer rounded bg-[#334162] px-2 py-0.5 text-[11px] font-semibold text-[#fff6e0] disabled:opacity-40"
                    >
                      -5 Take
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* House & Prop Blueprints Reference */}
        <div className="mt-5">
          <h3 className="mb-2 text-xs font-bold tracking-wider text-[#f2d699] uppercase">
            House &amp; Sanctuary Blueprints (Slot 4 Build Hammer)
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {BLUEPRINT_ORDER.map((kind) => {
              const def = BLUEPRINT_CATALOG[kind];
              const plotCost = Object.entries(def.stageCosts[0])
                .map(([k, v]) => `${v} ${k}`)
                .join(' · ');
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => {
                    onSelectBlueprint(kind);
                    onClose();
                  }}
                  className="flex cursor-pointer items-center justify-between rounded-md border border-[#f8f3e6]/12 bg-[#232d48] px-3 py-2 text-left text-xs transition-colors hover:border-[#f2b749]"
                >
                  <div>
                    <div className="font-bold text-[#fff8e8]">{def.name}</div>
                    <div className="text-[11px] text-[#b9c6db]">{def.description}</div>
                  </div>
                  <span className="ml-2 shrink-0 text-[11px] font-semibold text-[#f2d699]">{plotCost}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
