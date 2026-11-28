import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let noteRushModule;

async function loadNoteRush() {
  if (!noteRushModule) {
    viteServer = await createServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      logLevel: 'error',
    });
    noteRushModule = await viteServer.ssrLoadModule('/src/practice/note-rush.ts');
  }
  return noteRushModule;
}

after(async () => {
  if (viteServer) await viteServer.close();
});

function makeSeededRng(seed = 123456789) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('NOTE_RUSH_LEVELS contains all 9 presets with valid spans and landmarks', async () => {
  const { NOTE_RUSH_LEVELS, landmarksForClef } = await loadNoteRush();
  assert.equal(NOTE_RUSH_LEVELS.length, 9);

  const expectedIds = [
    'treble-landmarks',
    'treble-c-position',
    'treble-octave',
    'treble-staff',
    'bass-landmarks',
    'bass-c-position',
    'bass-staff',
    'grand-staff',
    'accidentals',
  ];
  assert.deepEqual(
    NOTE_RUSH_LEVELS.map((l) => l.id),
    expectedIds,
  );

  for (const level of NOTE_RUSH_LEVELS) {
    assert.ok(level.notes.length >= 3);
    assert.ok(level.cardCount >= 12);
    assert.equal(level.starTargetsSec.length, 2);
    assert.ok(level.starTargetsSec[0] < level.starTargetsSec[1]);
    assert.deepEqual(level.landmarks, landmarksForClef(level.clef));
  }

  const grand = NOTE_RUSH_LEVELS.find((l) => l.id === 'grand-staff');
  assert.equal(grand.clef, 'grand');
  assert.ok(grand.notes.some((n) => n.clef === 'bass' && n.midi === 48));
  assert.ok(grand.notes.some((n) => n.clef === 'treble' && n.midi === 60));

  const acc = NOTE_RUSH_LEVELS.find((l) => l.id === 'accidentals');
  assert.equal(acc.notes.find((n) => n.midi === 61)?.preferFlats, false);
  assert.equal(acc.notes.find((n) => n.midi === 63)?.preferFlats, true);
  assert.equal(acc.notes.find((n) => n.midi === 66)?.preferFlats, false);
  assert.equal(acc.notes.find((n) => n.midi === 68)?.preferFlats, true);
  assert.equal(acc.notes.find((n) => n.midi === 70)?.preferFlats, true);
});

test('landmarksForClef returns expected landmark notes', async () => {
  const { landmarksForClef } = await loadNoteRush();
  assert.deepEqual(
    landmarksForClef('treble').map((l) => [l.midi, l.clef, l.label]),
    [
      [60, 'treble', 'C4'],
      [67, 'treble', 'G4'],
      [72, 'treble', 'C5'],
    ],
  );
  assert.deepEqual(
    landmarksForClef('bass').map((l) => [l.midi, l.clef, l.label]),
    [
      [48, 'bass', 'C3'],
      [53, 'bass', 'F3'],
      [60, 'bass', 'C4'],
    ],
  );
  assert.deepEqual(
    landmarksForClef('grand').map((l) => [l.midi, l.clef, l.label]),
    [
      [48, 'bass', 'C3'],
      [53, 'bass', 'F3'],
      [60, 'treble', 'C4'],
      [67, 'treble', 'G4'],
      [72, 'treble', 'C5'],
    ],
  );
});

test('buildNoteRushDeck ensures fair bag coverage and no back-to-back repeats', async () => {
  const { buildNoteRushDeck } = await loadNoteRush();
  const pool = [
    { midi: 60, clef: 'treble', preferFlats: false },
    { midi: 67, clef: 'treble', preferFlats: false },
    { midi: 72, clef: 'treble', preferFlats: false },
  ];

  const rng = makeSeededRng(42);
  const deck = buildNoteRushDeck(pool, 12, rng);
  assert.equal(deck.length, 12);

  for (let i = 1; i < deck.length; i += 1) {
    const prev = deck[i - 1];
    const curr = deck[i];
    assert.notEqual(`${prev.clef}:${prev.midi}`, `${curr.clef}:${curr.midi}`);
  }

  for (let bagIdx = 0; bagIdx < 4; bagIdx += 1) {
    const bag = deck.slice(bagIdx * 3, bagIdx * 3 + 3).map((c) => c.midi).sort((a, b) => a - b);
    assert.deepEqual(bag, [60, 67, 72]);
  }
});

