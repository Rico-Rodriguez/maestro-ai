export type NoteRushClef = 'treble' | 'bass' | 'grand';

export type NoteRushCard = {
  midi: number;
  clef: 'treble' | 'bass';
  preferFlats: boolean;
};

export type NoteRushLandmark = {
  midi: number;
  clef: 'treble' | 'bass';
  label: string;
};

export type NoteRushLevel = {
  id: string;
  title: string;
  subtitle: string;
  clef: NoteRushClef;
  notes: readonly NoteRushCard[];
  cardCount: number;
  landmarks: readonly NoteRushLandmark[];
  starTargetsSec: readonly [number, number];
};

export type NoteRushCustomConfig = {
  clef: NoteRushClef;
  minMidi: number;
  maxMidi: number;
  includeAccidentals: boolean;
  cardCount: number;
};

export type NoteRushRecord = {
  bestMs: number;
  bestStars: 1 | 2 | 3;
  plays: number;
};

export type NoteRushState = {
  phase: 'playing' | 'finished';
  levelId: string;
  deck: NoteRushCard[];
  index: number;
  startedAtMs: number;
  finishedAtMs: number | null;
  wrongAttempts: number;
  streak: number;
  bestStreak: number;
  missedCounts: Record<number, number>;
  lastFeedback: {
    status: 'idle' | 'hit' | 'wrong';
    playedPitch: number | null;
    token: number;
  };
};

export type NoteRushSummary = {
  elapsedMs: number;
  avgMsPerNote: number;
  accuracyPct: number;
  stars: 1 | 2 | 3;
  trickyMidis: number[];
};

export const NOTE_RUSH_STORAGE_KEY = 'maestro:note-rush:v1';

const WHITE_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11]);
const FLAT_PREF_ACCIDENTAL_PCS = new Set([3, 8, 10]);

function card(
  midi: number,
  clef: 'treble' | 'bass',
  preferFlats = false,
): NoteRushCard {
  return { midi, clef, preferFlats };
}

function whiteRangeCards(
  minMidi: number,
  maxMidi: number,
  clef: 'treble' | 'bass',
): NoteRushCard[] {
  const out: NoteRushCard[] = [];
  for (let m = minMidi; m <= maxMidi; m += 1) {
    if (WHITE_PITCH_CLASSES.has(((m % 12) + 12) % 12)) {
      out.push(card(m, clef, false));
    }
  }
  return out;
}

export function landmarksForClef(clef: NoteRushClef): NoteRushLandmark[] {
  if (clef === 'treble') {
    return [
      { midi: 60, clef: 'treble', label: 'C4' },
      { midi: 67, clef: 'treble', label: 'G4' },
      { midi: 72, clef: 'treble', label: 'C5' },
    ];
  }
  if (clef === 'bass') {
    return [
      { midi: 48, clef: 'bass', label: 'C3' },
      { midi: 53, clef: 'bass', label: 'F3' },
      { midi: 60, clef: 'bass', label: 'C4' },
    ];
  }
  return [
    { midi: 48, clef: 'bass', label: 'C3' },
    { midi: 53, clef: 'bass', label: 'F3' },
    { midi: 60, clef: 'treble', label: 'C4' },
    { midi: 67, clef: 'treble', label: 'G4' },
    { midi: 72, clef: 'treble', label: 'C5' },
  ];
}

