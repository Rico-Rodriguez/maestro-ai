import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let libraryOrgModule;

async function loadLibraryOrgModule() {
  if (!libraryOrgModule) {
    viteServer = await createServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      logLevel: 'error',
    });
    libraryOrgModule = await viteServer.ssrLoadModule('/src/music/library-org.ts');
  }
  return libraryOrgModule;
}

after(async () => {
  if (viteServer) await viteServer.close();
});

function makeFakeScore(id, title) {
  return {
    id,
    title,
    composer: 'Test',
    genre: 'Classical',
    tempo: 120,
    timeSignature: [4, 4],
    keySignature: 'C Major',
    sourceFormat: 'MIDI',
    totalMeasures: 4,
    totalBeats: 16,
    totalSeconds: 8,
    minPitch: 60,
    maxPitch: 72,
    events: [],
    pedals: [],
    tempos: [],
    timeSignatures: [],
    keySignatures: [],
  };
}

test('library-org folder CRUD creates, renames, ignores built-ins, and moves songs to unsorted on delete', async () => {
  const {
    createDefaultLibraryOrgState,
    createCustomFolder,
    renameCustomFolder,
    deleteCustomFolder,
    setActiveFolder,
    setSongFolder,
  } = await loadLibraryOrgModule();

  let state = createDefaultLibraryOrgState();
  assert.deepEqual(
    state.folders.map((f) => f.id),
    ['all', 'favorites', 'kids-easy', 'movies-anime', 'classical', 'unsorted'],
  );

  // Blank names are ignored.
  assert.equal(createCustomFolder(state, '   '), state);

  state = createCustomFolder(state, 'Studio Ghibli');
  state = createCustomFolder(state, 'Studio Ghibli');
  const customFolders = state.folders.filter((f) => !f.builtin);
  assert.equal(customFolders.length, 2);
  assert.equal(customFolders[0].id, 'custom-studio-ghibli');
  assert.equal(customFolders[1].id, 'custom-studio-ghibli-2');

  // Rename custom folder, ignore built-in folders.
  const folderId = customFolders[0].id;
  state = renameCustomFolder(state, 'classical', 'Should Ignore');
  assert.equal(state.folders.find((f) => f.id === 'classical')?.name, 'Classical');
  state = renameCustomFolder(state, folderId, 'Ghibli Favorites');
  assert.equal(state.folders.find((f) => f.id === folderId)?.name, 'Ghibli Favorites');

  // Assign a song, activate the custom folder, then delete it -> song moves to unsorted and active reverts to all.
  state = setSongFolder(state, 'musescore:4197961', folderId);
  state = setActiveFolder(state, folderId);
  assert.equal(state.activeFolderId, folderId);

  state = deleteCustomFolder(state, folderId);
  assert.equal(state.folders.some((f) => f.id === folderId), false);
  assert.equal(state.songs['musescore:4197961']?.folderId, 'unsorted');
  assert.equal(state.activeFolderId, 'all');
});

