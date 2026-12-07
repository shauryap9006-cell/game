import React, { useEffect, useRef, useState } from 'react';
import { PERF_FLAGS } from '../core/perfFlags';
import { BlueprintKind, HERO_OPTIONS, HeroId, HotbarSlotId, HudSnapshot } from '../core/types';
import { BLUEPRINT_CATALOG, BLUEPRINT_ORDER } from '../world/buildingCatalog';

interface GameHudProps {
  hud: HudSnapshot;
  heroId: HeroId;
  muted: boolean;
  toast: string | null;
  onTouchMove: (x: number, z: number, sprint: boolean) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchJump: (pressed: boolean) => void;
  onTouchInteract: () => void;
  onTouchAttack: () => void;
  onSelectSlot: (slot: HotbarSlotId) => void;
  onSelectBlueprint: (kind: BlueprintKind) => void;
  onRotateBlueprint: () => void;
  onToggleInventory: () => void;
  onUseTonic: () => void;
  onCycleHero: () => void;
  onToggleMute: () => void;
  onOpenMap: () => void;
  onEnterPhotoMode: () => void;
  onPause: () => void;
}

const CARDINALS = [
  { deg: 0, label: 'N' },
  { deg: 45, label: 'NE' },
  { deg: 90, label: 'E' },
  { deg: 135, label: 'SE' },
  { deg: 180, label: 'S' },
  { deg: 225, label: 'SW' },
  { deg: 270, label: 'W' },
  { deg: 315, label: 'NW' },
];

function getCardinalDirection(deg: number): string {
  const idx = Math.round(((deg % 360) / 45)) % 8;
  return CARDINALS[idx]?.label ?? 'N';
}

