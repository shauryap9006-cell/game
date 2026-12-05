import { useState } from 'react';
import { SkyAndLighting } from '../world/sky';

interface PhotoModeOverlayProps {
  timeOfDay: number;
  painterlyIntensity: number;
  onChangeTime: (hour: number) => void;
  onChangeFov: (fov: number) => void;
  onChangePainterly: (val: number) => void;
  onCapture: () => void;
  onExit: () => void;
}

export function PhotoModeOverlay({
  timeOfDay,
  painterlyIntensity,
  onChangeTime,
  onChangeFov,
  onChangePainterly,
  onCapture,
  onExit,
}: PhotoModeOverlayProps) {
  const [fov, setFov] = useState(52);

  return (
    <div className="pointer-events-none fixed inset-0 z-30 flex flex-col justify-between p-5">
      {/* Subtle framing header */}
      <div className="flex items-center justify-between">
        <div className="painted-text-shadow">
          <div className="font-display text-lg font-bold text-[#fff8e8]">Photo Mode</div>
          <div className="text-xs text-[#e6edf7]">
            Time Frozen · WASD Fly · Q/E Altitude · Drag Mouse to Frame
          </div>
        </div>

        <button
          type="button"
          onClick={onExit}
          className="pointer-events-auto cursor-pointer rounded-md border border-[#f2b749]/60 px-4 py-2 text-xs font-semibold text-[#fff8e8] transition-colors hover:bg-[#2a3654]"
          style={{ backgroundColor: 'rgba(22, 29, 48, 0.84)' }}
        >
          Exit Photo Mode (P)
        </button>
      </div>

      {/* Bottom compact framing dock */}
      <div className="pointer-events-auto mx-auto w-full max-w-2xl rounded-lg border border-[#f2b749]/45 px-5 py-3.5 text-[#f8f3e6] shadow-xl" style={{ backgroundColor: 'rgba(22, 29, 48, 0.88)' }}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="block">
            <div className="flex justify-between text-xs text-[#d6dfee]">
              <span>Lens FOV</span>
              <span className="tabular-nums text-[#f2b749]">{Math.round(fov)}°</span>
            </div>
            <input
              type="range"
              min={26}
              max={82}
              step={1}
              value={fov}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setFov(v);
                onChangeFov(v);
              }}
              className="atelier-slider mt-1.5 w-full"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs text-[#d6dfee]">
              <span>Sun Hour</span>
              <span className="tabular-nums text-[#f2b749]">{SkyAndLighting.formatTimeLabel(timeOfDay).split(' · ')[0]}</span>
            </div>
            <input
              type="range"
              min={0}
              max={24}
              step={0.1}
              value={timeOfDay}
              onChange={(e) => onChangeTime(parseFloat(e.target.value))}
              className="atelier-slider mt-1.5 w-full"
            />
          </label>

          <label className="block">
            <div className="flex justify-between text-xs text-[#d6dfee]">
              <span>Brush Filter</span>
              <span className="tabular-nums text-[#f2b749]">{Math.round(painterlyIntensity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={painterlyIntensity}
              onChange={(e) => onChangePainterly(parseFloat(e.target.value))}
              className="atelier-slider mt-1.5 w-full"
            />
          </label>
        </div>

        <div className="mt-3.5 flex justify-end">
          <button
            type="button"
            onClick={onCapture}
            className="cursor-pointer rounded-md bg-[#f2b749] px-5 py-2 text-xs font-bold text-[#182032] transition-transform hover:scale-[1.02] active:scale-[0.98]"
          >
            Save PNG Screenshot
          </button>
        </div>
      </div>
    </div>
  );
}
