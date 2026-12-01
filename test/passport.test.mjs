import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let passportModule;

async function loadPassportModule() {
  if (!passportModule) {
    viteServer = await createServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      logLevel: 'error',
    });
    passportModule = await viteServer.ssrLoadModule('/src/practice/passport.ts');
  }
  return passportModule;
}

after(async () => {
  if (viteServer) await viteServer.close();
});

test('starsForAccuracy maps 1, 2, and 3 stars cleanly at thresholds', async () => {
  const { starsForAccuracy } = await loadPassportModule();
  assert.equal(starsForAccuracy(100), 3);
  assert.equal(starsForAccuracy(95), 3);
  assert.equal(starsForAccuracy(94), 2);
  assert.equal(starsForAccuracy(82), 2);
  assert.equal(starsForAccuracy(81), 1);
  assert.equal(starsForAccuracy(0), 1);
});

test('recordSongCompletion tracks songMastery max values, guilt-free litDays, and charm recommendations', async () => {
  const {
    createDefaultPassportState,
    recordSongCompletion,
    stampPassportCharm,
    PASSPORT_CHARMS,
  } = await loadPassportModule();

  assert.equal(PASSPORT_CHARMS.length, 8);

  const mon = new Date(2026, 10, 30, 18, 0, 0); // Mon Nov 30 2026
  const wed = new Date(2026, 11, 2, 19, 0, 0);  // Wed Dec 2 2026 (skipped Tue)
  const fri = new Date(2026, 11, 4, 20, 0, 0);  // Fri Dec 4 2026 (skipped Thu)
  const nextMon = new Date(2026, 11, 7, 10, 0, 0); // Next ISO week

  let state = createDefaultPassportState(mon);
  assert.deepEqual(state.litDays, []);

  // Day 1 (Mon): finish song in Sheet view -> recommends 'reader'
  let res = recordSongCompletion(
    state,
    {
      songId: 'toddler:twinkle',
      accuracyPct: 86,
      bestStreak: 12,
      mode: 'wait',
      viewLayout: 'notation',
      handFilter: 'BOTH',
      pitchSpanSemitones: 9,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(res.starsEarned, 2);
  assert.equal(res.recommendedCharmId, 'reader');
  assert.deepEqual(res.state.litDays, [0]);
  assert.equal(res.state.songMastery['toddler:twinkle']?.bestAccuracy, 86);
  assert.equal(res.state.songMastery['toddler:twinkle']?.bestStars, 2);
  assert.equal(res.state.songMastery['toddler:twinkle']?.plays, 1);

  state = stampPassportCharm(res.state, res.recommendedCharmId, mon);
  const readerTs = state.charms.reader;
  assert.equal(typeof readerTs, 'number');

  // Re-stamping preserves original timestamp.
  const restamped = stampPassportCharm(state, 'reader', wed);
  assert.equal(restamped.charms.reader, readerTs);

  // Day 2 (Wed, missed Tue): Monday remains lit, lower accuracy does not overwrite bestAccuracy/bestStars.
  res = recordSongCompletion(
    state,
    {
      songId: 'toddler:twinkle',
      accuracyPct: 72,
      bestStreak: 22,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 9,
      hadLongHold: false,
    },
    wed,
  );
  assert.equal(res.starsEarned, 1);
  assert.equal(res.recommendedCharmId, 'encore');
  assert.deepEqual(res.state.litDays, [0, 2]);
  assert.equal(res.state.songMastery['toddler:twinkle']?.bestAccuracy, 86);
  assert.equal(res.state.songMastery['toddler:twinkle']?.bestStars, 2);
  assert.equal(res.state.songMastery['toddler:twinkle']?.bestStreak, 22);
  assert.equal(res.state.songMastery['toddler:twinkle']?.plays, 2);

  // Day 3 (Fri, missed Thu): 3 days lit -> recommends 'week' when earlier conditions don't match.
  state = stampPassportCharm(res.state, 'encore', wed);
  res = recordSongCompletion(
    state,
    {
      songId: 'toddler:mary',
      accuracyPct: 98,
      bestStreak: 15,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 7,
      hadLongHold: false,
    },
    fri,
  );
  assert.equal(res.starsEarned, 3);
  assert.equal(res.recommendedCharmId, 'week');
  assert.deepEqual(res.state.litDays, [0, 2, 4]);

  // All 8 collected -> fallback recommends 'encore'.
  let allEarned = res.state;
  for (const charm of PASSPORT_CHARMS) {
    allEarned = stampPassportCharm(allEarned, charm.id, fri);
  }
  const allRes = recordSongCompletion(
    allEarned,
    {
      songId: 'toddler:mary',
      accuracyPct: 100,
      bestStreak: 10,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 7,
      hadLongHold: false,
    },
    fri,
  );
  assert.equal(allRes.recommendedCharmId, 'encore');

  // New ISO week starts fresh with [0] (Monday).
  const nextWeekRes = recordSongCompletion(
    allRes.state,
    {
      songId: 'toddler:mary',
      accuracyPct: 95,
      bestStreak: 10,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 7,
      hadLongHold: false,
    },
    nextMon,
  );
  assert.deepEqual(nextWeekRes.state.litDays, [0]);
  assert.notEqual(nextWeekRes.state.weekKey, allRes.state.weekKey);
});

test('loadPassportState and savePassportState handle missing, throwing, and corrupt localStorage safely', async () => {
  const {
    PASSPORT_STORAGE_KEY,
    loadPassportState,
    savePassportState,
    createDefaultPassportState,
    stampPassportCharm,
  } = await loadPassportModule();

  const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    // Missing localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: undefined,
    });
    const fallback = loadPassportState(new Date(2026, 11, 2));
    assert.deepEqual(fallback.charms, {});
    assert.deepEqual(fallback.litDays, []);
    assert.doesNotThrow(() => savePassportState(fallback));

    // Throwing localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem() {
          throw new Error('denied');
        },
        setItem() {
          throw new Error('quota');
        },
      },
    });
    assert.deepEqual(loadPassportState(new Date(2026, 11, 2)).litDays, []);
    assert.doesNotThrow(() => savePassportState(fallback));

    // Working + corrupt localStorage
    const store = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, v),
      },
    });
    store.set(PASSPORT_STORAGE_KEY, '{corrupt json');
    assert.deepEqual(loadPassportState(new Date(2026, 11, 2)).charms, {});

    const now = new Date(2026, 11, 2);
    const stamped = stampPassportCharm(createDefaultPassportState(now), 'debut', now);
    savePassportState(stamped);
    const reloaded = loadPassportState(now);
    assert.equal(reloaded.charms.debut, now.getTime());
  } finally {
    if (origDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', origDescriptor);
    } else {
      delete globalThis.localStorage;
    }
  }
});

