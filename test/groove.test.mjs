import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let grooveModule;

async function loadGrooveModule() {
  if (!grooveModule) {
    viteServer = await createServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      logLevel: 'error',
    });
    grooveModule = await viteServer.ssrLoadModule('/src/practice/groove.ts');
  }
  return grooveModule;
}

after(async () => {
  if (viteServer) await viteServer.close();
});

test('multiplierForStreak and grooveProgressForStreak follow 1x/2x/3x/4x tier boundaries', async () => {
  const { multiplierForStreak, grooveProgressForStreak } = await loadGrooveModule();

  assert.equal(multiplierForStreak(0), 1);
  assert.equal(multiplierForStreak(4), 1);
  assert.equal(multiplierForStreak(5), 2);
  assert.equal(multiplierForStreak(9), 2);
  assert.equal(multiplierForStreak(10), 3);
  assert.equal(multiplierForStreak(19), 3);
  assert.equal(multiplierForStreak(20), 4);
  assert.equal(multiplierForStreak(55), 4);

  assert.deepEqual(grooveProgressForStreak(0), { multiplier: 1, progress01: 0, nextTierAt: 5 });
  assert.deepEqual(grooveProgressForStreak(3), { multiplier: 1, progress01: 0.6, nextTierAt: 5 });
  assert.deepEqual(grooveProgressForStreak(7), { multiplier: 2, progress01: 0.4, nextTierAt: 10 });
  assert.deepEqual(grooveProgressForStreak(15), { multiplier: 3, progress01: 0.5, nextTierAt: 20 });
  assert.deepEqual(grooveProgressForStreak(20), { multiplier: 4, progress01: 1, nextTierAt: null });
});

test('milestoneForStreak returns exact milestone copy only at target streaks', async () => {
  const { milestoneForStreak } = await loadGrooveModule();

  for (const streak of [5, 10, 15, 20, 30, 50, 75, 100]) {
    assert.equal(milestoneForStreak(streak), `${streak} in a row`);
  }
  for (const streak of [0, 1, 4, 6, 9, 11, 25, 49, 101]) {
    assert.equal(milestoneForStreak(streak), null);
  }
});

test('judgeHit, pointsForHit, and computeSongRank evaluate all modes and ranks accurately', async () => {
  const { judgeHit, pointsForHit, computeSongRank } = await loadGrooveModule();

  assert.equal(judgeHit({ mode: 'tempo', deltaMs: 0, streak: 1 }), 'Perfect');
  assert.equal(judgeHit({ mode: 'tempo', deltaMs: -55, streak: 1 }), 'Perfect');
  assert.equal(judgeHit({ mode: 'tempo', deltaMs: 56, streak: 1 }), 'Great');
  assert.equal(judgeHit({ mode: 'tempo', deltaMs: -125, streak: 1 }), 'Great');
  assert.equal(judgeHit({ mode: 'tempo', deltaMs: 126, streak: 1 }), 'Good');

  assert.equal(judgeHit({ mode: 'wait', deltaMs: null, streak: 1, hadPriorMiss: false }), 'Great');
  assert.equal(judgeHit({ mode: 'wait', deltaMs: null, streak: 3, hadPriorMiss: false }), 'Perfect');
  assert.equal(judgeHit({ mode: 'wait', deltaMs: null, streak: 8, hadPriorMiss: true }), 'Good');

  assert.equal(judgeHit({ mode: 'listen', deltaMs: 0, streak: 10 }), 'Good');

  assert.equal(pointsForHit('Perfect', 1), 100);
  assert.equal(pointsForHit('Great', 2), 150);
  assert.equal(pointsForHit('Good', 4), 200);

  assert.equal(computeSongRank(100), 'S');
  assert.equal(computeSongRank(96), 'S');
  assert.equal(computeSongRank(95), 'A');
  assert.equal(computeSongRank(88), 'A');
  assert.equal(computeSongRank(87), 'B');
  assert.equal(computeSongRank(75), 'B');
  assert.equal(computeSongRank(74), 'C');
});