test('reduceNoteRushNoteOn tracks hits, wrong attempts, streaks, and finish state', async () => {
  const { NOTE_RUSH_LEVELS, createNoteRushState, reduceNoteRushNoteOn } = await loadNoteRush();
  const level = { ...NOTE_RUSH_LEVELS[0], cardCount: 3 };
  let state = createNoteRushState(level, 1000, makeSeededRng(7));
  assert.equal(state.phase, 'playing');
  assert.equal(state.deck.length, 3);

  const firstExpected = state.deck[0].midi;
  const wrongPitch = firstExpected + 1;

  state = reduceNoteRushNoteOn(state, wrongPitch, 1500);
  assert.equal(state.index, 0);
  assert.equal(state.wrongAttempts, 1);
  assert.equal(state.streak, 0);
  assert.equal(state.missedCounts[firstExpected], 1);
  assert.equal(state.lastFeedback.status, 'wrong');
  assert.equal(state.lastFeedback.playedPitch, wrongPitch);
  assert.equal(state.lastFeedback.token, 1);

  state = reduceNoteRushNoteOn(state, state.deck[0].midi, 2000);
  assert.equal(state.index, 1);
  assert.equal(state.streak, 1);
  assert.equal(state.bestStreak, 1);
  assert.equal(state.lastFeedback.status, 'hit');
  assert.equal(state.phase, 'playing');

  state = reduceNoteRushNoteOn(state, state.deck[1].midi, 2500);
  assert.equal(state.index, 2);
  assert.equal(state.streak, 2);
  assert.equal(state.bestStreak, 2);

  state = reduceNoteRushNoteOn(state, state.deck[2].midi, 3200);
  assert.equal(state.phase, 'finished');
  assert.equal(state.index, 3);
  assert.equal(state.finishedAtMs, 3200);
  assert.equal(state.bestStreak, 3);

  const afterFinish = reduceNoteRushNoteOn(state, 60, 4000);
  assert.equal(afterFinish, state);
});

test('computeNoteRushSummary calculates stars, accuracy, and tricky note ordering', async () => {
  const { computeNoteRushSummary } = await loadNoteRush();
  const level = {
    id: 'test',
    title: 'Test',
    subtitle: 'Test',
    clef: 'treble',
    notes: [],
    cardCount: 10,
    landmarks: [],
    starTargetsSec: [15, 25],
  };

  const makeFinishedState = (elapsedMs, wrongAttempts, missedCounts = {}) => ({
    phase: 'finished',
    levelId: 'test',
    deck: new Array(10).fill({ midi: 60, clef: 'treble', preferFlats: false }),
    index: 10,
    startedAtMs: 1000,
    finishedAtMs: 1000 + elapsedMs,
    wrongAttempts,
    streak: 5,
    bestStreak: 5,
    missedCounts,
    lastFeedback: { status: 'hit', playedPitch: 60, token: 10 },
  });

  const threeStar = computeNoteRushSummary(
    makeFinishedState(14000, 2, { 67: 1, 72: 1 }),
    level,
  );
  assert.equal(threeStar.stars, 3);
  assert.equal(threeStar.elapsedMs, 14000);
  assert.equal(threeStar.avgMsPerNote, 1400);
  assert.equal(threeStar.accuracyPct, 83);
  assert.deepEqual(threeStar.trickyMidis, [67, 72]);

  const tooManyMistakes = computeNoteRushSummary(
    makeFinishedState(12000, 3, { 64: 1, 67: 2 }),
    level,
  );
  assert.equal(tooManyMistakes.stars, 2);
  assert.deepEqual(tooManyMistakes.trickyMidis, [67, 64]);

  const twoStarTime = computeNoteRushSummary(makeFinishedState(20000, 0), level);
  assert.equal(twoStarTime.stars, 2);

  const oneStar = computeNoteRushSummary(makeFinishedState(30000, 0), level);
  assert.equal(oneStar.stars, 1);
});

