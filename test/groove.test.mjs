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