export const NOTE_RUSH_LEVELS: readonly NoteRushLevel[] = [
  {
    id: 'treble-landmarks',
    title: 'Treble Landmarks',
    subtitle: 'C4, G4, C5 anchor notes',
    clef: 'treble',
    notes: [card(60, 'treble'), card(67, 'treble'), card(72, 'treble')],
    cardCount: 12,
    landmarks: landmarksForClef('treble'),
    starTargetsSec: [18, 30],
  },
  {
    id: 'treble-c-position',
    title: 'Treble C Position',
    subtitle: 'C4 through G4 five-finger span',
    clef: 'treble',
    notes: whiteRangeCards(60, 67, 'treble'),
    cardCount: 15,
    landmarks: landmarksForClef('treble'),
    starTargetsSec: [22, 36],
  },
  {
    id: 'treble-octave',
    title: 'Treble Middle Octave',
    subtitle: 'C4 to C5 white keys',
    clef: 'treble',
    notes: whiteRangeCards(60, 72, 'treble'),
    cardCount: 16,
    landmarks: landmarksForClef('treble'),
    starTargetsSec: [26, 42],
  },
  {
    id: 'treble-staff',
    title: 'Full Treble Staff',
    subtitle: 'C4 to A5 white keys',
    clef: 'treble',
    notes: whiteRangeCards(60, 81, 'treble'),
    cardCount: 20,
    landmarks: landmarksForClef('treble'),
    starTargetsSec: [36, 56],
  },
  {
    id: 'bass-landmarks',
    title: 'Bass Landmarks',
    subtitle: 'C3, F3, C4 anchor notes',
    clef: 'bass',
    notes: [card(48, 'bass'), card(53, 'bass'), card(60, 'bass')],
    cardCount: 12,
    landmarks: landmarksForClef('bass'),
    starTargetsSec: [18, 30],
  },
  {
    id: 'bass-c-position',
    title: 'Bass C Position',
    subtitle: 'C3 through G3 five-finger span',
    clef: 'bass',
    notes: whiteRangeCards(48, 55, 'bass'),
    cardCount: 15,
    landmarks: landmarksForClef('bass'),
    starTargetsSec: [22, 36],
  },
  {
    id: 'bass-staff',
    title: 'Full Bass Staff',
    subtitle: 'E2 to C4 white keys',
    clef: 'bass',
    notes: whiteRangeCards(40, 60, 'bass'),
    cardCount: 20,
    landmarks: landmarksForClef('bass'),
    starTargetsSec: [36, 56],
  },
  {
    id: 'grand-staff',
    title: 'Grand Staff',
    subtitle: 'C3 to B3 bass and C4 to C5 treble',
    clef: 'grand',
    notes: [
      ...whiteRangeCards(48, 59, 'bass'),
      ...whiteRangeCards(60, 72, 'treble'),
    ],
    cardCount: 20,
    landmarks: landmarksForClef('grand'),
    starTargetsSec: [38, 60],
  },
  {
    id: 'accidentals',
    title: 'Sharps & Flats',
    subtitle: 'C4 to C5 with C#, Eb, F#, Ab, Bb',
    clef: 'treble',
    notes: [
      ...whiteRangeCards(60, 72, 'treble'),
      card(61, 'treble', false),
      card(63, 'treble', true),
      card(66, 'treble', false),
      card(68, 'treble', true),
      card(70, 'treble', true),
    ].sort((a, b) => a.midi - b.midi),
    cardCount: 20,
    landmarks: landmarksForClef('treble'),
    starTargetsSec: [40, 64],
  },
];

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function buildCustomNoteRushLevel(config: NoteRushCustomConfig): NoteRushLevel {
  const rawMin = clampInt(config.minMidi, 36, 96);
  const rawMax = clampInt(config.maxMidi, 36, 96);
  const lo = Math.min(rawMin, rawMax);
  const hi = Math.max(rawMin, rawMax);
  const cardCount = clampInt(config.cardCount, 5, 50);

  const clefForMidi = (midi: number): 'treble' | 'bass' => {
    if (config.clef === 'grand') return midi < 60 ? 'bass' : 'treble';
    return config.clef;
  };

  const notes: NoteRushCard[] = [];
  for (let midi = lo; midi <= hi; midi += 1) {
    const pc = ((midi % 12) + 12) % 12;
    const isWhite = WHITE_PITCH_CLASSES.has(pc);
    if (!isWhite && !config.includeAccidentals) continue;
    const preferFlats = config.includeAccidentals && FLAT_PREF_ACCIDENTAL_PCS.has(pc);
    notes.push(card(midi, clefForMidi(midi), preferFlats));
  }

  if (notes.length === 0) {
    notes.push(card(60, clefForMidi(60), false));
  }

  const clefLabel =
    config.clef === 'grand' ? 'Grand' : config.clef === 'bass' ? 'Bass' : 'Treble';

  return {
    id: 'custom',
    title: `Custom ${clefLabel} Rush`,
    subtitle: `${cardCount} cards${config.includeAccidentals ? ' with sharps & flats' : ''}`,
    clef: config.clef,
    notes,
    cardCount,
    landmarks: landmarksForClef(config.clef),
    starTargetsSec: [Math.round(cardCount * 1.8), Math.round(cardCount * 3.0)],
  };
}

