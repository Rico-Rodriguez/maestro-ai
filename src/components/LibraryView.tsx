import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FileDown,
  FolderPlus,
  LayoutGrid,
  List,
  Music,
  Pencil,
  Play,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  computeFolderCounts,
  createCustomFolder,
  deleteCustomFolder,
  filterAndSortLibrarySongs,
  loadLibraryOrgState,
  mergeAndDeduplicateLibrarySongs,
  recordSongPlayed,
  renameCustomFolder,
  saveLibraryOrgState,
  setActiveFolder,
  setLibrarySortMode,
  setLibraryViewMode,
  setSongCustomTitle,
  setSongDifficulty,
  setSongFolder,
  toggleSongFavorite,
  type DifficultyTag,
  type LibraryOrgState,
  type LibrarySortMode,
  type MergedLibrarySong,
} from '../music/library-org';
import { readPracticeMidi } from '../music/midi-parser';
import {
  buildToddlerScore,
  getSongPreviewPitches,
  songArtUrl,
  TODDLER_SONGS,
} from '../music/toddler-songs';
import type { Score } from '../music/types';
import {
  loadPassportState,
  PASSPORT_CHARMS,
  type PassportState,
} from '../practice/passport';
import { renderScorePdf } from '../score-pdf.mjs';
import { getKeyStickerColor } from './note-colors';
import { MasteryRing, MelodyStars, PassportCharmIcon } from './PassportBadges';

export interface SavedMuseScore {
  scoreId: string;
  title: string;
  sourceUrl?: string;
  savedAt?: string;
}

export interface MuseScoreController {
  field: JSX.Element;
  scores: SavedMuseScore[];
  libraryStatus: 'checking' | 'off' | 'ready';
  busy: boolean;
  notice: string | null;
  openSaved: (scoreId: string) => Promise<void>;
  loadScore: (scoreId: string) => Promise<Score | null>;
  cutLabel: (songId: string) => string | null;
}

export interface LibraryViewProps {
  darkMode: boolean;
  museScore: MuseScoreController;
  sessionScores: Score[];
  activeScoreId: string | null;
  onOpenScore: (score: Score) => void;
  onLoadSample: () => Promise<void>;
  sampleLoading: boolean;
  sampleError: string | null;
}

