import { LoadingProgress } from '../core/types';

interface LoadingScreenProps {
  progress: LoadingProgress;
}

export function LoadingScreen({ progress }: LoadingScreenProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#182032] px-6 text-[#f8f3e6]"
      role="status"
      aria-live="polite"
    >
      {/* Subtle hand-painted botanical crest SVG */}
      <svg
        width="76"
        height="76"
        viewBox="0 0 80 80"
        fill="none"
        aria-hidden="true"
        className="mb-6"
      >
        <circle cx="40" cy="40" r="34" stroke="#f2b749" strokeWidth="1.5" strokeDasharray="4 4" opacity="0.65" />
        <path
          d="M40 16C28 24 23 36 26 52C34 50 40 44 40 44C40 44 46 50 54 52C57 36 52 24 40 16Z"
          fill="#4a9159"
          stroke="#f8f3e6"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path d="M40 24V62" stroke="#f2b749" strokeWidth="2" strokeLinecap="round" />
        <circle cx="40" cy="20" r="3.5" fill="#f2b749" />
      </svg>

      <h1 className="font-display text-4xl font-bold tracking-wide text-[#f8f3e6]">
        Verdantia
      </h1>
      <p className="mt-2 text-sm text-[#c9d2e3]">
        Preparing your living gouache forest
      </p>

      {/* Painted brushstroke progress bar */}
      <div className="mt-8 w-full max-w-sm">
        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#2a344c] p-0.5">
          <div
            className="h-full rounded-full bg-[#f2b749] transition-all duration-200 ease-out"
            style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
          />
        </div>
        <div className="mt-3 flex items-center justify-between text-xs text-[#b8c4db]">
          <span className="truncate pr-3">{progress.stage}</span>
          <span className="tabular-nums font-semibold text-[#f2b749]">{Math.round(progress.percent)}%</span>
        </div>
      </div>
    </div>
  );
}
