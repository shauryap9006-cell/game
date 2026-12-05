import { useMemo, useState } from 'react';
import { HudSnapshot } from '../core/types';
import {
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  WORLD_LANDMARKS,
  WORLD_UPDRAFTS,
  getStreamCenterX,
} from '../utils/noise';

interface ParchmentMapModalProps {
  hud: HudSnapshot;
  onClose: () => void;
}

const LANDMARK_LABEL_OFFSETS: Record<string, [number, number]> = {
  elder_tree: [0, -22],
  stone_arch: [-16, 26],
  waterfall_pond: [22, -16],
  mushroom_grove: [-14, -22],
  hollow_log: [18, 26],
  sunstone_temple: [12, -22],
  ironcrest_bastion: [-18, -22],
  mossgate_crypt: [10, 26],
};

/**
 * Toggleable hand-painted parchment cartography modal (Tab / G) displaying all 7 biomes,
 * river & Mirror Lake contours, thermal updraft spirals, landmarks, built houses, and hero position.
 */
export function ParchmentMapModal({ hud, onClose }: ParchmentMapModalProps) {
  const [zoomed, setZoomed] = useState(false);
  const discovered = useMemo(() => new Set(hud.discoveredLandmarks), [hud.discoveredLandmarks]);

  const riverPath = useMemo(() => {
    const pts: string[] = [];
    for (let z = -34; z <= 320; z += 14) {
      const x = getStreamCenterX(z);
      pts.push(`${pts.length === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${z.toFixed(1)}`);
    }
    return pts.join(' ');
  }, []);

  const viewBox = useMemo(() => {
    if (!zoomed) return '-520 -520 1040 1040';
    const half = 210;
    const cx = Math.max(-310, Math.min(310, hud.heroX));
    const cz = Math.max(-310, Math.min(310, hud.heroZ));
    return `${(cx - half).toFixed(0)} ${(cz - half).toFixed(0)} ${half * 2} ${half * 2}`;
  }, [zoomed, hud.heroX, hud.heroZ]);

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(14, 19, 34, 0.72)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="atlas-title"
      data-testid="world-map-modal"
    >
      <div
        className="w-full max-w-3xl rounded-xl border-2 border-[#c79848]/70 p-5 text-[#2d2219] shadow-2xl"
        style={{ backgroundColor: '#f4ebd4' }}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#5c442d]/20 pb-3">
          <div>
            <h2 id="atlas-title" className="font-display text-2xl font-bold text-[#2b1f15]">
              Atlas of Verdantia
            </h2>
            <p className="text-xs font-medium text-[#6b533b]">
              Current Region: <span className="font-semibold text-[#3b2919]">{hud.biomeLabel}</span> · Position{' '}
              <span className="tabular-nums">({Math.round(hud.heroX)}, {Math.round(hud.heroZ)})</span>
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-semibold text-[#543d27]">
            <span>
              Landmarks: <span className="tabular-nums text-[#8a4f12]">{hud.discoveredLandmarks.length} / {hud.totalLandmarks}</span>
            </span>
            <span>
              Orbs: <span className="tabular-nums text-[#8a4f12]">{hud.orbsCollected} / {hud.orbsTotal}</span>
            </span>
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="cursor-pointer rounded-md border border-[#5c442d]/30 bg-[#e2d1aa] px-3 py-1.5 text-xs font-bold text-[#2d2219] hover:bg-[#d7c08e]"
            >
              {zoomed ? 'Full Valley' : 'Local Zoom'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-md border border-[#5c442d]/30 bg-[#e8dab9] px-3 py-1.5 text-xs font-bold text-[#2d2219] hover:bg-[#decb9f]"
            >
              Close (Tab)
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-hidden rounded-lg border border-[#8a6a42]/45 bg-[#ebe0c3]">
          <svg viewBox={viewBox} className="h-[460px] w-full select-none">
            <defs>
              <radialGradient id="biomeMeadow" cx="50%" cy="54%" r="22%">
                <stop offset="0%" stopColor="#9ed156" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#9ed156" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="biomeEmerald" cx="50%" cy="44%" r="22%">
                <stop offset="0%" stopColor="#3c8a56" stopOpacity="0.38" />
                <stop offset="100%" stopColor="#3c8a56" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="biomeAutumn" cx="58%" cy="52%" r="18%">
                <stop offset="0%" stopColor="#d97d32" stopOpacity="0.42" />
                <stop offset="100%" stopColor="#d97d32" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="biomeLavender" cx="28%" cy="68%" r="24%">
                <stop offset="0%" stopColor="#8d6cd9" stopOpacity="0.42" />
                <stop offset="100%" stopColor="#8d6cd9" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="biomeSakura" cx="74%" cy="65%" r="24%">
                <stop offset="0%" stopColor="#e88ab8" stopOpacity="0.40" />
                <stop offset="100%" stopColor="#e88ab8" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="biomeHighland" cx="46%" cy="22%" r="28%">
                <stop offset="0%" stopColor="#6c8d9e" stopOpacity="0.36" />
                <stop offset="100%" stopColor="#6c8d9e" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Biome Watercolor Ink Washes */}
            <rect x="-520" y="-520" width="1040" height="1040" fill="#ece1c6" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeMeadow)" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeEmerald)" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeAutumn)" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeLavender)" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeSakura)" />
            <rect x="-520" y="-520" width="1040" height="1040" fill="url(#biomeHighland)" />

            <circle cx="0" cy="0" r="502" fill="none" stroke="#856542" strokeWidth="4" strokeDasharray="14 10" opacity="0.45" />

            {/* Whispering Creek & Mirror Lake */}
            <path d={riverPath} fill="none" stroke="#4893b5" strokeWidth="18" strokeLinecap="round" opacity="0.72" />
            <circle cx="40" cy="-18" r="22" fill="#4893b5" opacity="0.78" />
            <ellipse cx={LAKE_CENTER_X} cy={LAKE_CENTER_Z} rx="62" ry="50" fill="#4893b5" opacity="0.78" />
            <circle cx="256" cy="145" r="16" fill="#d9c6a3" stroke="#6c5234" strokeWidth="2" />

            {/* Major Explorer Roads */}
            <g stroke="#a88352" strokeWidth="4.5" strokeDasharray="8 6" fill="none" opacity="0.65">
              <path d="M 0 26 L 0 -26 L 20 -285" />
              <path d="M 0 26 L -210 175" />
              <path d="M 0 26 L 34 24 L 180 145 L 256 145" />
              <path d="M 0 0 L -42 -12 L -46 -64 L -245 -210" />
            </g>

            {/* Thermal Updraft Zones */}
            {WORLD_UPDRAFTS.map((u, idx) => (
              <g key={idx} transform={`translate(${u.x}, ${u.z})`}>
                <circle r={zoomed ? 7 : 10} fill="none" stroke="#2c998e" strokeWidth="2.2" strokeDasharray="4 3" />
                <circle r={zoomed ? 2.5 : 3.5} fill="#4ad9c8" />
              </g>
            ))}

            {/* Built Houses & Sanctuary Wards */}
            <g transform="translate(-16, 28)">
              <circle r="8.5" fill="#4ed47c" fillOpacity="0.18" stroke="#3aa862" strokeWidth="2" />
            </g>
            {hud.playerStructures.map((b) => (
              <g key={b.id} transform={`translate(${b.x}, ${b.z})`}>
                {b.sanctuaryRadius > 0 && (
                  <circle
                    r={b.sanctuaryRadius}
                    fill="#4ed47c"
                    fillOpacity="0.20"
                    stroke="#339957"
                    strokeWidth="2"
                  />
                )}
                <rect x="-4" y="-4" width="8" height="8" rx="1.5" fill="#d97736" stroke="#2d1f15" strokeWidth="1.5" />
              </g>
            ))}

            {/* Landmarks: discovered show clean sepia labels, undiscovered render crisp ? pins */}
            {WORLD_LANDMARKS.map((lm) => {
              const isFound = discovered.has(lm.id);
              const isOuter = Math.hypot(lm.x, lm.z) > 100;
              const [ox, oy] = LANDMARK_LABEL_OFFSETS[lm.id] ?? [0, 26];
              const pinRadius = zoomed ? (isFound ? 9 : 7) : isFound ? 14 : 10;
              const fontSize = zoomed ? 10 : 15;

              return (
                <g key={lm.id} transform={`translate(${lm.x}, ${lm.z})`}>
                  <title>{isFound ? lm.name : 'Unexplored Shrine'}</title>
                  <circle
                    r={pinRadius}
                    fill={isFound ? '#f2b749' : '#d6c6a5'}
                    stroke="#332316"
                    strokeWidth={zoomed ? 1.8 : 2.5}
                  />
                  <text
                    y={zoomed ? 3 : 4}
                    textAnchor="middle"
                    fontSize={zoomed ? 9 : 12}
                    fontWeight="700"
                    fill="#2b1c10"
                  >
                    {isFound ? '★' : '?'}
                  </text>
                  {(isFound || isOuter || zoomed) && (
                    <text
                      x={zoomed ? ox * 0.55 : ox}
                      y={zoomed ? oy * 0.6 : oy}
                      textAnchor="middle"
                      fontSize={fontSize}
                      fontWeight="700"
                      fill={isFound ? '#2b1c10' : '#7a634b'}
                      style={{ paintOrder: 'stroke', stroke: '#f4ebd4', strokeWidth: zoomed ? 3 : 4 }}
                    >
                      {isFound ? lm.name : '? Unexplored'}
                    </text>
                  )}
                </g>
              );
            })}

            <text x="-470" y="-465" fontSize="22" fontWeight="800" fill="#5e4429">
              N ↑
            </text>

            {/* Hero Live Marker */}
            <g transform={`translate(${hud.heroX}, ${hud.heroZ}) rotate(${hud.headingDeg})`}>
              <polygon
                points={zoomed ? '0,-13 8,9 0,4 -8,9' : '0,-20 13,13 0,6 -13,13'}
                fill="#c93640"
                stroke="#fff7e6"
                strokeWidth={zoomed ? 2.4 : 3.5}
              />
            </g>
          </svg>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5e4731]">
          <span>★ Discovered Landmark · ? Unexplored Region · ◌ Cyan Wind Thermal (hold Space to soar)</span>
          <span className="font-semibold text-[#8a2d36]">▲ You</span>
        </div>
      </div>
    </div>
  );
}
