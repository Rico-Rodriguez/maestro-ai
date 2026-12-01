import type { PassportCharmId } from '../practice/passport';

export function MelodyStars({
  stars,
  size = 14,
  darkMode,
  animated = false,
}: {
  stars: 1 | 2 | 3;
  size?: number;
  darkMode: boolean;
  animated?: boolean;
}) {
  const emptyStroke = darkMode ? '#52475a' : '#d6c8c1';
  const emptyFill = darkMode ? '#2a2430' : '#f6ebe6';

  return (
    <span
      className="inline-flex items-center gap-0.5"
      aria-label={`${stars} of 3 Melody Stars`}
    >
      {[1, 2, 3].map((slot) => {
        const lit = slot <= stars;
        const pop = animated && lit;
        return (
          <svg
            key={slot}
            viewBox="0 0 24 24"
            width={size}
            height={size}
            aria-hidden="true"
            className={pop ? 'shrink-0 animate-star-pop' : 'shrink-0'}
            style={pop ? { animationDelay: `${(slot - 1) * 120}ms` } : undefined}
          >
            <polygon
              points="12 2.4 14.95 8.38 21.55 9.34 16.77 14 17.9 20.57 12 17.46 6.1 20.57 7.23 14 2.45 9.34 9.05 8.38 12 2.4"
              fill={lit ? '#f59e0b' : emptyFill}
              stroke={lit ? '#d97706' : emptyStroke}
              strokeWidth={1.6}
              strokeLinejoin="round"
            />
          </svg>
        );
      })}
    </span>
  );
}

export function MasteryRing({
  accuracyPct,
  darkMode,
  size = 28,
}: {
  accuracyPct: number;
  darkMode: boolean;
  size?: number;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(accuracyPct)));
  const r = 10;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - clamped / 100);
  const trackStroke = darkMode ? '#352d3c' : '#eadfd9';
  const arcStroke = clamped >= 95 ? '#16a34a' : clamped >= 82 ? '#f59e0b' : '#d6336c';

  return (
    <span
      className="inline-flex items-center gap-1"
      title={`Best accuracy ${clamped}%`}
    >
      <svg
        viewBox="0 0 26 26"
        width={size}
        height={size}
        aria-hidden="true"
        className="shrink-0 -rotate-90"
      >
        <circle
          cx="13"
          cy="13"
          r={r}
          fill="none"
          stroke={trackStroke}
          strokeWidth="3"
        />
        <circle
          cx="13"
          cy="13"
          r={r}
          fill="none"
          stroke={arcStroke}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="font-mono text-[11px] font-medium tabular-nums">
        {clamped}%
      </span>
    </span>
  );
}

export function PassportCharmIcon({
  charmId,
  color,
  earned = true,
  size = 22,
}: {
  charmId: PassportCharmId;
  color: string;
  earned?: boolean;
  size?: number;
}) {
  const stroke = earned ? color : 'currentColor';
  const fillSoft = earned ? color : 'none';
  const opacity = earned ? 1 : 0.45;

  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      className="shrink-0"
      style={{ opacity }}
    >
      {charmId === 'debut' && (
        <polygon
          points="12 2.6 14.8 8.3 21.1 9.2 16.5 13.7 17.6 20 12 17 6.4 20 7.5 13.7 2.9 9.2 9.2 8.3 12 2.6"
          fill={fillSoft}
          fillOpacity={earned ? 0.22 : 0}
          stroke={stroke}
          strokeWidth={1.7}
          strokeLinejoin="round"
        />
      )}
      {charmId === 'legato' && (
        <>
          <path
            d="M3.5 14.5 C7.5 6.5, 16.5 6.5, 20.5 14.5"
            fill="none"
            stroke={stroke}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <circle cx="6.5" cy="17" r="2.2" fill={fillSoft} stroke={stroke} strokeWidth={1.4} />
          <circle cx="17.5" cy="17" r="2.2" fill={fillSoft} stroke={stroke} strokeWidth={1.4} />
        </>
      )}
      {charmId === 'hands' && (
        <>
          <circle cx="7.2" cy="17.2" r="2.5" fill={fillSoft} fillOpacity={earned ? 0.25 : 0} stroke={stroke} strokeWidth={1.7} />
          <circle cx="16.8" cy="15.2" r="2.5" fill={fillSoft} fillOpacity={earned ? 0.25 : 0} stroke={stroke} strokeWidth={1.7} />
          <path d="M9.7 17.2 V6.2 L19.3 4.4 V15.2" fill="none" stroke={stroke} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {charmId === 'tempo' && (
        <>
          <path
            d="M6.5 20 L10.2 4.5 H13.8 L17.5 20 Z"
            fill={fillSoft}
            fillOpacity={earned ? 0.16 : 0}
            stroke={stroke}
            strokeWidth={1.7}
            strokeLinejoin="round"
          />
          <line x1="12" y1="17" x2="17" y2="7.5" stroke={stroke} strokeWidth={1.8} strokeLinecap="round" />
          <circle cx="15.5" cy="10.4" r="1.4" fill={stroke} />
        </>
      )}
      {charmId === 'encore' && (
        <path
          d="M3.5 17.5 L5 7.5 L9.5 12 L12 5.5 L14.5 12 L19 7.5 L20.5 17.5 Z"
          fill={fillSoft}
          fillOpacity={earned ? 0.24 : 0}
          stroke={stroke}
          strokeWidth={1.7}
          strokeLinejoin="round"
        />
      )}
      {charmId === 'reader' && (
        <>
          <line x1="4" y1="7" x2="20" y2="7" stroke={stroke} strokeWidth={1.4} strokeLinecap="round" />
          <line x1="4" y1="11.5" x2="20" y2="11.5" stroke={stroke} strokeWidth={1.4} strokeLinecap="round" />
          <line x1="4" y1="16" x2="20" y2="16" stroke={stroke} strokeWidth={1.4} strokeLinecap="round" />
          <circle cx="10.5" cy="13.8" r="2.4" fill={fillSoft} stroke={stroke} strokeWidth={1.4} />
          <line x1="12.8" y1="13.8" x2="12.8" y2="5.5" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" />
        </>
      )}
      {charmId === 'fullkb' && (
        <>
          <rect
            x="3.5"
            y="6"
            width="17"
            height="12"
            rx="2"
            fill={fillSoft}
            fillOpacity={earned ? 0.14 : 0}
            stroke={stroke}
            strokeWidth={1.7}
          />
          <line x1="9" y1="6" x2="9" y2="18" stroke={stroke} strokeWidth={1.3} />
          <line x1="15" y1="6" x2="15" y2="18" stroke={stroke} strokeWidth={1.3} />
          <rect x="7.5" y="6" width="3" height="6.5" rx="0.6" fill={stroke} />
          <rect x="13.5" y="6" width="3" height="6.5" rx="0.6" fill={stroke} />
        </>
      )}
      {charmId === 'week' && (
        <>
          <path
            d="M14.8 4.6 A7.2 7.2 0 1 0 19.6 15.8 A5.8 5.8 0 1 1 14.8 4.6 Z"
            fill={fillSoft}
            fillOpacity={earned ? 0.24 : 0}
            stroke={stroke}
            strokeWidth={1.7}
            strokeLinejoin="round"
          />
          <circle cx="17.8" cy="7.2" r="1.4" fill={stroke} />
        </>
      )}
    </svg>
  );
}
