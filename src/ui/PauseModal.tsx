import { GameSettings } from '../core/types';
import { SkyAndLighting } from '../world/sky';
import { WorldSettingsForm } from './WorldSettingsForm';

interface PauseModalProps {
  settings: GameSettings;
  orbsCollected: number;
  orbsTotal: number;
  onUpdateSettings: (partial: Partial<GameSettings>) => void;
  onResume: () => void;
  onResetPosition: () => void;
  onReturnToTitle: () => void;
}

export function PauseModal({
  settings,
  orbsCollected,
  orbsTotal,
  onUpdateSettings,
  onResume,
  onResetPosition,
  onReturnToTitle,
}: PauseModalProps) {
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(14, 19, 34, 0.72)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pause-title"
    >
      <div
        className="w-full max-w-lg rounded-lg border border-[#f2b749]/45 p-6 text-[#f8f3e6] shadow-2xl"
        style={{ backgroundColor: '#1b2338' }}
      >
        <div className="flex items-baseline justify-between border-b border-[#f8f3e6]/12 pb-4">
          <div>
            <h2 id="pause-title" className="font-display text-2xl font-bold text-[#fff8e8]">
              Paused
            </h2>
            <p className="mt-0.5 text-xs text-[#c5d0e3]">
              Sun-Dew Orbs Discovered:{' '}
              <span className="tabular-nums font-semibold text-[#f2b749]">
                {orbsCollected} / {orbsTotal}
              </span>
            </p>
          </div>
          <span className="tabular-nums text-xs font-medium text-[#f2d699]">
            {SkyAndLighting.formatTimeLabel(settings.timeOfDay)}
          </span>
        </div>

        <div className="mt-5">
          <WorldSettingsForm
            settings={settings}
            onUpdateSettings={onUpdateSettings}
            showRenderScale
            showPhysicsToggles
          />
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#f8f3e6]/12 pt-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onResetPosition}
              className="cursor-pointer rounded-md border border-[#f8f3e6]/20 bg-[#25304a] px-3.5 py-2 text-xs font-semibold text-[#e6edf7] transition-colors hover:border-[#f2b749]/60"
            >
              Reset Position
            </button>
            <button
              type="button"
              onClick={onReturnToTitle}
              className="cursor-pointer rounded-md border border-[#f8f3e6]/20 bg-[#25304a] px-3.5 py-2 text-xs font-semibold text-[#e6edf7] transition-colors hover:border-[#f2b749]/60"
            >
              Title Screen
            </button>
          </div>

          <button
            type="button"
            onClick={onResume}
            className="cursor-pointer rounded-md bg-[#f2b749] px-6 py-2 text-sm font-bold text-[#182032] transition-transform hover:scale-[1.02] active:scale-[0.98]"
          >
            Resume
          </button>
        </div>
      </div>
    </div>
  );
}
