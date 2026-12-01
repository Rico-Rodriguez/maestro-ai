import type { HandFilter, PracticeMode } from './engine';

export const PASSPORT_STORAGE_KEY = 'maestro:passport:v1';

export type PassportCharmId =
  | 'debut'
  | 'legato'
  | 'hands'
  | 'tempo'
  | 'encore'
  | 'reader'
  | 'fullkb'
  | 'week';

export type PassportCharm = {
  id: PassportCharmId;
  name: string;
  description: string;
  color: string;
};

export const PASSPORT_CHARMS: readonly PassportCharm[] = [
  {
    id: 'debut',
    name: 'Starlight Debut',
    description: 'Finished a song',
    color: '#d6336c',
  },
  {
    id: 'legato',
    name: 'Smooth Legato',
    description: 'Held sustained notes cleanly',
    color: '#06b6d4',
  },
  {
    id: 'hands',
    name: 'Both Hands',
    description: 'Played left and right together',
    color: '#8b5cf6',
  },
  {
    id: 'tempo',
    name: 'Steady Pulse',
    description: 'Completed Keep time mode',
    color: '#16a34a',
  },
  {
    id: 'encore',
    name: 'Concert Encore',
    description: 'Reached 20 streak in a song',
    color: '#f59e0b',
  },
  {
    id: 'reader',
    name: 'Sheet Reader',
    description: 'Finished a song in Sheet view',
    color: '#ec4899',
  },
  {
    id: 'fullkb',
    name: 'Grand Explorer',
    description: 'Played across two or more octaves',
    color: '#3b82f6',
  },
  {
    id: 'week',
    name: 'Evening Recital',
    description: 'Practiced three days in one week',
    color: '#6366f1',
  },
] as const;

const VALID_CHARM_IDS = new Set<PassportCharmId>(PASSPORT_CHARMS.map((c) => c.id));

export type SongMastery = {
  bestAccuracy: number;
  bestStars: 1 | 2 | 3;
  bestStreak: number;
  plays: number;
  lastPlayedAt: number;
};

export type PassportState = {
  charms: Partial<Record<PassportCharmId, number>>;
  songMastery: Record<string, SongMastery>;
  weekKey: string;
  litDays: number[];
};

export interface SongCompletionInput {
  songId: string;
  accuracyPct: number;
  bestStreak: number;
  mode: PracticeMode;
  viewLayout: string;
  handFilter: HandFilter;
  pitchSpanSemitones: number;
  hadLongHold: boolean;
}

export interface RecitalSummary {
  starsEarned: 1 | 2 | 3;
  headline: string;
  subline: string;
  stampedCharmId: PassportCharmId;
  isNewCharm: boolean;
  isNewBestAccuracy: boolean;
  previousBestAccuracy: number | null;
  litDaysCount: number;
  earnedCharmsCount: number;
}

export function starsForAccuracy(accuracyPct: number): 1 | 2 | 3 {
  if (accuracyPct >= 95) return 3;
  if (accuracyPct >= 82) return 2;
  return 1;
}

export function isoWeekdayIndex(date: Date = new Date()): number {
  return (date.getDay() + 6) % 7;
}

export function currentIsoWeekKey(date: Date = new Date()): string {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNum = isoWeekdayIndex(d);
  d.setDate(d.getDate() + 3 - dayNum);
  const isoYear = d.getFullYear();
  const firstThursday = new Date(isoYear, 0, 4);
  firstThursday.setDate(firstThursday.getDate() + 3 - isoWeekdayIndex(firstThursday));
  const weekNo = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

export function createDefaultPassportState(date: Date = new Date()): PassportState {
  return {
    charms: {},
    songMastery: {},
    weekKey: currentIsoWeekKey(date),
    litDays: [],
  };
}

function sanitizeSongMastery(raw: unknown): SongMastery | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const bestAccuracy =
    typeof obj.bestAccuracy === 'number' && Number.isFinite(obj.bestAccuracy)
      ? Math.max(0, Math.min(100, Math.round(obj.bestAccuracy)))
      : 0;
  const bestStars: 1 | 2 | 3 =
    obj.bestStars === 3 ? 3 : obj.bestStars === 2 ? 2 : 1;
  const bestStreak =
    typeof obj.bestStreak === 'number' && Number.isFinite(obj.bestStreak)
      ? Math.max(0, Math.round(obj.bestStreak))
      : 0;
  const plays =
    typeof obj.plays === 'number' && Number.isFinite(obj.plays)
      ? Math.max(1, Math.round(obj.plays))
      : 1;
  const lastPlayedAt =
    typeof obj.lastPlayedAt === 'number' && Number.isFinite(obj.lastPlayedAt)
      ? obj.lastPlayedAt
      : 0;
  return { bestAccuracy, bestStars, bestStreak, plays, lastPlayedAt };
}