test('buildCustomNoteRushLevel clamps bounds, orders inverted ranges, and assigns clefs', async () => {
  const { buildCustomNoteRushLevel } = await loadNoteRush();

  const grand = buildCustomNoteRushLevel({
    clef: 'grand',
    minMidi: 65,
    maxMidi: 55,
    includeAccidentals: false,
    cardCount: 100,
  });
  assert.equal(grand.cardCount, 50);
  assert.ok(grand.notes.every((n) => n.midi >= 55 && n.midi <= 65));
  assert.ok(grand.notes.every((n) => (n.midi < 60 ? n.clef === 'bass' : n.clef === 'treble')));

  const accidental = buildCustomNoteRushLevel({
    clef: 'treble',
    minMidi: 60,
    maxMidi: 72,
    includeAccidentals: true,
    cardCount: 2,
  });
  assert.equal(accidental.cardCount, 5);
  assert.equal(accidental.notes.length, 13);
  assert.equal(accidental.notes.find((n) => n.midi === 61)?.preferFlats, false);
  assert.equal(accidental.notes.find((n) => n.midi === 63)?.preferFlats, true);
  assert.equal(accidental.notes.find((n) => n.midi === 68)?.preferFlats, true);
  assert.equal(accidental.notes.find((n) => n.midi === 70)?.preferFlats, true);

  const blackOnlyFallback = buildCustomNoteRushLevel({
    clef: 'bass',
    minMidi: 61,
    maxMidi: 61,
    includeAccidentals: false,
    cardCount: 10,
  });
  assert.deepEqual(blackOnlyFallback.notes, [{ midi: 60, clef: 'bass', preferFlats: false }]);
});

test('buildTrickyDrillLevel returns null without misses and pads single-note misses', async () => {
  const { NOTE_RUSH_LEVELS, buildTrickyDrillLevel } = await loadNoteRush();
  const base = NOTE_RUSH_LEVELS[1];

  assert.equal(buildTrickyDrillLevel(base, {}), null);
  assert.equal(buildTrickyDrillLevel(base, { 64: 0 }), null);

  const singleMiss = buildTrickyDrillLevel(base, { 60: 2 });
  assert.ok(singleMiss !== null);
  assert.ok(singleMiss.notes.length >= 2);
  assert.ok(singleMiss.cardCount >= 8 && singleMiss.cardCount <= 16);

  const multiMiss = buildTrickyDrillLevel(base, { 60: 1, 62: 3, 64: 2, 65: 1 });
  assert.ok(multiMiss !== null);
  assert.equal(multiMiss.notes.length, 4);
  assert.equal(multiMiss.cardCount, 16);
});

test('formatRushTime formats sub-minute and minute+ durations accurately', async () => {
  const { formatRushTime } = await loadNoteRush();
  assert.equal(formatRushTime(0), '0.0s');
  assert.equal(formatRushTime(14320), '14.3s');
  assert.equal(formatRushTime(59940), '59.9s');
  assert.equal(formatRushTime(59960), '1:00.0');
  assert.equal(formatRushTime(64200), '1:04.2');
});

test('recordNoteRushResult tracks personal bests and play counts immutably', async () => {
  const { recordNoteRushResult } = await loadNoteRush();
  const first = recordNoteRushResult({}, 'treble-landmarks', 19000, 2);
  assert.equal(first.isNewBest, true);
  assert.deepEqual(first.records['treble-landmarks'], {
    bestMs: 19000,
    bestStars: 2,
    plays: 1,
  });

  const slower = recordNoteRushResult(first.records, 'treble-landmarks', 21000, 3);
  assert.equal(slower.isNewBest, false);
  assert.deepEqual(slower.records['treble-landmarks'], {
    bestMs: 19000,
    bestStars: 3,
    plays: 2,
  });

  const faster = recordNoteRushResult(slower.records, 'treble-landmarks', 15200, 3);
  assert.equal(faster.isNewBest, true);
  assert.deepEqual(faster.records['treble-landmarks'], {
    bestMs: 15200,
    bestStars: 3,
    plays: 3,
  });
});
