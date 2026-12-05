import { useEffect, useState } from 'react';
import { GameSettings, HERO_OPTIONS } from '../core/types';
import { SkyAndLighting } from '../world/sky';
import { WorldSettingsForm } from './WorldSettingsForm';

interface TitleOverlayProps {
  settings: GameSettings;
  onStart: () => void;
  onUpdateSettings: (partial: Partial<GameSettings>) => void;
}

const CONTROLS_LIST: Array<[string, string]> = [
  ['W A S D / Arrows', 'Walk & explore freely'],
  ['Shift', 'Run swiftly'],
  ['Space', 'Jump (hold in wind rings to Soar)'],
  ['1 - 4', 'Hotbar: Axe/Sword · Scythe · Torch/Bolt · Build Hammer'],
  ['Left Click / F', 'Chop trees · Scythe grass · Attack monsters'],
  ['Right Click / Alt / C', 'Dodge roll & evade strikes'],
  ['E', 'Build stage · Mission shrine · Harvest/Chest'],
  ['R', 'Rest at Campfire or Built Hearth (Heal & Dawn/Dusk)'],
  ['B / I · Q', 'Open Backpack & Craft · Drink Healing Tonic'],
  ['H · Tab / G · P', 'Switch Hero · World Map · Photo Mode'],
];

/**
 * Polished Start Menu layered over the live cinematic 3D forest flyover.
 */
