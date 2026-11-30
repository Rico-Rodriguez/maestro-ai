import type { Score } from './types';

export const LIBRARY_ORG_STORAGE_KEY = 'maestro:library-org:v1';

export type DifficultyTag = 'easy' | 'medium' | 'hard';
export type LibrarySortMode = 'newest' | 'last-played' | 'title-asc' | 'title-desc';
export type LibraryViewMode = 'grid' | 'list';

export type LibraryFolder = {
  id: string;
  name: string;
  builtin?: boolean;
};

export type SongOrgMeta = {
  folderId?: string;
  favorite?: boolean;
  difficulty?: DifficultyTag;
  customTitle?: string;
  lastPlayedAt?: number;
  importedAt?: number;
};

export type LibraryOrgState = {
  activeFolderId: string;
  sortMode: LibrarySortMode;
  viewMode: LibraryViewMode;
  folders: LibraryFolder[];
  songs: Record<string, SongOrgMeta>;
};

export type SavedScoreEntry = {
  scoreId: string;
  title: string;
  sourceUrl?: string;
  savedAt?: string;
};

export type MergedLibrarySong = {
  key: string;
  title: string;
  originalTitle: string;
  score?: Score;
  saved?: SavedScoreEntry;
  meta: SongOrgMeta;
  folderId: string;
  favorite: boolean;
  difficulty?: DifficultyTag;
  lastPlayedAt?: number;
  importedAt: number;
  orderIndex: number;
};

export const BUILTIN_LIBRARY_FOLDERS: readonly LibraryFolder[] = [
  { id: 'all', name: 'All', builtin: true },
  { id: 'favorites', name: 'Favorites', builtin: true },
  { id: 'kids-easy', name: 'Kids & Easy', builtin: true },
  { id: 'movies-anime', name: 'Movies & Anime', builtin: true },
  { id: 'classical', name: 'Classical', builtin: true },
  { id: 'unsorted', name: 'Unsorted', builtin: true },
] as const;

const BUILTIN_FOLDER_IDS = new Set(BUILTIN_LIBRARY_FOLDERS.map((f) => f.id));
const VIRTUAL_FOLDER_IDS = new Set(['all', 'favorites']);
const VALID_SORT_MODES = new Set<LibrarySortMode>(['newest', 'last-played', 'title-asc', 'title-desc']);
const VALID_VIEW_MODES = new Set<LibraryViewMode>(['grid', 'list']);
const VALID_DIFFICULTIES = new Set<DifficultyTag>(['easy', 'medium', 'hard']);

export function createDefaultLibraryOrgState(): LibraryOrgState {
  return {
    activeFolderId: 'all',
    sortMode: 'newest',
    viewMode: 'grid',
    folders: BUILTIN_LIBRARY_FOLDERS.map((f) => ({ ...f })),
    songs: {},
  };
}

function sanitizeSongMeta(raw: unknown): SongOrgMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const meta: SongOrgMeta = {};
  if (typeof obj.folderId === 'string' && obj.folderId.trim()) {
    meta.folderId = obj.folderId.trim();
  }
  if (obj.favorite === true) {
    meta.favorite = true;
  }
  if (typeof obj.difficulty === 'string' && VALID_DIFFICULTIES.has(obj.difficulty as DifficultyTag)) {
    meta.difficulty = obj.difficulty as DifficultyTag;
  }
  if (typeof obj.customTitle === 'string' && obj.customTitle.trim()) {
    meta.customTitle = obj.customTitle.trim();
  }
  if (typeof obj.lastPlayedAt === 'number' && Number.isFinite(obj.lastPlayedAt)) {
    meta.lastPlayedAt = obj.lastPlayedAt;
  }
  if (typeof obj.importedAt === 'number' && Number.isFinite(obj.importedAt)) {
    meta.importedAt = obj.importedAt;
  }
  return meta;
}