test('buildRecitalSummary auto-stamps charms, tracks personal bests, and tailors performance feedback', async () => {
  const {
    PASSPORT_CHARMS,
    buildRecitalSummary,
    createDefaultPassportState,
    stampPassportCharm,
  } = await loadPassportModule();

  const mon = new Date(2026, 10, 30, 18, 0, 0);
  const tue = new Date(2026, 11, 1, 18, 0, 0);

  // First finish: auto-stamps charm immediately and reports isNewCharm: true
  const initial = createDefaultPassportState(mon);
  const encoreRes = buildRecitalSummary(
    initial,
    {
      songId: 'toddler:twinkle',
      accuracyPct: 97,
      bestStreak: 24,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 12,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(encoreRes.summary.starsEarned, 3);
  assert.equal(encoreRes.summary.stampedCharmId, 'encore');
  assert.equal(typeof encoreRes.state.charms.encore, 'number');
  assert.equal(encoreRes.summary.isNewCharm, true);
  assert.equal(encoreRes.summary.isNewBestAccuracy, false);
  assert.equal(encoreRes.summary.previousBestAccuracy, null);
  assert.equal(encoreRes.summary.litDaysCount, 1);
  assert.equal(encoreRes.summary.earnedCharmsCount, 1);
  assert.equal(encoreRes.summary.headline, 'Concert ready');
  assert.equal(encoreRes.summary.subline, 'Clean phrasing with 24 notes in a row');

  // Repeat finish when all charms already exist: reports isNewCharm: false
  let allCharmsState = encoreRes.state;
  for (const charm of PASSPORT_CHARMS) {
    allCharmsState = stampPassportCharm(allCharmsState, charm.id, mon);
  }
  const repeatRes = buildRecitalSummary(
    allCharmsState,
    {
      songId: 'toddler:twinkle',
      accuracyPct: 96,
      bestStreak: 20,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 12,
      hadLongHold: false,
    },
    tue,
  );
  assert.equal(repeatRes.summary.stampedCharmId, 'encore');
  assert.equal(repeatRes.summary.isNewCharm, false);
  assert.equal(repeatRes.summary.earnedCharmsCount, 8);
  assert.equal(repeatRes.summary.litDaysCount, 2);

  // Improved accuracy over stored mastery reports isNewBestAccuracy + previousBestAccuracy
  const firstRun = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'toddler:mary',
      accuracyPct: 78,
      bestStreak: 8,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 7,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(firstRun.summary.headline, 'Good run through the song');
  assert.equal(firstRun.summary.starsEarned, 1);

  const improvedRun = buildRecitalSummary(
    firstRun.state,
    {
      songId: 'toddler:mary',
      accuracyPct: 91,
      bestStreak: 14,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'BOTH',
      pitchSpanSemitones: 7,
      hadLongHold: false,
    },
    tue,
  );
  assert.equal(improvedRun.summary.isNewBestAccuracy, true);
  assert.equal(improvedRun.summary.previousBestAccuracy, 78);
  assert.equal(improvedRun.summary.headline, 'New personal best');
  assert.equal(improvedRun.summary.subline, 'Up from 78% to 91%');

  // Sheet music star
  const sheetRes = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'classical:bach',
      accuracyPct: 96,
      bestStreak: 12,
      mode: 'wait',
      viewLayout: 'notation',
      handFilter: 'R',
      pitchSpanSemitones: 12,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(sheetRes.summary.headline, 'Sheet music star');
  assert.equal(sheetRes.summary.stampedCharmId, 'reader');

  // Right on the beat
  const tempoRes = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'classical:ode',
      accuracyPct: 95,
      bestStreak: 10,
      mode: 'tempo',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 10,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(tempoRes.summary.headline, 'Right on the beat');
  assert.equal(tempoRes.summary.stampedCharmId, 'tempo');

  // Smooth control across both hands
  const bothHandsRes = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'classical:minuet',
      accuracyPct: 88,
      bestStreak: 11,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'BOTH',
      pitchSpanSemitones: 18,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(bothHandsRes.summary.headline, 'Smooth control across both hands');
  assert.equal(bothHandsRes.summary.stampedCharmId, 'hands');

  // Clean phrasing from start to finish & Smooth playing
  const threeStarRes = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'toddler:row',
      accuracyPct: 98,
      bestStreak: 10,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 9,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(threeStarRes.summary.headline, 'Clean phrasing from start to finish');

  const twoStarRes = buildRecitalSummary(
    createDefaultPassportState(mon),
    {
      songId: 'toddler:hotcross',
      accuracyPct: 85,
      bestStreak: 6,
      mode: 'wait',
      viewLayout: 'falling',
      handFilter: 'R',
      pitchSpanSemitones: 5,
      hadLongHold: false,
    },
    mon,
  );
  assert.equal(twoStarRes.summary.headline, 'Smooth playing');
});
