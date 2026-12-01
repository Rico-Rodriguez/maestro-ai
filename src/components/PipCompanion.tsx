import { useEffect, useRef, useState } from 'react';
import type { CompanionState } from '../practice/groove';

export interface PipCompanionProps {
  variant: 'alcove' | 'compact';
  companion: CompanionState;
  streak: number;
  hitEvent: { color: string; token: number } | null;
  missToken: number;
  darkMode: boolean;
}

interface NotePuff {
  id: number;
  color: string;
  offsetX: number;
}

const PUFF_OFFSETS = [-18, 16, -8, 22] as const;

export function PipCompanion({
  variant,
  companion,
  streak,
  hitEvent,
  missToken,
  darkMode,
}: PipCompanionProps) {
  const [hopping, setHopping] = useState(false);
  const [tilting, setTilting] = useState(false);
  const [puffs, setPuffs] = useState<NotePuff[]>([]);

  const lastHitTokenRef = useRef(hitEvent?.token ?? 0);
  const lastMissTokenRef = useRef(missToken);
  const hopTimerRef = useRef<number | null>(null);
  const tiltTimerRef = useRef<number | null>(null);
  const puffTimersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    return () => {
      if (hopTimerRef.current !== null) window.clearTimeout(hopTimerRef.current);
      if (tiltTimerRef.current !== null) window.clearTimeout(tiltTimerRef.current);
      for (const id of puffTimersRef.current) {
        window.clearTimeout(id);
      }
      puffTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const token = hitEvent?.token ?? 0;
    if (token === 0) {
      lastHitTokenRef.current = 0;
      return;
    }
    if (token === lastHitTokenRef.current) return;
    lastHitTokenRef.current = token;

    setHopping(true);
    if (hopTimerRef.current !== null) window.clearTimeout(hopTimerRef.current);
    hopTimerRef.current = window.setTimeout(() => {
      hopTimerRef.current = null;
      setHopping(false);
    }, 180);

    if (variant === 'alcove' && hitEvent) {
      const nextPuff: NotePuff = {
        id: token,
        color: hitEvent.color,
        offsetX: PUFF_OFFSETS[token % PUFF_OFFSETS.length],
      };
      setPuffs((prev) => [...prev.slice(-3), nextPuff]);
      const timerId = window.setTimeout(() => {
        puffTimersRef.current.delete(timerId);
        setPuffs((prev) => prev.filter((p) => p.id !== token));
      }, 580);
      puffTimersRef.current.add(timerId);
    }
  }, [hitEvent, variant]);

  useEffect(() => {
    if (missToken === 0) {
      lastMissTokenRef.current = 0;
      return;
    }
    if (missToken === lastMissTokenRef.current) return;
    lastMissTokenRef.current = missToken;

    setTilting(true);
    if (tiltTimerRef.current !== null) window.clearTimeout(tiltTimerRef.current);
    tiltTimerRef.current = window.setTimeout(() => {
      tiltTimerRef.current = null;
      setTilting(false);
    }, 160);
  }, [missToken]);

  const celebrating = companion.mood === 'celebrating';
  const wingLifted = hopping || celebrating;
  const hopPx = variant === 'alcove' ? -7 : -3;

  const birdTransform = hopping
    ? `translateY(${hopPx}px)${celebrating ? ' rotate(-6deg)' : ''}`
    : tilting
      ? 'translateY(2px)'
      : celebrating
        ? 'rotate(-6deg)'
        : 'translateY(0)';

  const wingTransform = wingLifted ? 'rotate(-14 54 62)' : undefined;
  const crestTransform = celebrating ? 'translateY(-3px) scale(1.08)' : undefined;

  const birdSvg = (
    <svg
      viewBox="0 0 120 120"
      className={variant === 'alcove' ? 'h-24 w-24 overflow-visible' : 'h-7 w-7 overflow-visible'}
      aria-hidden="true"
    >
      <path
        d="M16 93 Q58 87 104 94"
        fill="none"
        stroke={darkMode ? '#7c655c' : '#8d6e63'}
        strokeWidth="5"
        strokeLinecap="round"
      />
      <path
        d="M89 91 Q98 83 103 87 Q97 94 89 91 Z"
        fill={darkMode ? '#4cc38a' : '#16a34a'}
        opacity="0.85"
      />

      <g
        style={{
          transform: birdTransform,
          transformOrigin: '60px 68px',
          transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <path
          d="M52 84 L48 91 M52 84 L54 91 M68 84 L65 91 M68 84 L71 91"
          stroke="#f59e0b"
          strokeWidth="2.6"
          strokeLinecap="round"
        />

        <path
          d="M34 68 L17 57 L22 72 L36 74 Z"
          fill="#d6336c"
        />

        <ellipse cx="60" cy="64" rx="25" ry="22" fill="#f472b6" />
        <ellipse cx="64" cy="69" rx="17" ry="15" fill="#fdf2f8" />
        <circle cx="71" cy="44" r="16" fill="#f472b6" />

        <path
          d="M42 57 Q56 49 67 61 Q59 75 41 69 Z"
          fill="#d6336c"
          transform={wingTransform}
        />

        <path d="M85 43 L98 47 L85 52 Z" fill="#f59e0b" />

        <circle cx="76" cy="41" r="3.4" fill="#2a1d22" />
        <circle cx="77.2" cy="39.8" r="1.2" fill="#fffdfb" />

        {companion.hasCrest ? (
          <g
            style={{
              transform: crestTransform,
              transformOrigin: '70px 23px',
              transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <polygon
              points="70,15 72.4,20.2 78,20.8 73.8,24.6 75,30 70,27 65,30 66.2,24.6 62,20.8 67.6,20.2"
              fill="#f59e0b"
            />
          </g>
        ) : null}
      </g>
    </svg>
  );

  if (variant === 'compact') {
    return (
      <div
        className={`h-8 w-8 shrink-0 flex items-center justify-center rounded-full border ${
          darkMode
            ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430]'
            : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6]'
        }`}
        aria-label={`Pip companion: ${companion.stageLabel}, ${companion.whisper}`}
        title={`${companion.stageLabel} - ${companion.whisper}`}
      >
        {birdSvg}
      </div>
    );
  }

  return (
    <aside
      aria-label="Pip companion"
      className={`rounded-[20px] border p-3 flex flex-col items-center justify-between w-full h-full select-none overflow-hidden ${
        darkMode
          ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0]'
          : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22]'
      }`}
    >
      <div
        className={`min-h-[44px] w-full rounded-[12px] px-2.5 py-1.5 flex items-center justify-center text-center text-xs font-medium leading-tight ${
          darkMode ? 'bg-[#2a2430] text-[#f3eaf0]' : 'bg-[#f6ebe6] text-[#2a1d22]'
        }`}
      >
        {companion.whisper}
      </div>

      <div className="relative flex flex-1 w-full items-center justify-center">
        {puffs.map((puff) => (
          <span
            key={puff.id}
            style={{
              color: puff.color,
              marginLeft: `${puff.offsetX}px`,
            }}
            className="pip-note-puff pointer-events-none absolute top-4 text-base font-semibold"
            aria-hidden="true"
          >
            ♪
          </span>
        ))}
        {birdSvg}
      </div>

      <div className="w-full text-center space-y-0.5">
        <div
          className={`text-xs font-semibold truncate ${
            darkMode ? 'text-[#f3eaf0]' : 'text-[#2a1d22]'
          }`}
        >
          {companion.stageLabel}
        </div>
        <div
          className={`font-mono text-[11px] font-medium tabular-nums ${
            darkMode ? 'text-[#b9a9b4]' : 'text-[#6b5560]'
          }`}
        >
          Streak: {streak}
        </div>
      </div>
    </aside>
  );
}

export default PipCompanion;