function sanitizeLibraryOrgState(raw: unknown): LibraryOrgState {
  const defaults = createDefaultLibraryOrgState();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;

  const customFolders: LibraryFolder[] = [];
  const seenIds = new Set(BUILTIN_FOLDER_IDS);
  if (Array.isArray(obj.folders)) {
    for (const item of obj.folders) {
      if (!item || typeof item !== 'object') continue;
      const folder = item as Record<string, unknown>;
      const id = typeof folder.id === 'string' ? folder.id.trim() : '';
      const name = typeof folder.name === 'string' ? folder.name.trim() : '';
      if (!id || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      customFolders.push({ id, name });
    }
  }

  const folders = [...defaults.folders, ...customFolders];
  const validFolderIds = new Set(folders.map((f) => f.id));

  const activeFolderId =
    typeof obj.activeFolderId === 'string' && validFolderIds.has(obj.activeFolderId)
      ? obj.activeFolderId
      : 'all';

  const sortMode =
    typeof obj.sortMode === 'string' && VALID_SORT_MODES.has(obj.sortMode as LibrarySortMode)
      ? (obj.sortMode as LibrarySortMode)
      : 'newest';

  const viewMode =
    typeof obj.viewMode === 'string' && VALID_VIEW_MODES.has(obj.viewMode as LibraryViewMode)
      ? (obj.viewMode as LibraryViewMode)
      : 'grid';

  const songs: Record<string, SongOrgMeta> = {};
  if (obj.songs && typeof obj.songs === 'object') {
    for (const [key, value] of Object.entries(obj.songs as Record<string, unknown>)) {
      if (!key) continue;
      const clean = sanitizeSongMeta(value);
      if (!clean) continue;
      if (clean.folderId && (!validFolderIds.has(clean.folderId) || VIRTUAL_FOLDER_IDS.has(clean.folderId))) {
        clean.folderId = 'unsorted';
      }
      songs[key] = clean;
    }
  }

  return { activeFolderId, sortMode, viewMode, folders, songs };
}

export function loadLibraryOrgState(): LibraryOrgState {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return createDefaultLibraryOrgState();
    }
    const raw = globalThis.localStorage.getItem(LIBRARY_ORG_STORAGE_KEY);
    if (!raw) return createDefaultLibraryOrgState();
    return sanitizeLibraryOrgState(JSON.parse(raw));
  } catch {
    return createDefaultLibraryOrgState();
  }
}

export function saveLibraryOrgState(state: LibraryOrgState): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return;
    globalThis.localStorage.setItem(LIBRARY_ORG_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function folderSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'folder';
}