export const GameHud = React.memo(function GameHud({
  hud,
  heroId,
  muted,
  toast,
  onTouchMove,
  onTouchLook,
  onTouchJump,
  onTouchInteract,
  onTouchAttack,
  onSelectSlot,
  onSelectBlueprint,
  onRotateBlueprint,
  onToggleInventory,
  onUseTonic,
  onCycleHero,
  onToggleMute,
  onOpenMap,
  onEnterPhotoMode,
  onPause,
}: GameHudProps) {
  const heroLabel = HERO_OPTIONS.find((h) => h.id === heroId)?.label ?? 'Rowan';
  const [showHint, setShowHint] = useState(true);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  const joyOriginRef = useRef<{ x: number; y: number } | null>(null);
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });
  const lookTouchRef = useRef<{ id: number; x: number; y: number } | null>(null);

  useEffect(() => {
    setIsTouchDevice('ontouchstart' in window || navigator.maxTouchPoints > 0);
    const timer = window.setTimeout(() => setShowHint(false), 12000);
    return () => window.clearTimeout(timer);
  }, []);

  const handleJoyStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.changedTouches[0];
    if (!t) return;
    joyOriginRef.current = { x: t.clientX, y: t.clientY };
    setJoyKnob({ x: 0, y: 0 });
  };

  const handleJoyMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!joyOriginRef.current) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const maxR = 42;
    let dx = t.clientX - joyOriginRef.current.x;
    let dy = t.clientY - joyOriginRef.current.y;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    setJoyKnob({ x: dx, y: dy });
    onTouchMove(dx / maxR, -dy / maxR, dist > maxR * 0.85);
  };

  const handleJoyEnd = () => {
    joyOriginRef.current = null;
    setJoyKnob({ x: 0, y: 0 });
    onTouchMove(0, 0, false);
  };

  const handleLookStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.changedTouches[0];
    if (!t) return;
    lookTouchRef.current = { id: t.identifier, x: t.clientX, y: t.clientY };
  };

  const handleLookMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!lookTouchRef.current) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === lookTouchRef.current.id) {
        const dx = t.clientX - lookTouchRef.current.x;
        const dy = t.clientY - lookTouchRef.current.y;
        lookTouchRef.current.x = t.clientX;
        lookTouchRef.current.y = t.clientY;
        onTouchLook(dx * 1.9, dy * 1.6);
        break;
      }
    }
  };

  const handleLookEnd = () => {
    lookTouchRef.current = null;
  };

  const cardinal = getCardinalDirection(hud.headingDeg);
  const hpPct = Math.max(0, Math.min(100, (hud.hp / Math.max(1, hud.maxHp)) * 100));
  const stamPct = Math.max(0, Math.min(100, (hud.stamina / Math.max(1, hud.maxStamina)) * 100));

  const slots: Array<{ id: HotbarSlotId; name: string; hint: string }> = [
    { id: 1, name: heroId === 'knight' ? 'Sword' : 'Axe', hint: 'Chop & Slash' },
    { id: 2, name: 'Scythe', hint: 'Cut Grass & Sweep' },
    { id: 3, name: heroId === 'mage' ? 'Wand' : 'Torch', hint: 'Light & Bolt' },
    { id: 4, name: 'Build', hint: 'Place House' },
  ];

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-5">
      {/* Top Perimeter Strip */}
      <div className="flex items-start justify-between gap-4">
        {/* Top-Left: Biome, Vitals & Material Pills */}
        <div className="flex flex-col gap-1.5">
          <div className="painted-text-shadow flex flex-col gap-0.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#fff9eb]">
              <span className="font-display text-base tracking-wide">{hud.biomeLabel}</span>
              <span aria-hidden="true" className="text-[#f2b749]">·</span>
              <span className="tabular-nums text-xs font-medium text-[#f2d699]">
                Day {hud.dayCount} · {hud.timeLabel}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs font-medium text-[#e6dfd0]">
              <span className="tabular-nums font-semibold text-[#fff6db]">
                {hud.orbsCollected} / {hud.orbsTotal}
              </span>
              <span className="text-[#d4dce8]">Orbs</span>
              <span aria-hidden="true" className="text-[#f2b749]">·</span>
              <span className="tabular-nums font-semibold text-[#f2d699]">
                {hud.discoveredLandmarks.length} / {hud.totalLandmarks}
              </span>
              <span className="text-[#d4dce8]">Monuments</span>
            </div>
          </div>

          {/* Health & Stamina Bars */}
          <div
            className="flex w-52 flex-col gap-1 rounded-md border border-[#f2b749]/35 px-2.5 py-1.5"
            style={{ backgroundColor: 'rgba(18, 25, 42, 0.72)' }}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="text-[#ffb4bc]">HP {hud.hp}/{hud.maxHp}</span>
              {hud.inSanctuary ? (
                <span className="text-[10px] font-bold tracking-wide text-[#7ef7b4]">SAFE SANCTUARY</span>
              ) : hud.isNight ? (
                <span className="text-[10px] font-bold tracking-wide text-[#ff91a0]">
                  NIGHT ({hud.nearbyMonsters} NEAR)
                </span>
              ) : null}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#101625]">
              <div
                className={`h-full rounded-full bg-gradient-to-r from-[#d93d54] to-[#ff7685] ${PERF_FLAGS.opt_governor_ui_audio ? 'w-full origin-left transition-transform duration-150' : 'transition-all duration-150'}`}
                style={PERF_FLAGS.opt_governor_ui_audio ? { transform: `scaleX(${hpPct / 100})` } : { width: `${hpPct}%` }}
              />
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#101625]">
              <div
                className={`h-full rounded-full bg-gradient-to-r from-[#45b89a] to-[#7ef7e8] ${PERF_FLAGS.opt_governor_ui_audio ? 'w-full origin-left transition-transform duration-100' : 'transition-all duration-100'}`}
                style={PERF_FLAGS.opt_governor_ui_audio ? { transform: `scaleX(${stamPct / 100})` } : { width: `${stamPct}%` }}
              />
            </div>
          </div>

          {/* Compact Resource Counts */}
          <div
            className="flex flex-wrap items-center gap-2 rounded-md border border-[#f8f3e6]/15 px-2.5 py-1 text-[11px] font-semibold text-[#fff6db]"
            style={{ backgroundColor: 'rgba(18, 25, 42, 0.68)' }}
            data-testid="resource-counters"
          >
            <span>Wood <strong className="text-[#f2b749]">{hud.materials.wood}</strong></span>
            <span>Thatch <strong className="text-[#a8e67e]">{hud.materials.thatch}</strong></span>
            <span>Stone <strong className="text-[#b8c7db]">{hud.materials.stone}</strong></span>
            <span>Ore <strong className="text-[#78d2ff]">{hud.materials.ore}</strong></span>
            <span>Crystal <strong className="text-[#ffe270]">{hud.materials.crystal}</strong></span>
          </div>
        </div>

        {/* Top-Center Compass */}
        <div
          className="hidden flex-col items-center sm:flex"
          aria-label={`Compass heading ${Math.round(hud.headingDeg)} degrees ${cardinal}`}
        >
          <div
            className="flex items-center gap-3 rounded-md border border-[#f2b749]/45 px-4 py-1 text-xs font-semibold text-[#fff8e8]"
            style={{ backgroundColor: 'rgba(22, 29, 48, 0.72)' }}
          >
            <span className="text-[#f2d699]">{cardinal}</span>
            <span aria-hidden="true" className="text-[#f2b749]/60">|</span>
            <span className="tabular-nums">{Math.round(hud.headingDeg)}°</span>
          </div>
          {hud.activeWaveText && (
            <div
              className="mt-1.5 rounded border border-[#ff707e]/75 px-3 py-1 text-xs font-bold text-[#ffd6dc]"
              style={{ backgroundColor: 'rgba(48, 16, 26, 0.85)' }}
            >
              {hud.activeWaveText}
            </div>
          )}
        </div>

        {/* Top-Right Controls & Monument Mission Tracker */}
        <div className="flex flex-col items-end gap-2">
          <div className="pointer-events-auto flex items-center gap-1.5">
            <button
              type="button"
              tabIndex={-1}
              data-testid="hero-cycle-button"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleHero();
              }}
              aria-label={`Switch hero (${heroLabel}) (H)`}
              title={`Hero: ${heroLabel} (H)`}
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[#f2b749]/45 px-2.5 text-xs font-semibold text-[#fff6e0] transition-colors hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              <span>{heroLabel}</span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              data-testid="bag-button"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleInventory();
              }}
              aria-label="Backpack & Crafting (B)"
              title="Backpack & Crafting (B / I)"
              className="flex h-9 cursor-pointer items-center gap-1 rounded-md border border-[#f2b749]/45 px-2.5 text-xs font-semibold text-[#fff6e0] hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              Bag (B)
            </button>

            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute();
              }}
              aria-label={muted ? 'Unmute audio (M)' : 'Mute audio (M)'}
              title={muted ? 'Unmute (M)' : 'Mute (M)'}
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#f2b749]/45 text-[#fff6e0] hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              {muted ? '🔇' : '🔊'}
            </button>

            <button
              type="button"
              tabIndex={-1}
              data-testid="map-button"
              onClick={(e) => {
                e.currentTarget.blur();
                onOpenMap();
              }}
              aria-label="World Map (Tab / G)"
              title="World Map (Tab / G)"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#f2b749]/45 text-xs font-bold text-[#fff6e0] hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              Map
            </button>

            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onEnterPhotoMode();
              }}
              aria-label="Photo Mode (P)"
              title="Photo Mode (P)"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#f2b749]/45 text-xs font-bold text-[#fff6e0] hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              Cam
            </button>

            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onPause();
              }}
              aria-label="Pause Menu (Esc)"
              title="Pause Menu (Esc)"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-[#f2b749]/45 text-xs font-bold text-[#fff6e0] hover:border-[#f2b749] hover:bg-[#2a3654]"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.78)' }}
            >
              ||
            </button>
          </div>

          {/* Compact Monument Missions Tracker */}
          {hud.missions.length > 0 && (
            <div
              className="hidden w-72 rounded-md border border-[#f2b749]/35 p-2.5 text-[11px] text-[#e8eef7] md:block"
              style={{ backgroundColor: 'rgba(18, 25, 42, 0.80)' }}
            >
              <div className="mb-1.5 font-bold tracking-wider text-[#f2d699] uppercase">
                Monument Missions
              </div>
              <div className="space-y-1">
                {hud.missions.map((m) => (
                  <div key={m.id} className="flex items-start justify-between gap-2">
                    <span className={m.completed ? 'text-[#87eba6] line-through' : m.locked ? 'text-[#b7c4db]' : 'text-[#fff7e6]'}>
                      {m.completed ? '✓ ' : m.locked ? '🔒 ' : '• '}
                      {m.title}
                    </span>
                    <span className="shrink-0 text-[10px] text-[#f2d699]">{m.progressLabel}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Perimeter: Toast, Prompt, Blueprint Strip & 1-4 Hotbar */}
      <div className="flex flex-col items-center gap-2">
        {toast && (
          <div
            className="rounded-md border border-[#f2b749]/65 px-4 py-1.5 text-sm font-semibold text-[#fff9eb] shadow-md"
            style={{ backgroundColor: 'rgba(22, 29, 48, 0.88)' }}
            role="status"
          >
            {toast}
          </div>
        )}

        {hud.inUpdraft && (
          <div className="painted-text-shadow text-xs font-bold tracking-wider text-[#7ef7e8]">
            WIND UPDRAFT · HOLD SPACE TO SOAR
          </div>
        )}

        {hud.nearbyPrompt && !toast && (
          <div
            className="rounded border border-[#f2b749]/40 px-3 py-1 text-xs font-semibold text-[#fff5d9]"
            style={{ backgroundColor: 'rgba(18, 24, 42, 0.72)' }}
          >
            {hud.nearbyPrompt}
          </div>
        )}

        {/* Build Mode Blueprint Bar */}
        {hud.activeSlot === 4 && (
          <div
            className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 rounded-md border border-[#f2b749]/45 p-1.5 text-[11px]"
            style={{ backgroundColor: 'rgba(20, 27, 45, 0.86)' }}
          >
            {BLUEPRINT_ORDER.map((k) => {
              const active = hud.activeBlueprint === k;
              const def = BLUEPRINT_CATALOG[k];
              return (
                <button
                  key={k}
                  type="button"
                  data-testid={`blueprint-${k}`}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSelectBlueprint(k);
                  }}
                  className={`cursor-pointer rounded px-2 py-1 font-semibold transition-colors ${
                    active ? 'bg-[#f2b749] text-[#182032]' : 'bg-[#283454] text-[#e6edf7] hover:bg-[#35446b]'
                  }`}
                >
                  {def.name}
                </button>
              );
            })}
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onRotateBlueprint();
              }}
              className="cursor-pointer rounded border border-[#f2b749]/40 px-2 py-1 font-semibold text-[#f2d699]"
            >
              Rotate (V / RClick)
            </button>
          </div>
        )}

        {/* 1-4 Hotbar + Healing Tonic Quick Button */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          {slots.map((s) => {
            const active = hud.activeSlot === s.id;
            return (
              <button
                key={s.id}
                type="button"
                tabIndex={-1}
                data-testid={`hotbar-slot-${s.id}`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectSlot(s.id);
                }}
                title={s.hint}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-bold ${
                  active
                    ? 'border-[#ffe29a] bg-[#f2b749] text-[#182032] shadow-lg'
                    : 'border-[#f8f3e6]/25 bg-[#1b2338]/85 text-[#f8f3e6] hover:border-[#f2b749]/70'
                }`}
              >
                <span className="opacity-70">[{s.id}]</span>
                <span>{s.name}</span>
              </button>
            );
          })}

          <button
            type="button"
            tabIndex={-1}
            data-testid="quick-tonic-button"
            onClick={(e) => {
              e.currentTarget.blur();
              onUseTonic();
            }}
            className="flex cursor-pointer items-center gap-1 rounded-md border border-[#89f59d]/45 bg-[#1c2f33]/90 px-2.5 py-1.5 text-xs font-bold text-[#c7ffdb] hover:border-[#89f59d]"
          >
            [Q] Tonic ({hud.tonics})
          </button>
        </div>

        {!isTouchDevice && (
          <div
            className={`rounded-md px-3.5 py-1 text-center text-[11px] font-medium text-[#fff8e8]/95 transition-opacity duration-700 ${
              showHint ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ backgroundColor: 'rgba(18, 24, 42, 0.62)' }}
          >
            Left-Click / F: Chop · Scythe · Fight · Build | Right-Click / C / Alt: Dodge | E: Build/Mission | R: Rest at Hearth | B: Bag
          </div>
        )}
      </div>

      {/* Mobile Touch Controls */}
      {isTouchDevice && (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex items-end justify-between px-5">
          <div
            className="pointer-events-auto relative h-28 w-28 touch-none rounded-full border border-[#f2b749]/45"
            style={{ backgroundColor: 'rgba(22, 29, 48, 0.52)' }}
            onTouchStart={handleJoyStart}
            onTouchMove={handleJoyMove}
            onTouchEnd={handleJoyEnd}
            onTouchCancel={handleJoyEnd}
            aria-label="Movement joystick"
          >
            <div
              className="absolute left-1/2 top-1/2 h-11 w-11 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#fff6e0] bg-[#f2b749]/85"
              style={{ transform: `translate(calc(-50% + ${joyKnob.x}px), calc(-50% + ${joyKnob.y}px))` }}
            />
          </div>

          <div className="pointer-events-auto flex items-end gap-2.5">
            <div
              className="h-24 w-24 touch-none rounded-lg border border-[#f8f3e6]/25 text-center text-[11px] leading-[96px] text-[#f8f3e6]/65"
              style={{ backgroundColor: 'rgba(22, 29, 48, 0.42)' }}
              onTouchStart={handleLookStart}
              onTouchMove={handleLookMove}
              onTouchEnd={handleLookEnd}
              onTouchCancel={handleLookEnd}
            >
              Drag Look
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onTouchStart={(e) => {
                  e.preventDefault();
                  onTouchAttack();
                }}
                className="h-12 w-12 rounded-full border border-[#ff7d8a]/80 text-xs font-bold text-[#ffdbe0]"
                style={{ backgroundColor: 'rgba(66, 22, 32, 0.85)' }}
              >
                Act
              </button>
              <button
                type="button"
                onTouchStart={(e) => {
                  e.preventDefault();
                  onTouchInteract();
                }}
                className="h-12 w-12 rounded-full border border-[#f2b749]/70 text-xs font-semibold text-[#fff8e8]"
                style={{ backgroundColor: 'rgba(22, 29, 48, 0.85)' }}
              >
                Use
              </button>
              <button
                type="button"
                onTouchStart={(e) => {
                  e.preventDefault();
                  onTouchJump(true);
                }}
                onTouchEnd={(e) => {
                  e.preventDefault();
                  onTouchJump(false);
                }}
                className="h-14 w-14 rounded-full border-2 border-[#f2b749] text-xs font-bold text-[#182032]"
                style={{ backgroundColor: '#f2b749' }}
              >
                Jump
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
