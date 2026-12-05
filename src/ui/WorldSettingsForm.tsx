import { GameSettings, HERO_OPTIONS, HeroId, QualityPreset } from '../core/types';
import { SkyAndLighting } from '../world/sky';

const QUALITY_PRESETS: Array<{ id: QualityPreset; label: string }> = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High HD' },
  { id: 'ultra', label: 'Ultra HD' },
];

interface WorldSettingsFormProps {
  settings: GameSettings;
  onUpdateSettings: (partial: Partial<GameSettings>) => void;
  qualityHeading?: string;
  timeHeading?: string;
  showRenderScale?: boolean;
  showPhysicsToggles?: boolean;
}

/**
 * Shared Graphics & World settings form used cleanly by both the Title menu and Pause modal.
 */
export function WorldSettingsForm({
  settings,
  onUpdateSettings,
  qualityHeading = 'Quality Preset',
  timeHeading = 'Time of Day',
  showRenderScale = false,
  showPhysicsToggles = false,
}: WorldSettingsFormProps) {
  const toggles: Array<{ key: 'shadows' | 'autoDayCycle' | 'leafPhysics'; label: string }> = [
    { key: 'shadows', label: 'Soft Shadows' },
    { key: 'autoDayCycle', label: 'Auto Day Cycle' },
    ...(showPhysicsToggles ? [{ key: 'leafPhysics' as const, label: 'Leaf Physics' }] : []),
  ];

  return (
    <div className="space-y-4">
      <div>
        <span className="block text-xs font-semibold text-[#d9e1f0]">Hero Character</span>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {HERO_OPTIONS.map((h) => {
            const active = settings.hero === h.id;
            return (
              <button
                key={h.id}
                type="button"
                title={h.subtitle}
                data-testid={`hero-option-${h.id}`}
                onClick={() => onUpdateSettings({ hero: h.id as HeroId })}
                className={`cursor-pointer rounded-md border px-1.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-[#f2b749] bg-[#f2b749] text-[#182032]'
                    : 'border-[#f8f3e6]/15 bg-[#25304a] text-[#e8eef7] hover:border-[#f2b749]/60'
                }`}
              >
                {h.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <span className="block text-xs font-semibold text-[#d9e1f0]">{qualityHeading}</span>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {QUALITY_PRESETS.map((q) => {
            const active = settings.quality === q.id;
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => onUpdateSettings({ quality: q.id })}
                className={`cursor-pointer rounded-md border px-2 py-2 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-[#f2b749] bg-[#f2b749] text-[#182032]'
                    : 'border-[#f8f3e6]/15 bg-[#25304a] text-[#e8eef7] hover:border-[#f2b749]/60'
                }`}
              >
                {q.label}
              </button>
            );
          })}
        </div>
      </div>

      <label className="block">
        <div className="flex items-center justify-between text-xs font-medium text-[#d9e1f0]">
          <span>Painterly Brush Intensity</span>
          <span className="tabular-nums text-[#f2b749]">{Math.round(settings.painterlyIntensity * 100)}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={settings.painterlyIntensity}
          onChange={(e) => onUpdateSettings({ painterlyIntensity: parseFloat(e.target.value) })}
          className="atelier-slider mt-2 w-full"
        />
      </label>

      {showRenderScale && (
        <label className="block">
          <div className="flex items-center justify-between text-xs font-medium text-[#d9e1f0]">
            <span>Render Scale</span>
            <span className="tabular-nums text-[#f2b749]">{Math.round(settings.renderScale * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.65}
            max={1.4}
            step={0.05}
            value={settings.renderScale}
            onChange={(e) => onUpdateSettings({ renderScale: parseFloat(e.target.value) })}
            className="atelier-slider mt-2 w-full"
          />
        </label>
      )}

      <label className="block">
        <div className="flex items-center justify-between text-xs font-medium text-[#d9e1f0]">
          <span>{timeHeading}</span>
          <span className="tabular-nums text-[#f2b749]">{SkyAndLighting.formatTimeLabel(settings.timeOfDay)}</span>
        </div>
        <input
          type="range"
          min={0}
          max={24}
          step={0.1}
          value={settings.timeOfDay}
          onChange={(e) => onUpdateSettings({ timeOfDay: parseFloat(e.target.value) })}
          className="atelier-slider mt-2 w-full"
        />
      </label>

      <div className="grid grid-cols-2 gap-2.5 pt-1">
        {toggles.map((t) => (
          <label
            key={t.key}
            className="flex cursor-pointer items-center justify-between rounded-md border border-[#f8f3e6]/12 bg-[#232d45] px-3 py-2 text-xs font-medium"
          >
            <span>{t.label}</span>
            <input
              type="checkbox"
              checked={settings[t.key]}
              onChange={(e) => onUpdateSettings({ [t.key]: e.target.checked } as Partial<GameSettings>)}
              className="h-4 w-4 accent-[#f2b749]"
            />
          </label>
        ))}
      </div>
    </div>
  );
}