test('computeVisualHoldDurationMs and ribbon constants enforce ratio, bounds, and tempoScale', async () => {
  const {
    computeVisualHoldDurationMs,
    RIBBON_HOLD_MIN_BEATS,
    RIBBON_HOLD_COMPLETION_RATIO,
    RIBBON_MIN_VISUAL_HOLD_MS,
    RIBBON_MAX_VISUAL_HOLD_MS,
    RIBBON_DISSOLVE_MS,
  } = await loadGrooveModule();

  assert.equal(RIBBON_HOLD_MIN_BEATS, 0.75);
  assert.equal(RIBBON_HOLD_COMPLETION_RATIO, 0.65);
  assert.equal(RIBBON_MIN_VISUAL_HOLD_MS, 240);
  assert.equal(RIBBON_MAX_VISUAL_HOLD_MS, 1400);
  assert.equal(RIBBON_DISSOLVE_MS, 140);

  assert.equal(computeVisualHoldDurationMs(1, 1), 650);
  assert.equal(computeVisualHoldDurationMs(0.1, 1), 240);
  assert.equal(computeVisualHoldDurationMs(0, 1), 240);
  assert.equal(computeVisualHoldDurationMs(-2, 1), 240);
  assert.equal(computeVisualHoldDurationMs(5, 1), 1400);
  assert.equal(computeVisualHoldDurationMs(1, 0.5), 1300);
  assert.equal(computeVisualHoldDurationMs(1, 2), 325);
  assert.equal(computeVisualHoldDurationMs(1, 0.1), 1400);
  assert.equal(computeVisualHoldDurationMs(0.8, 0), 520);
});

test('stageIntensityForStreak and stageTierLabel map streak tiers cleanly', async () => {
  const { stageIntensityForStreak, stageTierLabel } = await loadGrooveModule();

  assert.equal(stageIntensityForStreak(0), 0);
  assert.equal(stageIntensityForStreak(4), 0);
  assert.equal(stageIntensityForStreak(5), 0.34);
  assert.equal(stageIntensityForStreak(9), 0.34);
  assert.equal(stageIntensityForStreak(10), 0.67);
  assert.equal(stageIntensityForStreak(19), 0.67);
  assert.equal(stageIntensityForStreak(20), 1);
  assert.equal(stageIntensityForStreak(42), 1);

  assert.equal(stageTierLabel(0), 'Warm-Up');
  assert.equal(stageTierLabel(4), 'Warm-Up');
  assert.equal(stageTierLabel(5), 'Starlight · 2x');
  assert.equal(stageTierLabel(9), 'Starlight · 2x');
  assert.equal(stageTierLabel(10), 'Aurora · 3x');
  assert.equal(stageTierLabel(19), 'Aurora · 3x');
  assert.equal(stageTierLabel(20), 'Encore · 4x');
});

test('deriveCompanionState covers idle, happy, cheering, encore, calm, celebrating, and listen', async () => {
  const { deriveCompanionState } = await loadGrooveModule();

  assert.deepEqual(
    deriveCompanionState({
      streak: 0,
      lastFeedbackStatus: 'idle',
      finished: false,
      mode: 'wait',
      running: false,
    }),
    { mood: 'idle', whisper: 'Play when ready', hasCrest: false, stageLabel: 'Warm-Up' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 2,
      lastFeedbackStatus: 'hit',
      finished: false,
      mode: 'wait',
      running: false,
    }),
    { mood: 'happy', whisper: 'Clean note', hasCrest: false, stageLabel: 'Warm-Up' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 5,
      lastFeedbackStatus: 'hit',
      finished: false,
      mode: 'wait',
      running: false,
    }),
    { mood: 'cheering', whisper: 'Lovely phrasing', hasCrest: true, stageLabel: 'Starlight · 2x' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 10,
      lastFeedbackStatus: 'hit',
      finished: false,
      mode: 'tempo',
      running: true,
    }),
    { mood: 'encore', whisper: 'Shining music', hasCrest: true, stageLabel: 'Aurora · 3x' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 20,
      lastFeedbackStatus: 'hit',
      finished: false,
      mode: 'tempo',
      running: true,
    }),
    { mood: 'encore', whisper: 'Concert magic', hasCrest: true, stageLabel: 'Encore · 4x' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 4,
      lastFeedbackStatus: 'miss',
      finished: false,
      mode: 'wait',
      running: false,
    }),
    { mood: 'calm', whisper: 'Take your time', hasCrest: false, stageLabel: 'Warm-Up' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 7,
      lastFeedbackStatus: 'miss',
      finished: false,
      mode: 'tempo',
      running: true,
    }),
    { mood: 'calm', whisper: 'Take your time', hasCrest: true, stageLabel: 'Starlight · 2x' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 0,
      lastFeedbackStatus: 'idle',
      finished: false,
      mode: 'listen',
      running: false,
    }),
    { mood: 'idle', whisper: 'Ready when you are', hasCrest: false, stageLabel: 'Warm-Up' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 0,
      lastFeedbackStatus: 'idle',
      finished: false,
      mode: 'listen',
      running: true,
    }),
    { mood: 'happy', whisper: 'Listening along', hasCrest: false, stageLabel: 'Warm-Up' },
  );

  assert.deepEqual(
    deriveCompanionState({
      streak: 12,
      lastFeedbackStatus: 'hit',
      finished: true,
      mode: 'wait',
      running: false,
    }),
    { mood: 'celebrating', whisper: 'Proud recital', hasCrest: true, stageLabel: 'Aurora · 3x' },
  );
});