export function buildTrickyDrillLevel(
  baseLevel: NoteRushLevel,
  missedCounts: Record<number, number>,
): NoteRushLevel | null {
  const missedSet = new Set<number>();
  for (const [key, count] of Object.entries(missedCounts)) {
    if (count > 0) {
      missedSet.add(Number(key));
    }
  }
  if (missedSet.size === 0) return null;

  const trickyCards = baseLevel.notes.filter((n) => missedSet.has(n.midi));
  if (trickyCards.length === 0) return null;

  const pool: NoteRushCard[] = [...trickyCards];
  if (pool.length < 2 && baseLevel.notes.length > 1) {
    const target = pool[0];
    const idx = baseLevel.notes.findIndex(
      (n) => n.midi === target.midi && n.clef === target.clef,
    );
    const candidates: NoteRushCard[] = [];
    if (idx > 0) candidates.push(baseLevel.notes[idx - 1]);
    if (idx >= 0 && idx + 1 < baseLevel.notes.length) {
      candidates.push(baseLevel.notes[idx + 1]);
    }
    if (candidates.length === 0) {
      for (const n of baseLevel.notes) {
        if (n.midi !== target.midi || n.clef !== target.clef) {
          candidates.push(n);
          if (candidates.length >= 2) break;
        }
      }
    }
    for (const neighbor of candidates) {
      if (!pool.some((p) => p.midi === neighbor.midi && p.clef === neighbor.clef)) {
        pool.push(neighbor);
      }
      if (pool.length >= 3) break;
    }
  }

  const cardCount = Math.min(16, Math.max(8, pool.length * 4));
  return {
    id: `${baseLevel.id}:tricky`,
    title: `${baseLevel.title} Drill`,
    subtitle: `Focused practice on ${trickyCards.length} tricky ${trickyCards.length === 1 ? 'note' : 'notes'}`,
    clef: baseLevel.clef,
    notes: pool,
    cardCount,
    landmarks: baseLevel.landmarks,
    starTargetsSec: [Math.round(cardCount * 1.8), Math.round(cardCount * 3.0)],
  };
}

function sameCard(a: NoteRushCard, b: NoteRushCard): boolean {
  return a.midi === b.midi && a.clef === b.clef;
}

function shuffleBag(pool: readonly NoteRushCard[], rng: () => number): NoteRushCard[] {
  const bag = [...pool];
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = bag[i];
    bag[i] = bag[j];
    bag[j] = tmp;
  }
  return bag;
}

export function buildNoteRushDeck(
  pool: readonly NoteRushCard[],
  count: number,
  rng: () => number = Math.random,
): NoteRushCard[] {
  if (pool.length === 0 || count <= 0) return [];
  const deck: NoteRushCard[] = [];

  while (deck.length < count) {
    const bag = shuffleBag(pool, rng);
    if (pool.length > 1 && deck.length > 0) {
      const prev = deck[deck.length - 1];
      if (sameCard(prev, bag[0])) {
        const swapIdx = bag.findIndex((candidate, idx) => idx > 0 && !sameCard(prev, candidate));
        if (swapIdx > 0) {
          const tmp = bag[0];
          bag[0] = bag[swapIdx];
          bag[swapIdx] = tmp;
        }
      }
    }
    for (let i = 0; i < bag.length && deck.length < count; i += 1) {
      deck.push(bag[i]);
    }
  }

  return deck;
}

export function createNoteRushState(
  level: NoteRushLevel,
  nowMs: number,
  rng: () => number = Math.random,
): NoteRushState {
  return {
    phase: 'playing',
    levelId: level.id,
    deck: buildNoteRushDeck(level.notes, level.cardCount, rng),
    index: 0,
    startedAtMs: nowMs,
    finishedAtMs: null,
    wrongAttempts: 0,
    streak: 0,
    bestStreak: 0,
    missedCounts: {},
    lastFeedback: {
      status: 'idle',
      playedPitch: null,
      token: 0,
    },
  };
}