function sanitizePassportState(raw: unknown, date: Date): PassportState {
  const defaults = createDefaultPassportState(date);
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;

  const charms: Partial<Record<PassportCharmId, number>> = {};
  if (obj.charms && typeof obj.charms === 'object') {
    for (const [id, ts] of Object.entries(obj.charms as Record<string, unknown>)) {
      if (VALID_CHARM_IDS.has(id as PassportCharmId) && typeof ts === 'number' && Number.isFinite(ts)) {
        charms[id as PassportCharmId] = ts;
      }
    }
  }

  const songMastery: Record<string, SongMastery> = {};
  if (obj.songMastery && typeof obj.songMastery === 'object') {
    for (const [songId, entry] of Object.entries(obj.songMastery as Record<string, unknown>)) {
      if (!songId) continue;
      const clean = sanitizeSongMastery(entry);
      if (clean) songMastery[songId] = clean;
    }
  }

  const weekKey = defaults.weekKey;
  let litDays: number[] = [];
  if (obj.weekKey === weekKey && Array.isArray(obj.litDays)) {
    const seen = new Set<number>();
    for (const day of obj.litDays) {
      if (typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6) {
        seen.add(day);
      }
    }
    litDays = [...seen].sort((a, b) => a - b);
  }

  return { charms, songMastery, weekKey, litDays };
}

export function loadPassportState(date: Date = new Date()): PassportState {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return createDefaultPassportState(date);
    }
    const raw = globalThis.localStorage.getItem(PASSPORT_STORAGE_KEY);
    if (!raw) return createDefaultPassportState(date);
    return sanitizePassportState(JSON.parse(raw), date);
  } catch {
    return createDefaultPassportState(date);
  }
}