const DIFFICULTY_OPTIONS: ReadonlyArray<{ value?: DifficultyTag; label: string }> = [
  { value: undefined, label: 'None' },
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

function pdfFileName(title: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim() || 'score';
  return `${cleaned}.pdf`;
}

function downloadPdf(score: Score, fallbackTitle?: string): void {
  const bytes = renderScorePdf(score);
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = pdfFileName(score.title || fallbackTitle || 'score');
  anchor.click();
  URL.revokeObjectURL(url);
}

function formatSavedDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function difficultyLabel(tag: DifficultyTag): string {
  if (tag === 'easy') return 'Easy';
  if (tag === 'medium') return 'Medium';
  return 'Hard';
}

function FavoriteStarIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-4 w-4"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

export default function LibraryView({
  darkMode,
  museScore,
  sessionScores,
  activeScoreId,
  onOpenScore,
  onLoadSample,
  sampleLoading,
  sampleError,
}: LibraryViewProps) {
  const [orgState, setOrgState] = useState<LibraryOrgState>(() => loadLibraryOrgState());
  const [searchQuery, setSearchQuery] = useState('');
  const [importOpenOverride, setImportOpenOverride] = useState<boolean | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState('');
  const [organizingKey, setOrganizingKey] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pdfBusyKey, setPdfBusyKey] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [failedArtIds, setFailedArtIds] = useState<Record<string, boolean>>({});
  const [passport, setPassport] = useState<PassportState>(() => loadPassportState());
  const [passportOpen, setPassportOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const refreshPassport = () => setPassport(loadPassportState());
    window.addEventListener('focus', refreshPassport);
    return () => window.removeEventListener('focus', refreshPassport);
  }, []);

  const earnedCharmCount = useMemo(
    () => PASSPORT_CHARMS.filter((charm) => passport.charms[charm.id] !== undefined).length,
    [passport.charms],
  );
  const litDaySet = useMemo(() => new Set(passport.litDays), [passport.litDays]);

  const commitOrgState = (updater: (prev: LibraryOrgState) => LibraryOrgState) => {
    setOrgState((prev) => {
      const next = updater(prev);
      saveLibraryOrgState(next);
      return next;
    });
  };

  const mergedSongs = useMemo(
    () =>
      mergeAndDeduplicateLibrarySongs({
        savedScores: museScore.scores,
        sessionScores,
        orgState,
      }),
    [museScore.scores, sessionScores, orgState],
  );

  const folderCounts = useMemo(
    () => computeFolderCounts(mergedSongs, orgState),
    [mergedSongs, orgState],
  );

  const visibleSongs = useMemo(
    () => filterAndSortLibrarySongs(mergedSongs, orgState, searchQuery),
    [mergedSongs, orgState, searchQuery],
  );

  const assignableFolders = useMemo(
    () => orgState.folders.filter((f) => f.id !== 'all' && f.id !== 'favorites'),
    [orgState.folders],
  );

  const folderNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const folder of orgState.folders) {
      map.set(folder.id, folder.name);
    }
    return map;
  }, [orgState.folders]);

  const activeFolderObj = orgState.folders.find((f) => f.id === orgState.activeFolderId);
  const importExpanded = importOpenOverride ?? mergedSongs.length === 0;

  const handleOpenMergedSong = (entry: MergedLibrarySong) => {
    commitOrgState((prev) => recordSongPlayed(prev, entry.key));
    if (entry.score) {
      onOpenScore(entry.score);
      return;
    }
    if (entry.saved) {
      void museScore.openSaved(entry.saved.scoreId);
    }
  };

  const handleExportPdf = async (entry: MergedLibrarySong) => {
    setPdfError(null);
    if (entry.score) {
      try {
        downloadPdf(entry.score, entry.title);
      } catch (err) {
        setPdfError(err instanceof Error ? err.message : 'Could not build that PDF');
      }
      return;
    }
    if (!entry.saved) return;

    setPdfBusyKey(entry.key);
    try {
      const loaded = await museScore.loadScore(entry.saved.scoreId);
      if (!loaded) {
        setPdfError(`Could not load "${entry.title}" for PDF export`);
        return;
      }
      downloadPdf(loaded, entry.title);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Could not build that PDF');
    } finally {
      setPdfBusyKey(null);
    }
  };

  const handleMidiFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const bytes = await file.arrayBuffer();
      const result = readPracticeMidi(bytes, file.name);
      if (!result.ok) {
        setUploadError(
          result.reason === 'empty'
            ? 'That MIDI file has no playable notes'
            : 'Choose a valid .mid or .midi file',
        );
        return;
      }
      commitOrgState((prev) => recordSongPlayed(prev, result.song.id));
      onOpenScore(result.song);
    } catch {
      setUploadError('Failed to read the selected file');
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void handleMidiFiles(e.dataTransfer.files);
  };

  const handleCreateFolderSubmit = () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    commitOrgState((prev) => {
      const next = createCustomFolder(prev, trimmed);
      const created = next.folders[next.folders.length - 1];
      return created ? setActiveFolder(next, created.id) : next;
    });
    setNewFolderName('');
    setCreatingFolder(false);
  };

  const handleRenameFolderSubmit = (folderId: string) => {
    const trimmed = renameFolderDraft.trim();
    if (!trimmed) return;
    commitOrgState((prev) => renameCustomFolder(prev, folderId, trimmed));
    setRenamingFolderId(null);
    setRenameFolderDraft('');
  };

  const openOrganizePanel = (entry: MergedLibrarySong) => {
    if (organizingKey === entry.key) {
      setOrganizingKey(null);
      return;
    }
    setOrganizingKey(entry.key);
    setTitleDraft(entry.title);
  };

  const cardSurface = darkMode
    ? 'bg-[#1f1a22] border-[#f3eaf0]/[0.08] text-[#f3eaf0]'
    : 'bg-[#fffdfb] border-[#2a1d22]/[0.08] text-[#2a1d22]';
  const secondaryText = darkMode ? 'text-[#b9a9b4]' : 'text-[#6b5560]';
  const mutedText = darkMode ? 'text-[#94838f]' : 'text-[#8a7680]';
  const hairlineBorder = darkMode ? 'border-[#f3eaf0]/[0.08]' : 'border-[#2a1d22]/[0.08]';
  const subtleBtn = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#f3eaf0] hover:bg-[#352d3c]'
    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#2a1d22] hover:bg-[#ede0da]';
  const primaryBtn = darkMode
    ? 'bg-[#f06595] text-[#17131a] hover:bg-[#f47aa4]'
    : 'bg-[#d6336c] text-white hover:bg-[#be2a5e]';
  const activeBorder = darkMode ? 'border-[#f06595]' : 'border-[#d6336c]';
  const accentText = darkMode ? 'text-[#f06595]' : 'text-[#d6336c]';
  const inputSurface = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#17131a] text-[#f3eaf0] placeholder:text-[#94838f] focus:border-[#f06595]/60'
    : 'border-[#2a1d22]/[0.08] bg-[#fbf5f1] text-[#2a1d22] placeholder:text-[#8a7680] focus:border-[#d6336c]/60';
  const errorText = darkMode ? 'text-[#e5484d]' : 'text-[#dc2626]';

  const difficultyBadgeClass = (tag: DifficultyTag): string => {
    if (tag === 'easy') {
      return darkMode
        ? 'bg-[#20382d] text-[#6ee7b7] border-[#6ee7b7]/20'
        : 'bg-[#ecfdf5] text-[#047857] border-[#047857]/20';
    }
    if (tag === 'medium') {
      return darkMode
        ? 'bg-[#362c1c] text-[#fcd34d] border-[#fcd34d]/20'
        : 'bg-[#fffbeb] text-[#b45309] border-[#b45309]/20';
    }
    return darkMode
      ? 'bg-[#382128] text-[#fda4af] border-[#fda4af]/20'
      : 'bg-[#fff1f2] text-[#be123c] border-[#be123c]/20';
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-8 py-2">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-[-0.01em]">Starter songs</h2>
            <p className={`mt-1 text-[13px] ${secondaryText}`}>
              White-key melodies for early practice
            </p>
          </div>

          <button
            type="button"
            onClick={() => setPassportOpen((prev) => !prev)}
            aria-expanded={passportOpen}
            className={`inline-flex h-10 items-center gap-2.5 rounded-[12px] border px-3.5 text-[13px] font-medium transition-colors duration-150 ${
              passportOpen ? primaryBtn + ' border-transparent' : subtleBtn
            }`}
          >
            <svg
              viewBox="0 0 24 24"
              className="h-4 w-4 shrink-0"
              fill={passportOpen ? 'currentColor' : '#f59e0b'}
              stroke={passportOpen ? 'currentColor' : '#d97706'}
              strokeWidth={1.6}
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polygon points="12 2.4 14.95 8.38 21.55 9.34 16.77 14 17.9 20.57 12 17.46 6.1 20.57 7.23 14 2.45 9.34 9.05 8.38 12 2.4" />
            </svg>
            <span className="font-semibold">My Passport</span>
            <span
              className={`font-mono text-xs tabular-nums ${
                passportOpen ? 'opacity-90' : secondaryText
              }`}
            >
              {earnedCharmCount}/8 charms · {passport.litDays.length}/7 days
            </span>
            {passportOpen ? (
              <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
            )}
          </button>
        </div>

        {passportOpen ? (
          <div className={`space-y-6 rounded-[20px] border p-5 ${cardSurface}`}>
            <div className="space-y-3">
              <div>
                <h3 className="text-base font-semibold">This Week at the Piano</h3>
                <p className={`mt-1 text-[13px] ${secondaryText}`}>
                  Each day you play lights a star in your sky. Missing a day never erases your stars.
                </p>
              </div>

              <div className="grid grid-cols-7 gap-2">
                {WEEKDAY_LABELS.map((dayLabel, dayIdx) => {
                  const lit = litDaySet.has(dayIdx);
                  return (
                    <div
                      key={dayLabel}
                      className={`flex flex-col items-center justify-center gap-1.5 rounded-[12px] border py-2.5 ${
                        lit
                          ? darkMode
                            ? 'border-[#f59e0b]/40 bg-[#f59e0b]/10'
                            : 'border-[#f59e0b]/40 bg-[#fffbeb]'
                          : darkMode
                            ? 'border-[#f3eaf0]/[0.08] bg-[#17131a]'
                            : 'border-[#2a1d22]/[0.08] bg-[#fbf5f1]'
                      }`}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        width={20}
                        height={20}
                        aria-hidden="true"
                      >
                        <polygon
                          points="12 2.4 14.95 8.38 21.55 9.34 16.77 14 17.9 20.57 12 17.46 6.1 20.57 7.23 14 2.45 9.34 9.05 8.38 12 2.4"
                          fill={lit ? '#f59e0b' : 'none'}
                          stroke={lit ? '#d97706' : darkMode ? '#52475a' : '#c9b9b0'}
                          strokeWidth={1.6}
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span
                        className={`text-[11px] font-medium ${
                          lit ? (darkMode ? 'text-[#fcd34d]' : 'text-[#b45309]') : mutedText
                        }`}
                      >
                        {dayLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className={`space-y-3 border-t pt-5 ${hairlineBorder}`}>
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold">Earned Charm Collection</h3>
                <span className={`font-mono text-xs tabular-nums ${mutedText}`}>
                  {earnedCharmCount}/8 collected
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {PASSPORT_CHARMS.map((charm) => {
                  const earned = passport.charms[charm.id] !== undefined;
                  return (
                    <div
                      key={charm.id}
                      className={`flex items-start gap-3 rounded-[14px] border p-3.5 ${
                        earned
                          ? darkMode
                            ? 'border-[#f3eaf0]/[0.16] bg-[#2a2430]'
                            : 'border-[#2a1d22]/[0.12] bg-[#fffdfb]'
                          : darkMode
                            ? 'border-[#f3eaf0]/[0.06] bg-[#17131a]'
                            : 'border-[#2a1d22]/[0.06] bg-[#fbf5f1]'
                      }`}
                    >
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border ${
                          earned
                            ? darkMode
                              ? 'border-[#f3eaf0]/[0.12] bg-[#1f1a22]'
                              : 'border-[#2a1d22]/[0.08] bg-[#fbf5f1]'
                            : darkMode
                              ? 'border-[#f3eaf0]/[0.06] bg-[#1f1a22]'
                              : 'border-[#2a1d22]/[0.06] bg-[#f6ebe6]'
                        }`}
                      >
                        <PassportCharmIcon
                          charmId={charm.id}
                          color={charm.color}
                          earned={earned}
                          size={22}
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold">{charm.name}</span>
                          <span
                            className={`shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10px] font-medium ${
                              earned
                                ? darkMode
                                  ? 'bg-[#20382d] text-[#6ee7b7]'
                                  : 'bg-[#ecfdf5] text-[#047857]'
                                : darkMode
                                  ? 'bg-[#2a2430] text-[#94838f]'
                                  : 'bg-[#f6ebe6] text-[#8a7680]'
                            }`}
                          >
                            {earned ? 'Earned' : 'Next'}
                          </span>
                        </div>
                        <p className={`mt-1 text-xs leading-snug ${secondaryText}`}>
                          {charm.description}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
          {TODDLER_SONGS.map((song) => {
            const isPlaying = activeScoreId === song.id;
            const previewPitches = getSongPreviewPitches(song, 6);
            const artFailed = Boolean(failedArtIds[song.id]);
            const mastery = passport.songMastery[song.id];
            return (
              <button
                key={song.id}
                type="button"
                onClick={() => onOpenScore(buildToddlerScore(song))}
                className={`group flex flex-col rounded-[20px] border p-3 text-left transition-colors duration-150 active:scale-[0.98] ${cardSurface} ${
                  isPlaying
                    ? activeBorder
                    : darkMode
                      ? 'hover:border-[#f3eaf0]/20'
                      : 'hover:border-[#2a1d22]/20'
                }`}
              >
                <div
                  className={`relative aspect-square w-full overflow-hidden rounded-[16px] ${
                    darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]'
                  }`}
                >
                  {!artFailed ? (
                    <img
                      src={songArtUrl(song)}
                      alt={song.title}
                      loading="lazy"
                      className="h-full w-full object-cover"
                      onError={() =>
                        setFailedArtIds((prev) => (prev[song.id] ? prev : { ...prev, [song.id]: true }))
                      }
                    />
                  ) : (
                    <div
                      className="flex h-full w-full items-center justify-center gap-2 px-4"
                      aria-hidden="true"
                    >
                      {previewPitches.map((pitch, idx) => (
                        <span
                          key={`${song.id}-fallback-${idx}`}
                          className="h-3.5 w-3.5 rounded-full"
                          style={{ backgroundColor: getKeyStickerColor(pitch).bg }}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-3 flex flex-1 flex-col justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold leading-snug">{song.title}</h3>
                    <div className="mt-2 flex items-center gap-1.5" aria-hidden="true">
                      {previewPitches.map((pitch, idx) => (
                        <span
                          key={`${song.id}-dot-${idx}`}
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: getKeyStickerColor(pitch).bg }}
                        />
                      ))}
                    </div>
                  </div>

                  {mastery || isPlaying ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {mastery ? (
                        <div className="flex items-center gap-2">
                          <MelodyStars stars={mastery.bestStars} size={13} darkMode={darkMode} />
                          <MasteryRing accuracyPct={mastery.bestAccuracy} darkMode={darkMode} size={22} />
                        </div>
                      ) : (
                        <span />
                      )}
                      {isPlaying ? (
                        <span className={`text-xs font-medium ${accentText}`}>Playing</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className={`space-y-5 border-t pt-6 ${hairlineBorder}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-xl font-semibold tracking-[-0.01em]">Your library</h2>
              <span className={`font-mono text-xs font-medium tabular-nums ${mutedText}`}>
                {mergedSongs.length} {mergedSongs.length === 1 ? 'song' : 'songs'}
              </span>
            </div>
            <p className={`mt-1 text-[13px] ${secondaryText}`}>
              Organize imported scores by folder, difficulty, and favorites
            </p>
          </div>

          <div className="flex items-center gap-3">
            <span className={`text-xs ${mutedText}`}>
              {museScore.libraryStatus === 'checking'
                ? 'Checking helper'
                : museScore.libraryStatus === 'off'
                  ? 'Helper offline'
                  : 'Helper connected'}
            </span>
            <button
              type="button"
              onClick={() => setImportOpenOverride(!importExpanded)}
              aria-expanded={importExpanded}
              className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-3.5 text-[13px] font-medium transition-colors duration-150 ${subtleBtn}`}
            >
              <Upload className="h-4 w-4" strokeWidth={1.5} />
              <span>Import song</span>
              {importExpanded ? (
                <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
          </div>
        </div>

        {importExpanded ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <section className={`lg:col-span-7 rounded-[20px] border p-5 ${cardSurface}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold">Open from MuseScore</h3>
                  <p className={`mt-1 text-[13px] ${secondaryText}`}>
                    Paste a score link or open the bundled sample piece
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void onLoadSample()}
                  disabled={sampleLoading}
                  className={`inline-flex h-10 items-center gap-2 rounded-[12px] px-4 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${primaryBtn}`}
                >
                  <Play className="h-4 w-4" strokeWidth={1.5} />
                  <span>{sampleLoading ? 'Loading sample...' : 'Merry-Go-Round of Life'}</span>
                </button>
              </div>

              {sampleError ? (
                <p className={`mt-3 text-xs font-medium ${errorText}`}>{sampleError}</p>
              ) : null}

              {museScore.notice ? (
                <p className={`mt-3 text-xs font-medium ${secondaryText}`}>{museScore.notice}</p>
              ) : null}

              {museScore.field}
            </section>

            <section className={`lg:col-span-5 rounded-[20px] border p-5 ${cardSurface}`}>
              <h3 className="text-base font-semibold">Upload MIDI</h3>
              <p className={`mt-1 text-[13px] ${secondaryText}`}>
                Open a local <span className="font-mono">.mid</span> or{' '}
                <span className="font-mono">.midi</span> file in your browser
              </p>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-[12px] border border-dashed px-4 py-6 text-center transition-colors duration-150 ${
                  dragging
                    ? darkMode
                      ? 'border-[#f06595] bg-[#f06595]/10'
                      : 'border-[#d6336c] bg-[#d6336c]/10'
                    : darkMode
                      ? 'border-[#f3eaf0]/[0.16] bg-[#17131a] hover:border-[#f3eaf0]/30'
                      : 'border-[#2a1d22]/[0.16] bg-[#fbf5f1] hover:border-[#2a1d22]/30'
                }`}
              >
                <Upload
                  className={`h-4 w-4 ${dragging ? accentText : secondaryText}`}
                  strokeWidth={1.5}
                />
                <p className="mt-2 text-[13px] font-medium">Drop a MIDI file or click to browse</p>
                <p className={`mt-1 text-xs ${mutedText}`}>
                  Parsed locally with hands and sustain preserved
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".mid,.midi,audio/midi,audio/x-midi"
                  className="hidden"
                  onChange={(e) => {
                    void handleMidiFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>

              {uploadError ? (
                <p className={`mt-3 text-xs font-medium ${errorText}`} role="alert">
                  {uploadError}
                </p>
              ) : null}
            </section>
          </div>
        ) : null}

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {orgState.folders.map((folder) => {
              const isActive = orgState.activeFolderId === folder.id;
              const count = folderCounts[folder.id] ?? 0;
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => {
                    commitOrgState((prev) => setActiveFolder(prev, folder.id));
                    setRenamingFolderId(null);
                  }}
                  className={`inline-flex h-9 items-center gap-2 rounded-[10px] border px-3 text-[13px] font-medium transition-colors duration-150 ${
                    isActive ? primaryBtn + ' border-transparent' : subtleBtn
                  }`}
                >
                  <span>{folder.name}</span>
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      isActive ? 'opacity-90' : mutedText
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}

            {!creatingFolder ? (
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder(true);
                  setRenamingFolderId(null);
                }}
                className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] font-medium transition-colors duration-150 ${subtleBtn}`}
              >
                <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>New folder</span>
              </button>
            ) : (
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  handleCreateFolderSubmit();
                }}
              >
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Folder name"
                  aria-label="New folder name"
                  autoFocus
                  className={`h-9 w-40 rounded-[10px] border px-2.5 text-[13px] focus:outline-none ${inputSurface}`}
                />
                <button
                  type="submit"
                  className={`inline-flex h-9 items-center rounded-[10px] px-3 text-[13px] font-medium ${primaryBtn}`}
                >
                  Add
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingFolder(false);
                    setNewFolderName('');
                  }}
                  className={`inline-flex h-9 items-center rounded-[10px] border px-2.5 text-[13px] font-medium ${subtleBtn}`}
                >
                  Cancel
                </button>
              </form>
            )}

            {activeFolderObj && !activeFolderObj.builtin ? (
              <div className="flex items-center gap-1.5 pl-1">
                {renamingFolderId === activeFolderObj.id ? (
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRenameFolderSubmit(activeFolderObj.id);
                    }}
                  >
                    <input
                      type="text"
                      value={renameFolderDraft}
                      onChange={(e) => setRenameFolderDraft(e.target.value)}
                      aria-label="Rename folder"
                      autoFocus
                      className={`h-9 w-36 rounded-[10px] border px-2.5 text-[13px] focus:outline-none ${inputSurface}`}
                    />
                    <button
                      type="submit"
                      className={`inline-flex h-9 items-center rounded-[10px] px-2.5 text-xs font-medium ${primaryBtn}`}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingFolderId(null)}
                      className={`inline-flex h-9 items-center rounded-[10px] border px-2.5 text-xs font-medium ${subtleBtn}`}
                    >
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingFolderId(activeFolderObj.id);
                        setRenameFolderDraft(activeFolderObj.name);
                      }}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium ${subtleBtn}`}
                      title="Rename selected folder"
                    >
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>Rename</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitOrgState((prev) => deleteCustomFolder(prev, activeFolderObj.id));
                        setRenamingFolderId(null);
                      }}
                      className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium ${subtleBtn}`}
                      title="Delete selected folder"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>Delete</span>
                    </button>
                  </>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
              <Search
                className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${mutedText}`}
                strokeWidth={1.5}
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by title"
                aria-label="Search library songs"
                className={`h-10 w-full rounded-[12px] border pl-9 pr-3 text-[13px] focus:outline-none ${
                  darkMode
                    ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0] placeholder:text-[#94838f] focus:border-[#f06595]/60'
                    : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22] placeholder:text-[#8a7680] focus:border-[#d6336c]/60'
                }`}
              />
            </div>

            <div className="flex items-center gap-2">
              <select
                value={orgState.sortMode}
                onChange={(e) =>
                  commitOrgState((prev) =>
                    setLibrarySortMode(prev, e.target.value as LibrarySortMode),
                  )
                }
                aria-label="Sort songs"
                className={`h-10 rounded-[12px] border px-3 text-[13px] font-medium focus:outline-none ${
                  darkMode
                    ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0]'
                    : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22]'
                }`}
              >
                <option value="newest">Newest</option>
                <option value="last-played">Last played</option>
                <option value="title-asc">Title A to Z</option>
                <option value="title-desc">Title Z to A</option>
              </select>

              <div
                className={`inline-flex h-10 items-center rounded-[12px] border p-1 ${
                  darkMode
                    ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22]'
                    : 'border-[#2a1d22]/[0.08] bg-[#fffdfb]'
                }`}
                role="group"
                aria-label="Library view mode"
              >
                <button
                  type="button"
                  onClick={() => commitOrgState((prev) => setLibraryViewMode(prev, 'grid'))}
                  aria-pressed={orgState.viewMode === 'grid'}
                  aria-label="Grid view"
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-[8px] transition-colors duration-150 ${
                    orgState.viewMode === 'grid' ? primaryBtn : secondaryText
                  }`}
                >
                  <LayoutGrid className="h-4 w-4" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => commitOrgState((prev) => setLibraryViewMode(prev, 'list'))}
                  aria-pressed={orgState.viewMode === 'list'}
                  aria-label="List view"
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-[8px] transition-colors duration-150 ${
                    orgState.viewMode === 'list' ? primaryBtn : secondaryText
                  }`}
                >
                  <List className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>
          </div>

          {pdfError ? (
            <p className={`text-xs font-medium ${errorText}`} role="alert">
              {pdfError}
            </p>
          ) : null}
        </div>

        {visibleSongs.length === 0 ? (
          <div className={`rounded-[16px] border p-8 text-center ${cardSurface}`}>
            <Music className={`mx-auto h-5 w-5 ${mutedText}`} strokeWidth={1.5} />
            <p className="mt-2 text-sm font-medium">
              {mergedSongs.length === 0
                ? museScore.libraryStatus === 'off'
                  ? 'No imported songs yet while helper is offline'
                  : 'No imported songs yet'
                : 'No songs match this folder or search'}
            </p>
            <p className={`mt-1 text-xs ${mutedText}`}>
              {mergedSongs.length === 0
                ? 'Paste a MuseScore link, open the bundled sample, or upload a MIDI file above'
                : 'Try switching to All or clearing the search filter'}
            </p>
          </div>
        ) : orgState.viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleSongs.map((entry) => {
              const isCurrent =
                (entry.score && entry.score.id === activeScoreId) ||
                (entry.saved && `musescore:${entry.saved.scoreId}` === activeScoreId);
              const isOrganizing = organizingKey === entry.key;
              const isPdfBusy = pdfBusyKey === entry.key;
              const cut = entry.score ? museScore.cutLabel(entry.score.id) : null;
              const savedDate = formatSavedDate(entry.saved?.savedAt);
              const folderLabel = folderNameMap.get(entry.folderId) ?? 'Unsorted';
              const mastery =
                (entry.score ? passport.songMastery[entry.score.id] : undefined) ??
                (entry.saved ? passport.songMastery[`musescore:${entry.saved.scoreId}`] : undefined) ??
                passport.songMastery[entry.key];

              return (
                <article
                  key={entry.key}
                  className={`flex flex-col justify-between rounded-[16px] border p-4 transition-colors duration-150 ${cardSurface} ${
                    isCurrent ? activeBorder : ''
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenMergedSong(entry)}
                        disabled={!entry.score && museScore.busy}
                        className="flex-1 text-left focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug hover:underline">
                          {entry.title}
                        </h3>
                      </button>

                      <button
                        type="button"
                        onClick={() => commitOrgState((prev) => toggleSongFavorite(prev, entry.key))}
                        aria-pressed={entry.favorite}
                        aria-label={entry.favorite ? 'Remove from favorites' : 'Add to favorites'}
                        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] transition-colors duration-150 ${
                          entry.favorite
                            ? accentText
                            : `${mutedText} hover:${darkMode ? 'text-[#f3eaf0]' : 'text-[#2a1d22]'}`
                        }`}
                      >
                        <FavoriteStarIcon filled={entry.favorite} />
                      </button>
                    </div>

                    {entry.title !== entry.originalTitle ? (
                      <p className={`mt-0.5 line-clamp-1 text-xs ${mutedText}`}>
                        {entry.originalTitle}
                      </p>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {isCurrent ? (
                        <span
                          className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${
                            darkMode
                              ? 'border-[#f06595]/30 bg-[#f06595]/10 text-[#f06595]'
                              : 'border-[#d6336c]/30 bg-[#d6336c]/10 text-[#d6336c]'
                          }`}
                        >
                          Open
                        </span>
                      ) : null}

                      <span
                        className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${hairlineBorder} ${secondaryText}`}
                      >
                        {folderLabel}
                      </span>

                      {entry.difficulty ? (
                        <span
                          className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${difficultyBadgeClass(
                            entry.difficulty,
                          )}`}
                        >
                          {difficultyLabel(entry.difficulty)}
                        </span>
                      ) : null}
                    </div>

                    {entry.score ? (
                      <p className={`mt-2 font-mono text-xs tabular-nums ${mutedText}`}>
                        {entry.score.keySignature} · {entry.score.timeSignature[0]}/
                        {entry.score.timeSignature[1]} · {entry.score.tempo} BPM ·{' '}
                        {entry.score.totalMeasures} bars
                      </p>
                    ) : entry.saved ? (
                      <p className={`mt-2 font-mono text-xs tabular-nums ${mutedText}`}>
                        #{entry.saved.scoreId}
                        {savedDate ? ` · ${savedDate}` : ''}
                      </p>
                    ) : null}

                    {cut ? <p className={`mt-1 text-xs ${mutedText}`}>{cut}</p> : null}

                    {mastery ? (
                      <div className="mt-2.5 flex items-center gap-2.5">
                        <MelodyStars stars={mastery.bestStars} size={14} darkMode={darkMode} />
                        <MasteryRing accuracyPct={mastery.bestAccuracy} darkMode={darkMode} size={24} />
                      </div>
                    ) : null}
                  </div>

                  {isOrganizing ? (
                    <div className={`mt-3 space-y-2.5 border-t pt-3 ${hairlineBorder}`}>
                      <div>
                        <label className={`block text-[11px] font-medium ${mutedText}`}>
                          Custom title
                        </label>
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitOrgState((prev) =>
                                  setSongCustomTitle(prev, entry.key, titleDraft),
                                );
                              }
                            }}
                            placeholder={entry.originalTitle}
                            aria-label="Custom song title"
                            className={`h-8 flex-1 rounded-[8px] border px-2.5 text-xs focus:outline-none ${inputSurface}`}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              commitOrgState((prev) =>
                                setSongCustomTitle(prev, entry.key, titleDraft),
                              )
                            }
                            className={`inline-flex h-8 items-center rounded-[8px] px-2.5 text-xs font-medium ${primaryBtn}`}
                          >
                            Save
                          </button>
                          {entry.title !== entry.originalTitle ? (
                            <button
                              type="button"
                              onClick={() => {
                                setTitleDraft(entry.originalTitle);
                                commitOrgState((prev) =>
                                  setSongCustomTitle(prev, entry.key, undefined),
                                );
                              }}
                              className={`inline-flex h-8 items-center rounded-[8px] border px-2 text-xs font-medium ${subtleBtn}`}
                            >
                              Reset
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <div>
                        <label className={`block text-[11px] font-medium ${mutedText}`}>
                          Folder
                        </label>
                        <select
                          value={entry.folderId}
                          onChange={(e) =>
                            commitOrgState((prev) =>
                              setSongFolder(prev, entry.key, e.target.value),
                            )
                          }
                          aria-label="Song folder"
                          className={`mt-1 h-8 w-full rounded-[8px] border px-2 text-xs focus:outline-none ${inputSurface}`}
                        >
                          {assignableFolders.map((folder) => (
                            <option key={folder.id} value={folder.id}>
                              {folder.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <span className={`block text-[11px] font-medium ${mutedText}`}>
                          Difficulty
                        </span>
                        <div className="mt-1 flex items-center gap-1.5">
                          {DIFFICULTY_OPTIONS.map((opt) => {
                            const selected = entry.difficulty === opt.value;
                            return (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() =>
                                  commitOrgState((prev) =>
                                    setSongDifficulty(prev, entry.key, opt.value),
                                  )
                                }
                                className={`inline-flex h-7 flex-1 items-center justify-center rounded-[8px] border px-2 text-xs font-medium transition-colors duration-150 ${
                                  selected ? primaryBtn + ' border-transparent' : subtleBtn
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!entry.score && museScore.busy}
                      onClick={() => handleOpenMergedSong(entry)}
                      className={`inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-[12px] px-3 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${primaryBtn}`}
                    >
                      <Play className="h-4 w-4" strokeWidth={1.5} />
                      <span>Practice</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => openOrganizePanel(entry)}
                      aria-expanded={isOrganizing}
                      className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-[12px] border px-3 text-[13px] font-medium transition-colors duration-150 ${subtleBtn}`}
                      title="Organize song"
                    >
                      <SlidersHorizontal className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                      <span>Organize</span>
                    </button>

                    <button
                      type="button"
                      disabled={isPdfBusy}
                      onClick={() => void handleExportPdf(entry)}
                      className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-[12px] border px-3 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${subtleBtn}`}
                      title="Export sheet music PDF"
                    >
                      <FileDown className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                      <span>{isPdfBusy ? '...' : 'PDF'}</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className={`divide-y rounded-[16px] border ${cardSurface} ${hairlineBorder}`}>
            {visibleSongs.map((entry) => {
              const isCurrent =
                (entry.score && entry.score.id === activeScoreId) ||
                (entry.saved && `musescore:${entry.saved.scoreId}` === activeScoreId);
              const isOrganizing = organizingKey === entry.key;
              const isPdfBusy = pdfBusyKey === entry.key;
              const savedDate = formatSavedDate(entry.saved?.savedAt);
              const folderLabel = folderNameMap.get(entry.folderId) ?? 'Unsorted';
              const mastery =
                (entry.score ? passport.songMastery[entry.score.id] : undefined) ??
                (entry.saved ? passport.songMastery[`musescore:${entry.saved.scoreId}`] : undefined) ??
                passport.songMastery[entry.key];

              return (
                <div key={entry.key} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-[200px] flex-1 items-center gap-3">
                      <button
                        type="button"
                        onClick={() => commitOrgState((prev) => toggleSongFavorite(prev, entry.key))}
                        aria-pressed={entry.favorite}
                        aria-label={entry.favorite ? 'Remove from favorites' : 'Add to favorites'}
                        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] transition-colors duration-150 ${
                          entry.favorite ? accentText : mutedText
                        }`}
                      >
                        <FavoriteStarIcon filled={entry.favorite} />
                      </button>

                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => handleOpenMergedSong(entry)}
                          disabled={!entry.score && museScore.busy}
                          className="block max-w-full truncate text-left text-[15px] font-semibold hover:underline disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {entry.title}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${hairlineBorder} ${secondaryText}`}
                          >
                            {folderLabel}
                          </span>
                          {entry.difficulty ? (
                            <span
                              className={`rounded-[6px] border px-2 py-0.5 text-[11px] font-medium ${difficultyBadgeClass(
                                entry.difficulty,
                              )}`}
                            >
                              {difficultyLabel(entry.difficulty)}
                            </span>
                          ) : null}
                          {isCurrent ? (
                            <span className={`text-xs font-medium ${accentText}`}>Open</span>
                          ) : null}
                          {entry.score ? (
                            <span className={`font-mono text-xs tabular-nums ${mutedText}`}>
                              {entry.score.keySignature} · {entry.score.tempo} BPM ·{' '}
                              {entry.score.totalMeasures} bars
                            </span>
                          ) : entry.saved ? (
                            <span className={`font-mono text-xs tabular-nums ${mutedText}`}>
                              #{entry.saved.scoreId}
                              {savedDate ? ` · ${savedDate}` : ''}
                            </span>
                          ) : null}
                          {mastery ? (
                            <span className="inline-flex items-center gap-2">
                              <MelodyStars stars={mastery.bestStars} size={13} darkMode={darkMode} />
                              <MasteryRing accuracyPct={mastery.bestAccuracy} darkMode={darkMode} size={22} />
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!entry.score && museScore.busy}
                        onClick={() => handleOpenMergedSong(entry)}
                        className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${primaryBtn}`}
                      >
                        <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Practice</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openOrganizePanel(entry)}
                        aria-expanded={isOrganizing}
                        className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium transition-colors duration-150 ${subtleBtn}`}
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Organize</span>
                      </button>
                      <button
                        type="button"
                        disabled={isPdfBusy}
                        onClick={() => void handleExportPdf(entry)}
                        className={`inline-flex h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${subtleBtn}`}
                      >
                        <FileDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>{isPdfBusy ? '...' : 'PDF'}</span>
                      </button>
                    </div>
                  </div>

                  {isOrganizing ? (
                    <div className={`mt-3 grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-3 ${hairlineBorder}`}>
                      <div>
                        <label className={`block text-[11px] font-medium ${mutedText}`}>
                          Custom title
                        </label>
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="text"
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            placeholder={entry.originalTitle}
                            aria-label="Custom song title"
                            className={`h-8 flex-1 rounded-[8px] border px-2.5 text-xs focus:outline-none ${inputSurface}`}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              commitOrgState((prev) =>
                                setSongCustomTitle(prev, entry.key, titleDraft),
                              )
                            }
                            className={`inline-flex h-8 items-center rounded-[8px] px-2.5 text-xs font-medium ${primaryBtn}`}
                          >
                            Save
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className={`block text-[11px] font-medium ${mutedText}`}>
                          Folder
                        </label>
                        <select
                          value={entry.folderId}
                          onChange={(e) =>
                            commitOrgState((prev) =>
                              setSongFolder(prev, entry.key, e.target.value),
                            )
                          }
                          aria-label="Song folder"
                          className={`mt-1 h-8 w-full rounded-[8px] border px-2 text-xs focus:outline-none ${inputSurface}`}
                        >
                          {assignableFolders.map((folder) => (
                            <option key={folder.id} value={folder.id}>
                              {folder.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <span className={`block text-[11px] font-medium ${mutedText}`}>
                          Difficulty
                        </span>
                        <div className="mt-1 flex items-center gap-1.5">
                          {DIFFICULTY_OPTIONS.map((opt) => {
                            const selected = entry.difficulty === opt.value;
                            return (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() =>
                                  commitOrgState((prev) =>
                                    setSongDifficulty(prev, entry.key, opt.value),
                                  )
                                }
                                className={`inline-flex h-8 flex-1 items-center justify-center rounded-[8px] border px-2 text-xs font-medium transition-colors duration-150 ${
                                  selected ? primaryBtn + ' border-transparent' : subtleBtn
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