export function reduceNoteRushNoteOn(
  state: NoteRushState,
  pitch: number,
  nowMs: number,
): NoteRushState {
  if (state.phase !== 'playing') return state;
  const expected = state.deck[state.index];
  if (!expected) return state;

  const nextToken = state.lastFeedback.token + 1;

  if (pitch !== expected.midi) {
    return {
      ...state,
      wrongAttempts: state.wrongAttempts + 1,
      streak: 0,
      missedCounts: {
        ...state.missedCounts,
        [expected.midi]: (state.missedCounts[expected.midi] ?? 0) + 1,
      },
      lastFeedback: {
        status: 'wrong',
        playedPitch: pitch,
        token: nextToken,
      },
    };
  }

  const nextIndex = state.index + 1;
  const nextStreak = state.streak + 1;
  const bestStreak = Math.max(state.bestStreak, nextStreak);
  const finished = nextIndex >= state.deck.length;

  return {
    ...state,
    phase: finished ? 'finished' : 'playing',
    index: nextIndex,
    finishedAtMs: finished ? Math.max(state.startedAtMs, nowMs) : state.finishedAtMs,
    streak: nextStreak,
    bestStreak,
    lastFeedback: {
      status: 'hit',
      playedPitch: pitch,
      token: nextToken,
    },
  };
}

export function computeNoteRushSummary(
  state: NoteRushState,
  level: NoteRushLevel,
): NoteRushSummary {
  const endMs = state.finishedAtMs ?? state.startedAtMs;
  const elapsedMs = Math.max(0, endMs - state.startedAtMs);
  const cardCount = Math.max(1, state.deck.length);
  const avgMsPerNote = Math.round(elapsedMs / cardCount);
  const hits = state.index;
  const totalAttempts = hits + state.wrongAttempts;
  const accuracyPct = totalAttempts === 0 ? 100 : Math.round((hits / totalAttempts) * 100);

  const elapsedSec = elapsedMs / 1000;
  const [threeStarMaxSec, twoStarMaxSec] = level.starTargetsSec;
  let stars: 1 | 2 | 3 = 1;
  if (elapsedSec <= threeStarMaxSec && state.wrongAttempts <= 2) {
    stars = 3;
  } else if (elapsedSec <= twoStarMaxSec) {
    stars = 2;
  }

  const trickyMidis = Object.entries(state.missedCounts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))
    .map(([midi]) => Number(midi));

  return {
    elapsedMs,
    avgMsPerNote,
    accuracyPct,
    stars,
    trickyMidis,
  };
}

export function formatRushTime(ms: number): string {
  const safeMs = Math.max(0, ms);
  const totalTenths = Math.round(safeMs / 100);
  if (totalTenths < 600) {
    return `${(totalTenths / 10).toFixed(1)}s`;
  }
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const secs = (remTenths / 10).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

export function loadNoteRushRecords(): Record<string, NoteRushRecord> {
  if (typeof globalThis.localStorage === 'undefined') return {};
  try {
    const raw = globalThis.localStorage.getItem(NOTE_RUSH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, NoteRushRecord> = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Partial<NoteRushRecord>;
      if (
        typeof rec.bestMs === 'number' &&
        Number.isFinite(rec.bestMs) &&
        rec.bestMs >= 0 &&
        (rec.bestStars === 1 || rec.bestStars === 2 || rec.bestStars === 3) &&
        typeof rec.plays === 'number' &&
        Number.isFinite(rec.plays) &&
        rec.plays >= 1
      ) {
        out[id] = {
          bestMs: rec.bestMs,
          bestStars: rec.bestStars,
          plays: Math.round(rec.plays),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveNoteRushRecords(records: Record<string, NoteRushRecord>): void {
  if (typeof globalThis.localStorage === 'undefined') return;
  try {
    globalThis.localStorage.setItem(NOTE_RUSH_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function recordNoteRushResult(
  records: Record<string, NoteRushRecord>,
  levelId: string,
  elapsedMs: number,
  stars: 1 | 2 | 3,
): { records: Record<string, NoteRushRecord>; isNewBest: boolean } {
  const safeMs = Math.max(0, Math.round(elapsedMs));
  const prev = records[levelId];
  const isNewBest = !prev || safeMs < prev.bestMs;
  const nextRecord: NoteRushRecord = prev
    ? {
        bestMs: Math.min(prev.bestMs, safeMs),
        bestStars: Math.max(prev.bestStars, stars) as 1 | 2 | 3,
        plays: prev.plays + 1,
      }
    : {
        bestMs: safeMs,
        bestStars: stars,
        plays: 1,
      };

  return {
    records: {
      ...records,
      [levelId]: nextRecord,
    },
    isNewBest,
  };
}