export function createCustomFolder(state: LibraryOrgState, name: string): LibraryOrgState {
  const trimmed = name.trim();
  if (!trimmed) return state;

  const existingIds = new Set(state.folders.map((f) => f.id));
  const base = `custom-${folderSlug(trimmed)}`;
  let id = base;
  let suffix = 2;
  while (existingIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return {
    ...state,
    folders: [...state.folders, { id, name: trimmed }],
  };
}

export function renameCustomFolder(
  state: LibraryOrgState,
  folderId: string,
  newName: string,
): LibraryOrgState {
  const trimmed = newName.trim();
  if (!trimmed || BUILTIN_FOLDER_IDS.has(folderId)) return state;

  const target = state.folders.find((f) => f.id === folderId);
  if (!target || target.builtin) return state;

  return {
    ...state,
    folders: state.folders.map((f) => (f.id === folderId ? { ...f, name: trimmed } : f)),
  };
}

export function deleteCustomFolder(state: LibraryOrgState, folderId: string): LibraryOrgState {
  if (BUILTIN_FOLDER_IDS.has(folderId)) return state;

  const target = state.folders.find((f) => f.id === folderId);
  if (!target || target.builtin) return state;

  const nextSongs: Record<string, SongOrgMeta> = {};
  for (const [key, meta] of Object.entries(state.songs)) {
    if (meta.folderId === folderId) {
      nextSongs[key] = { ...meta, folderId: 'unsorted' };
    } else {
      nextSongs[key] = meta;
    }
  }

  return {
    ...state,
    activeFolderId: state.activeFolderId === folderId ? 'all' : state.activeFolderId,
    folders: state.folders.filter((f) => f.id !== folderId),
    songs: nextSongs,
  };
}

export function setActiveFolder(state: LibraryOrgState, folderId: string): LibraryOrgState {
  if (!state.folders.some((f) => f.id === folderId)) return state;
  if (state.activeFolderId === folderId) return state;
  return { ...state, activeFolderId: folderId };
}

export function setLibrarySortMode(state: LibraryOrgState, sortMode: LibrarySortMode): LibraryOrgState {
  if (state.sortMode === sortMode) return state;
  return { ...state, sortMode };
}

export function setLibraryViewMode(state: LibraryOrgState, viewMode: LibraryViewMode): LibraryOrgState {
  if (state.viewMode === viewMode) return state;
  return { ...state, viewMode };
}

export function toggleSongFavorite(state: LibraryOrgState, songKey: string): LibraryOrgState {
  if (!songKey) return state;
  const prev = state.songs[songKey] ?? {};
  const nextFavorite = !prev.favorite;
  const nextMeta: SongOrgMeta = { ...prev };
  if (nextFavorite) {
    nextMeta.favorite = true;
  } else {
    delete nextMeta.favorite;
  }
  return {
    ...state,
    songs: { ...state.songs, [songKey]: nextMeta },
  };
}

export function setSongFolder(
  state: LibraryOrgState,
  songKey: string,
  folderId: string,
): LibraryOrgState {
  if (!songKey || VIRTUAL_FOLDER_IDS.has(folderId)) return state;
  const validFolder = state.folders.some((f) => f.id === folderId);
  if (!validFolder) return state;

  const prev = state.songs[songKey] ?? {};
  return {
    ...state,
    songs: {
      ...state.songs,
      [songKey]: { ...prev, folderId },
    },
  };
}

export function setSongDifficulty(
  state: LibraryOrgState,
  songKey: string,
  difficulty?: DifficultyTag,
): LibraryOrgState {
  if (!songKey) return state;
  const prev = state.songs[songKey] ?? {};
  const nextMeta: SongOrgMeta = { ...prev };
  if (difficulty && VALID_DIFFICULTIES.has(difficulty)) {
    nextMeta.difficulty = difficulty;
  } else {
    delete nextMeta.difficulty;
  }
  return {
    ...state,
    songs: { ...state.songs, [songKey]: nextMeta },
  };
}

export function setSongCustomTitle(
  state: LibraryOrgState,
  songKey: string,
  customTitle?: string,
): LibraryOrgState {
  if (!songKey) return state;
  const prev = state.songs[songKey] ?? {};
  const trimmed = customTitle?.trim() ?? '';
  const nextMeta: SongOrgMeta = { ...prev };
  if (trimmed) {
    nextMeta.customTitle = trimmed;
  } else {
    delete nextMeta.customTitle;
  }
  return {
    ...state,
    songs: { ...state.songs, [songKey]: nextMeta },
  };
}

export function recordSongPlayed(
  state: LibraryOrgState,
  songKey: string,
  timestamp = Date.now(),
): LibraryOrgState {
  if (!songKey || !Number.isFinite(timestamp)) return state;
  const prev = state.songs[songKey] ?? {};
  return {
    ...state,
    songs: {
      ...state.songs,
      [songKey]: { ...prev, lastPlayedAt: timestamp },
    },
  };
}

function canonicalSongKeyForSaved(scoreId: string): string {
  return scoreId.startsWith('musescore:') ? scoreId : `musescore:${scoreId}`;
}

function canonicalSongKeyForScore(
  scoreId: string,
  savedScoreIds: ReadonlySet<string>,
): string {
  if (scoreId.startsWith('musescore:')) return scoreId;
  if (savedScoreIds.has(scoreId) || /^\d+$/.test(scoreId)) {
    return `musescore:${scoreId}`;
  }
  return scoreId;
}

function parseScoreImportedAt(
  meta: SongOrgMeta,
  saved?: SavedScoreEntry,
  score?: Score,
): number {
  if (typeof meta.importedAt === 'number' && Number.isFinite(meta.importedAt)) {
    return meta.importedAt;
  }
  if (saved?.savedAt) {
    const parsed = Date.parse(saved.savedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (score?.id.startsWith('midi-')) {
    const ts = Number(score.id.slice(5));
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

export function mergeAndDeduplicateLibrarySongs({
  savedScores,
  sessionScores,
  orgState,
}: {
  savedScores: readonly SavedScoreEntry[];
  sessionScores: readonly Score[];
  orgState: LibraryOrgState;
}): MergedLibrarySong[] {
  const savedScoreIds = new Set(savedScores.map((row) => row.scoreId));
  const assignableFolderIds = new Set(
    orgState.folders.filter((f) => !VIRTUAL_FOLDER_IDS.has(f.id)).map((f) => f.id),
  );

  const buckets = new Map<string, { score?: Score; saved?: SavedScoreEntry; orderIndex: number }>();
  let nextOrder = 0;

  for (const score of sessionScores) {
    const key = canonicalSongKeyForScore(score.id, savedScoreIds);
    const existing = buckets.get(key);
    if (existing) {
      if (!existing.score) existing.score = score;
    } else {
      buckets.set(key, { score, orderIndex: nextOrder });
      nextOrder += 1;
    }
  }

  for (const saved of savedScores) {
    const key = canonicalSongKeyForSaved(saved.scoreId);
    const existing = buckets.get(key);
    if (existing) {
      if (!existing.saved) existing.saved = saved;
    } else {
      buckets.set(key, { saved, orderIndex: nextOrder });
      nextOrder += 1;
    }
  }

  const merged: MergedLibrarySong[] = [];
  for (const [key, item] of buckets) {
    const meta =
      orgState.songs[key] ??
      (item.saved ? orgState.songs[item.saved.scoreId] : undefined) ??
      (item.score ? orgState.songs[item.score.id] : undefined) ??
      {};
    const originalTitle = item.score?.title || item.saved?.title || 'Untitled score';
    const customTitle = meta.customTitle?.trim();
    const title = customTitle || originalTitle;
    const folderId =
      meta.folderId && assignableFolderIds.has(meta.folderId) ? meta.folderId : 'unsorted';

    merged.push({
      key,
      title,
      originalTitle,
      score: item.score,
      saved: item.saved,
      meta,
      folderId,
      favorite: Boolean(meta.favorite),
      difficulty: meta.difficulty,
      lastPlayedAt: meta.lastPlayedAt,
      importedAt: parseScoreImportedAt(meta, item.saved, item.score),
      orderIndex: item.orderIndex,
    });
  }

  return merged;
}

export function computeFolderCounts(
  entries: readonly MergedLibrarySong[],
  orgState: LibraryOrgState,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const folder of orgState.folders) {
    counts[folder.id] = 0;
  }
  counts.all = entries.length;

  for (const entry of entries) {
    if (entry.favorite) {
      counts.favorites = (counts.favorites ?? 0) + 1;
    }
    const targetFolder = Object.prototype.hasOwnProperty.call(counts, entry.folderId)
      ? entry.folderId
      : 'unsorted';
    if (!VIRTUAL_FOLDER_IDS.has(targetFolder)) {
      counts[targetFolder] = (counts[targetFolder] ?? 0) + 1;
    }
  }

  return counts;
}

export function filterAndSortLibrarySongs(
  entries: readonly MergedLibrarySong[],
  orgState: LibraryOrgState,
  searchQuery: string,
): MergedLibrarySong[] {
  const query = searchQuery.trim().toLowerCase();
  const activeFolder = orgState.activeFolderId;

  const filtered = entries.filter((entry) => {
    if (activeFolder === 'favorites') {
      if (!entry.favorite) return false;
    } else if (activeFolder !== 'all') {
      if (entry.folderId !== activeFolder) return false;
    }

    if (!query) return true;
    return (
      entry.title.toLowerCase().includes(query) ||
      entry.originalTitle.toLowerCase().includes(query)
    );
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (orgState.sortMode) {
      case 'last-played': {
        const aPlayed = a.lastPlayedAt ?? -Infinity;
        const bPlayed = b.lastPlayedAt ?? -Infinity;
        if (bPlayed !== aPlayed) return bPlayed - aPlayed;
        if (b.importedAt !== a.importedAt) return b.importedAt - a.importedAt;
        return a.orderIndex - b.orderIndex;
      }
      case 'title-asc': {
        const cmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
        return cmp !== 0 ? cmp : a.orderIndex - b.orderIndex;
      }
      case 'title-desc': {
        const cmp = b.title.localeCompare(a.title, undefined, { sensitivity: 'base' });
        return cmp !== 0 ? cmp : a.orderIndex - b.orderIndex;
      }
      case 'newest':
      default: {
        if (b.importedAt !== a.importedAt) return b.importedAt - a.importedAt;
        return a.orderIndex - b.orderIndex;
      }
    }
  });

  return sorted;
}