export function savePassportState(state: PassportState): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    globalThis.localStorage.setItem(PASSPORT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function pickRecommendedCharm(
  charms: Partial<Record<PassportCharmId, number>>,
  input: SongCompletionInput,
  litDaysCount: number,
): PassportCharmId {
  const candidates: Array<[PassportCharmId, boolean]> = [
    ['encore', input.bestStreak >= 20],
    ['reader', input.viewLayout === 'notation'],
    ['tempo', input.mode === 'tempo'],
    ['hands', input.handFilter === 'BOTH'],
    ['fullkb', input.pitchSpanSemitones >= 24],
    ['legato', input.hadLongHold],
    ['week', litDaysCount >= 3],
  ];

  for (const [id, matches] of candidates) {
    if (matches && charms[id] === undefined) {
      return id;
    }
  }

  for (const charm of PASSPORT_CHARMS) {
    if (charms[charm.id] === undefined) {
      return charm.id;
    }
  }

  return 'encore';
}

export function recordSongCompletion(
  state: PassportState,
  input: SongCompletionInput,
  now: Date = new Date(),
): {
  state: PassportState;
  starsEarned: 1 | 2 | 3;
  recommendedCharmId: PassportCharmId;
} {
  const accuracyPct = Number.isFinite(input.accuracyPct)
    ? Math.max(0, Math.min(100, Math.round(input.accuracyPct)))
    : 0;
  const starsEarned = starsForAccuracy(accuracyPct);
  const bestStreak = Number.isFinite(input.bestStreak) ? Math.max(0, Math.round(input.bestStreak)) : 0;

  const prev = state.songMastery[input.songId];
  const nextMastery: SongMastery = {
    bestAccuracy: Math.max(prev?.bestAccuracy ?? 0, accuracyPct),
    bestStars: Math.max(prev?.bestStars ?? 1, starsEarned) as 1 | 2 | 3,
    bestStreak: Math.max(prev?.bestStreak ?? 0, bestStreak),
    plays: (prev?.plays ?? 0) + 1,
    lastPlayedAt: now.getTime(),
  };

  const weekKey = currentIsoWeekKey(now);
  const today = isoWeekdayIndex(now);
  const baseDays = state.weekKey === weekKey ? state.litDays : [];
  const litDays = baseDays.includes(today)
    ? [...baseDays]
    : [...baseDays, today].sort((a, b) => a - b);

  const recommendedCharmId = pickRecommendedCharm(state.charms, input, litDays.length);

  return {
    state: {
      charms: { ...state.charms },
      songMastery: {
        ...state.songMastery,
        [input.songId]: nextMastery,
      },
      weekKey,
      litDays,
    },
    starsEarned,
    recommendedCharmId,
  };
}

export function stampPassportCharm(
  state: PassportState,
  charmId: PassportCharmId,
  now: Date = new Date(),
): PassportState {
  return {
    ...state,
    charms: {
      ...state.charms,
      [charmId]: state.charms[charmId] ?? now.getTime(),
    },
  };
}

function buildRecitalCopy(
  starsEarned: 1 | 2 | 3,
  input: SongCompletionInput,
  roundedAccuracy: number,
  previousBestAccuracy: number | null,
  isNewBestAccuracy: boolean,
): { headline: string; subline: string } {
  if (isNewBestAccuracy && previousBestAccuracy !== null) {
    return {
      headline: 'New personal best',
      subline: `Up from ${previousBestAccuracy}% to ${roundedAccuracy}%`,
    };
  }
  if (starsEarned === 3 && input.bestStreak >= 20) {
    return {
      headline: 'Concert ready',
      subline: `Clean phrasing with ${input.bestStreak} notes in a row`,
    };
  }
  if (starsEarned === 3 && input.viewLayout === 'notation') {
    return {
      headline: 'Sheet music star',
      subline: 'Read cleanly straight from the staff',
    };
  }
  if (starsEarned === 3 && input.mode === 'tempo') {
    return {
      headline: 'Right on the beat',
      subline: 'Steady rhythm from start to finish',
    };
  }
  if (starsEarned === 3) {
    return {
      headline: 'Clean phrasing from start to finish',
      subline: 'Three Melody Stars earned',
    };
  }
  if (starsEarned === 2 && input.handFilter === 'BOTH') {
    return {
      headline: 'Smooth control across both hands',
      subline: 'Getting closer to three stars',
    };
  }
  if (starsEarned === 2) {
    return {
      headline: 'Smooth playing',
      subline: 'Steady hands and clear notes',
    };
  }
  return {
    headline: 'Good run through the song',
    subline: 'Every bar gets clearer with practice',
  };
}

export function buildRecitalSummary(
  prevState: PassportState,
  input: SongCompletionInput,
  now: Date = new Date(),
): { state: PassportState; summary: RecitalSummary } {
  const completion = recordSongCompletion(prevState, input, now);
  const stampedState = stampPassportCharm(completion.state, completion.recommendedCharmId, now);
  const isNewCharm = prevState.charms[completion.recommendedCharmId] === undefined;
  const previousBestAccuracy = prevState.songMastery[input.songId]?.bestAccuracy ?? null;
  const roundedAccuracy = Number.isFinite(input.accuracyPct)
    ? Math.max(0, Math.min(100, Math.round(input.accuracyPct)))
    : 0;
  const isNewBestAccuracy =
    previousBestAccuracy !== null && roundedAccuracy > previousBestAccuracy;
  const litDaysCount = stampedState.litDays.length;
  const earnedCharmsCount = Object.keys(stampedState.charms).length;
  const { headline, subline } = buildRecitalCopy(
    completion.starsEarned,
    input,
    roundedAccuracy,
    previousBestAccuracy,
    isNewBestAccuracy,
  );

  return {
    state: stampedState,
    summary: {
      starsEarned: completion.starsEarned,
      headline,
      subline,
      stampedCharmId: completion.recommendedCharmId,
      isNewCharm,
      isNewBestAccuracy,
      previousBestAccuracy,
      litDaysCount,
      earnedCharmsCount,
    },
  };
}