test('library-org favorites, difficulty, custom title search, and sort modes work deterministically', async () => {
  const {
    createDefaultLibraryOrgState,
    toggleSongFavorite,
    setSongDifficulty,
    setSongCustomTitle,
    setSongFolder,
    setActiveFolder,
    setLibrarySortMode,
    recordSongPlayed,
    mergeAndDeduplicateLibrarySongs,
    filterAndSortLibrarySongs,
  } = await loadLibraryOrgModule();

  const savedScores = [
    { scoreId: '101', title: 'Moonlight Sonata Op. 27', savedAt: '2026-10-01T10:00:00Z' },
    { scoreId: '102', title: 'River Flows in You', savedAt: '2026-10-03T10:00:00Z' },
    { scoreId: '103', title: 'Twinkle Variations', savedAt: '2026-10-02T10:00:00Z' },
  ];

  let state = createDefaultLibraryOrgState();
  state = toggleSongFavorite(state, 'musescore:101');
  state = setSongDifficulty(state, 'musescore:101', 'hard');
  state = setSongFolder(state, 'musescore:101', 'classical');
  state = setSongCustomTitle(state, 'musescore:102', 'Yiruma Practice');
  state = setSongDifficulty(state, 'musescore:102', 'medium');
  state = recordSongPlayed(state, 'musescore:103', 5000);
  state = recordSongPlayed(state, 'musescore:101', 9000);

  const merged = mergeAndDeduplicateLibrarySongs({ savedScores, sessionScores: [], orgState: state });
  assert.equal(merged.length, 3);
  assert.equal(merged.find((e) => e.key === 'musescore:101')?.difficulty, 'hard');
  assert.equal(merged.find((e) => e.key === 'musescore:102')?.title, 'Yiruma Practice');

  // Search matches BOTH custom title and original title.
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, state, 'yiruma').map((e) => e.key),
    ['musescore:102'],
  );
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, state, 'river flows').map((e) => e.key),
    ['musescore:102'],
  );

  // Favorites folder filter.
  const favState = setActiveFolder(state, 'favorites');
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, favState, '').map((e) => e.key),
    ['musescore:101'],
  );

  // Sort modes: newest, last-played, title-asc, title-desc.
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, setLibrarySortMode(state, 'newest'), '').map((e) => e.key),
    ['musescore:102', 'musescore:103', 'musescore:101'],
  );
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, setLibrarySortMode(state, 'last-played'), '').map((e) => e.key),
    ['musescore:101', 'musescore:103', 'musescore:102'],
  );
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, setLibrarySortMode(state, 'title-asc'), '').map((e) => e.key),
    ['musescore:101', 'musescore:103', 'musescore:102'],
  );
  assert.deepEqual(
    filterAndSortLibrarySongs(merged, setLibrarySortMode(state, 'title-desc'), '').map((e) => e.key),
    ['musescore:102', 'musescore:103', 'musescore:101'],
  );
});

test('mergeAndDeduplicateLibrarySongs deduplicates overlapping savedScores and sessionScores', async () => {
  const { createDefaultLibraryOrgState, mergeAndDeduplicateLibrarySongs } = await loadLibraryOrgModule();
  const state = createDefaultLibraryOrgState();

  const merged = mergeAndDeduplicateLibrarySongs({
    savedScores: [
      { scoreId: '4197961', title: 'Howl Saved', savedAt: '2026-10-15T04:02:28.053Z' },
      { scoreId: '6261339', title: 'Minuet in G Major', savedAt: '2026-10-16T04:02:28.053Z' },
    ],
    sessionScores: [
      makeFakeScore('musescore:4197961', 'Howl Session'),
      makeFakeScore('midi-1700000000', 'Uploaded Etude'),
    ],
    orgState: state,
  });

  assert.equal(merged.length, 3);
  const howl = merged.find((e) => e.key === 'musescore:4197961');
  assert.ok(howl);
  assert.equal(howl.score?.id, 'musescore:4197961');
  assert.equal(howl.saved?.scoreId, '4197961');
  assert.equal(merged.some((e) => e.key === 'musescore:6261339'), true);
  assert.equal(merged.some((e) => e.key === 'midi-1700000000'), true);
});

test('loadLibraryOrgState handles missing or corrupted localStorage gracefully', async () => {
  const { LIBRARY_ORG_STORAGE_KEY, loadLibraryOrgState, saveLibraryOrgState, createCustomFolder } =
    await loadLibraryOrgModule();

  // In Node without localStorage, returns clean default.
  const prevStorage = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    const nodeDefault = loadLibraryOrgState();
    assert.equal(nodeDefault.activeFolderId, 'all');
    assert.equal(nodeDefault.folders.length, 6);

    const store = new Map([[LIBRARY_ORG_STORAGE_KEY, '{corrupted json']]);
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    const recovered = loadLibraryOrgState();
    assert.equal(recovered.activeFolderId, 'all');
    assert.equal(recovered.folders.length, 6);

    const next = createCustomFolder(recovered, 'Sight Reading');
    saveLibraryOrgState(next);
    const reloaded = loadLibraryOrgState();
    assert.equal(reloaded.folders.some((f) => f.id === 'custom-sight-reading'), true);
  } finally {
    if (prevStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = prevStorage;
    }
  }
});