export function TitleOverlay({
  settings,
  onStart,
  onUpdateSettings,
}: TitleOverlayProps) {
  const [submenu, setSubmenu] = useState<'none' | 'settings' | 'controls'>('none');

  const openSubmenu = (next: 'none' | 'settings' | 'controls') => {
    setSubmenu(next);
  };

  useEffect(() => {
    if (submenu === 'none') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        openSubmenu('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submenu]);

  return (
    <div className="pointer-events-none fixed inset-0 z-30 flex flex-col justify-between p-6 sm:p-10">
      {/* Subtle left-side painted vignette scrim solely for legible typography over sunlit sky */}
      <div
        className="pointer-events-none fixed inset-0 -z-10"
        style={{
          background:
            'radial-gradient(ellipse at 20% 34%, rgba(16, 22, 40, 0.72) 0%, rgba(16, 22, 40, 0.34) 44%, rgba(16, 22, 40, 0.0) 76%), linear-gradient(to top, rgba(16, 22, 40, 0.68) 0%, rgba(16, 22, 40, 0.0) 26%)',
        }}
      />

      {/* Left-aligned bespoke SVG Title Emblem & Vertical Start Menu */}
      <div className="pointer-events-auto my-auto max-w-md">
        <svg
          width="380"
          height="116"
          viewBox="0 0 380 116"
          fill="none"
          role="img"
          aria-label="Verdantia — The Living Painted Forest"
          className="max-w-full"
        >
          {/* Painterly golden botanical flourish above the title */}
          <path
            d="M12 24C46 11 94 11 136 22C164 28 190 16 220 18"
            stroke="#f2b749"
            strokeWidth="2.6"
            strokeLinecap="round"
            opacity="0.95"
          />
          <path
            d="M18 22C24 12 36 10 42 18C34 22 26 24 18 22Z"
            fill="#8dd166"
            stroke="#1a2136"
            strokeWidth="1.2"
          />
          <circle cx="228" cy="18" r="3.4" fill="#f2b749" />
          <text
            x="4"
            y="84"
            fill="#fff9ec"
            stroke="#1b2136"
            strokeWidth="5.5"
            style={{
              fontFamily: "'Fraunces', Georgia, serif",
              fontSize: '66px',
              fontWeight: 700,
              letterSpacing: '0.02em',
              paintOrder: 'stroke fill',
            }}
          >
            Verdantia
          </text>
          <text
            x="8"
            y="108"
            fill="#f4d89b"
            stroke="#182033"
            strokeWidth="3.2"
            style={{
              fontFamily: "'Plus Jakarta Sans', sans-serif",
              fontSize: '14px',
              fontWeight: 600,
              letterSpacing: '0.18em',
              paintOrder: 'stroke fill',
            }}
          >
            THE LIVING PAINTED FOREST
          </text>
        </svg>

        {/* Live 3D Hero Chooser Strip */}
        <div className="mt-6 max-w-sm">
          <div className="painted-text-shadow mb-1.5 flex items-center justify-between text-[11px] font-semibold tracking-wider text-[#f4d89b]">
            <span>CHOOSE ADVENTURER</span>
            <span className="text-[#fff6db]">
              {HERO_OPTIONS.find((h) => h.id === settings.hero)?.subtitle}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {HERO_OPTIONS.map((h) => {
              const active = settings.hero === h.id;
              return (
                <button
                  key={h.id}
                  type="button"
                  data-testid={`title-hero-${h.id}`}
                  onClick={() => onUpdateSettings({ hero: h.id })}
                  className={`cursor-pointer rounded-md border px-2 py-1.5 text-xs font-bold shadow-md transition-all ${
                    active
                      ? 'border-[#ffe29a] bg-[#f2b749] text-[#182032]'
                      : 'border-[#f8f3e6]/25 bg-[#1b2338]/90 text-[#f8f3e6] hover:border-[#f2b749]/70 hover:bg-[#25314d]'
                  }`}
                >
                  {h.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Primary Start Menu Action Stack */}
        <nav aria-label="Main Menu" className="mt-4 flex max-w-[270px] flex-col gap-3">
          <button
            type="button"
            data-start="true"
            onClick={onStart}
            className="flex cursor-pointer items-center justify-between rounded-md border-2 border-[#ffe29a] bg-[#f2b749] px-6 py-3.5 text-left text-base font-bold tracking-wide text-[#182032] shadow-xl transition-transform duration-150 hover:scale-[1.02] hover:bg-[#f7c564] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fff6db] active:scale-[0.98]"
          >
            <span>Start Adventure</span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => openSubmenu('settings')}
              className="cursor-pointer rounded-md border border-[#f2b749]/55 bg-[#1b2338]/92 px-4 py-2.5 text-sm font-semibold text-[#f8f3e6] shadow-md transition-colors hover:border-[#f2b749] hover:bg-[#25314d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f2b749]"
            >
              Settings
            </button>
            <button
              type="button"
              onClick={() => openSubmenu('controls')}
              className="cursor-pointer rounded-md border border-[#f8f3e6]/30 bg-[#1b2338]/92 px-4 py-2.5 text-sm font-semibold text-[#f8f3e6] shadow-md transition-colors hover:border-[#f2b749] hover:bg-[#25314d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f2b749]"
            >
              Controls
            </button>
          </div>
        </nav>
      </div>

      {/* Quiet single-line bottom controls strip */}
      <div className="painted-text-shadow flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[#f5efe0]/92 sm:text-sm">
        <span>
          WASD Move · 1-4 Tools · Click/F Chop &amp; Fight · Right-Click Dodge · E Build/Mission · R Rest · B Bag
        </span>
        <span className="text-[#f2d699]">Press Enter or click Start Adventure</span>
      </div>

      {/* In-Menu Settings Modal */}
      {submenu === 'settings' && (
        <div
          className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(14, 19, 34, 0.74)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="menu-settings-title"
        >
          <div
            className="w-full max-w-md rounded-lg border border-[#f2b749]/50 p-6 text-[#f8f3e6] shadow-2xl"
            style={{ backgroundColor: '#1b2338' }}
          >
            <div className="flex items-baseline justify-between border-b border-[#f8f3e6]/12 pb-3.5">
              <h2 id="menu-settings-title" className="font-display text-2xl font-bold text-[#fff8e8]">
                Graphics &amp; World
              </h2>
              <span className="tabular-nums text-xs font-medium text-[#f2d699]">
                {SkyAndLighting.formatTimeLabel(settings.timeOfDay)}
              </span>
            </div>

            <div className="mt-5">
              <WorldSettingsForm
                settings={settings}
                onUpdateSettings={onUpdateSettings}
                qualityHeading="Visual Quality"
                timeHeading="Starting Time of Day"
              />
            </div>

            <div className="mt-6 flex items-center justify-end gap-3 border-t border-[#f8f3e6]/12 pt-4">
              <button
                type="button"
                onClick={() => openSubmenu('none')}
                className="cursor-pointer rounded-md border border-[#f8f3e6]/20 bg-[#25304a] px-4 py-2 text-xs font-semibold text-[#f8f3e6] hover:border-[#f2b749]/60"
              >
                Back
              </button>
              <button
                type="button"
                onClick={() => {
                  openSubmenu('none');
                  onStart();
                }}
                className="cursor-pointer rounded-md bg-[#f2b749] px-5 py-2 text-xs font-bold text-[#182032] hover:bg-[#f7c564]"
              >
                Start Adventure
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-Menu Controls Modal */}
      {submenu === 'controls' && (
        <div
          className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(14, 19, 34, 0.74)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="menu-controls-title"
        >
          <div
            className="w-full max-w-md rounded-lg border border-[#f2b749]/50 p-6 text-[#f8f3e6] shadow-2xl"
            style={{ backgroundColor: '#1b2338' }}
          >
            <div className="border-b border-[#f8f3e6]/12 pb-3.5">
              <h2 id="menu-controls-title" className="font-display text-2xl font-bold text-[#fff8e8]">
                Controls
              </h2>
            </div>

            <dl className="mt-4 divide-y divide-[#f8f3e6]/10 text-xs">
              {CONTROLS_LIST.map(([keyLabel, action]) => (
                <div key={keyLabel} className="flex items-center justify-between py-2.5">
                  <dt className="font-semibold text-[#f2b749]">{keyLabel}</dt>
                  <dd className="text-[#e6edf7]">{action}</dd>
                </div>
              ))}
            </dl>

            <div className="mt-5 flex items-center justify-end gap-3 border-t border-[#f8f3e6]/12 pt-4">
              <button
                type="button"
                onClick={() => openSubmenu('none')}
                className="cursor-pointer rounded-md border border-[#f8f3e6]/20 bg-[#25304a] px-4 py-2 text-xs font-semibold text-[#f8f3e6] hover:border-[#f2b749]/60"
              >
                Back
              </button>
              <button
                type="button"
                onClick={() => {
                  openSubmenu('none');
                  onStart();
                }}
                className="cursor-pointer rounded-md bg-[#f2b749] px-5 py-2 text-xs font-bold text-[#182032] hover:bg-[#f7c564]"
              >
                Start Adventure
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
