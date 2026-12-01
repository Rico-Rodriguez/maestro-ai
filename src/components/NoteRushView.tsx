import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Keyboard,
  Mic,
  MicOff,
  Palette,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Target,
  Timer,
  Zap,
} from 'lucide-react';
import { pianoEngine, type AudioEngineStatus } from '../audio/piano-engine';
import { attachKeyboardInput } from '../input/keyboard-adapter';
import type { MidiInputController } from '../input/midi-adapter';
import type {
  MicPitchReading,
  MidiDeviceInfo,
  NoteInput,
} from '../input/types';
import { midiToPitchName } from '../music/pitch';
import type { Hand } from '../music/types';
import {
  NOTE_RUSH_LEVELS,
  buildCustomNoteRushLevel,
  buildTrickyDrillLevel,
  computeNoteRushSummary,
  createNoteRushState,
  formatRushTime,
  loadNoteRushRecords,
  recordNoteRushResult,
  reduceNoteRushNoteOn,
  saveNoteRushRecords,
  type NoteRushClef,
  type NoteRushCustomConfig,
  type NoteRushLevel,
  type NoteRushRecord,
  type NoteRushState,
} from '../practice/note-rush';
import { milestoneForStreak, multiplierForStreak } from '../practice/groove';
import NoteRushStaff from './NoteRushStaff';
import PianoKeyboard from './PianoKeyboard';
import { getKeyStickerColor } from './note-colors';
import { buildPianoLayout, computePianoRange } from './piano-geometry';

export interface NoteRushViewProps {
  darkMode: boolean;
  viewActive: boolean;
  midiController: MidiInputController;
  midiDevices: MidiDeviceInfo[];
  muteLocalForMidi: boolean;
  micActive: boolean;
  micPitch: MicPitchReading | null;
  audioStatus: AudioEngineStatus;
  registerNoteHandler: (handler: ((event: NoteInput) => void) | null) => void;
  registerMicGate: (gate: (() => boolean) | null) => void;
  onToggleMic: () => void;
  onOpenSettings: () => void;
}

const CELEBRATION_ARPEGGIO = [72, 76, 79, 84] as const;
const EMPTY_PLAYBACK_PITCHES = new Map<number, Hand>();
const WHITE_PCS = new Set([0, 2, 4, 5, 7, 9, 11]);
const CUSTOM_COUNTS = [10, 15, 20, 30] as const;

function buildWhiteOptions(minMidi: number, maxMidi: number): { midi: number; label: string }[] {
  const out: { midi: number; label: string }[] = [];
  for (let m = minMidi; m <= maxMidi; m += 1) {
    if (WHITE_PCS.has(((m % 12) + 12) % 12)) {
      out.push({ midi: m, label: midiToPitchName(m, false) });
    }
  }
  return out;
}

const LOW_NOTE_OPTIONS = buildWhiteOptions(36, 72);
const HIGH_NOTE_OPTIONS = buildWhiteOptions(60, 84);

function clefBadgeLabel(clef: NoteRushClef): string {
  if (clef === 'bass') return 'Bass';
  if (clef === 'grand') return 'Grand';
  return 'Treble';
}

function levelSpanLabel(level: NoteRushLevel): string {
  if (level.notes.length === 0) return '';
  let minCard = level.notes[0];
  let maxCard = level.notes[0];
  for (const note of level.notes) {
    if (note.midi < minCard.midi) minCard = note;
    if (note.midi > maxCard.midi) maxCard = note;
  }
  const lo = midiToPitchName(minCard.midi, minCard.preferFlats);
  const hi = midiToPitchName(maxCard.midi, maxCard.preferFlats);
  return lo === hi ? lo : `${lo} to ${hi}`;
}

function defaultKeyboardShiftForLevel(level: NoteRushLevel): number {
  if (level.notes.length === 0) return 0;
  let minMidi = level.notes[0].midi;
  let maxMidi = level.notes[0].midi;
  for (const n of level.notes) {
    if (n.midi < minMidi) minMidi = n.midi;
    if (n.midi > maxMidi) maxMidi = n.midi;
  }
  const mid = (minMidi + maxMidi) / 2;
  return Math.max(-2, Math.min(2, Math.round((mid - 63) / 12)));
}

export default function NoteRushView({
  darkMode,
  viewActive,
  midiController,
  midiDevices,
  muteLocalForMidi,
  micActive,
  micPitch,
  audioStatus,
  registerNoteHandler,
  registerMicGate,
  onToggleMic,
  onOpenSettings,
}: NoteRushViewProps) {
  const [records, setRecords] = useState<Record<string, NoteRushRecord>>(() =>
    loadNoteRushRecords(),
  );
  const [selectedLevel, setSelectedLevel] = useState<NoteRushLevel | null>(null);
  const [rushState, setRushState] = useState<NoteRushState | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [isNewBest, setIsNewBest] = useState(false);

  const [showLandmarks, setShowLandmarks] = useState(true);
  const [colorNotes, setColorNotes] = useState(true);
  const [showTimer, setShowTimer] = useState(true);
  const [showKeyboard, setShowKeyboard] = useState(() => midiDevices.length === 0 && !micActive);

  const [customExpanded, setCustomExpanded] = useState(false);
  const [customConfig, setCustomConfig] = useState<NoteRushCustomConfig>({
    clef: 'treble',
    minMidi: 60,
    maxMidi: 72,
    includeAccidentals: false,
    cardCount: 15,
  });

  const [userPressedNotes, setUserPressedNotes] = useState<Set<number>>(() => new Set());
  const [wiggleToken, setWiggleToken] = useState(0);
  const [kbdOctaveShift, setKbdOctaveShift] = useState(0);

  const rushStateRef = useRef<NoteRushState | null>(rushState);
  rushStateRef.current = rushState;
  const kbdOctaveShiftRef = useRef(kbdOctaveShift);
  kbdOctaveShiftRef.current = kbdOctaveShift;
  const muteLocalRef = useRef(muteLocalForMidi);
  muteLocalRef.current = muteLocalForMidi;
  const recordedCompletionRef = useRef(false);
  const celebrationTimersRef = useRef<number[]>([]);

  const clearCelebrationTimers = useCallback(() => {
    for (const id of celebrationTimersRef.current) {
      window.clearTimeout(id);
    }
    celebrationTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearCelebrationTimers();
    };
  }, [clearCelebrationTimers]);

  const startLevel = useCallback(
    (level: NoteRushLevel) => {
      clearCelebrationTimers();
      void pianoEngine.unlockFromGesture();
      const next = createNoteRushState(level, performance.now());
      recordedCompletionRef.current = false;
      rushStateRef.current = next;
      setSelectedLevel(level);
      setRushState(next);
      setLiveElapsedMs(0);
      setIsNewBest(false);
      setUserPressedNotes(new Set());
      setKbdOctaveShift(defaultKeyboardShiftForLevel(level));
    },
    [clearCelebrationTimers],
  );

  const handleRestart = useCallback(() => {
    if (!selectedLevel) return;
    startLevel(selectedLevel);
  }, [selectedLevel, startLevel]);

  const handleBackToLevels = useCallback(() => {
    clearCelebrationTimers();
    pianoEngine.stopAll();
    setSelectedLevel(null);
    setRushState(null);
    rushStateRef.current = null;
    setUserPressedNotes(new Set());
  }, [clearCelebrationTimers]);

  const handleNoteInput = useCallback((event: NoteInput) => {
    if (event.kind === 'on') {
      if (event.source !== 'mic') {
        void pianoEngine.unlockFromGesture();
        if (!(event.source === 'midi' && muteLocalRef.current)) {
          pianoEngine.noteOn(event.pitch, event.velocity, undefined, 'user');
        }
      }

      setUserPressedNotes((prev) => {
        if (prev.has(event.pitch)) return prev;
        const next = new Set(prev);
        next.add(event.pitch);
        return next;
      });

      const current = rushStateRef.current;
      if (current && current.phase === 'playing') {
        const next = reduceNoteRushNoteOn(current, event.pitch, performance.now());
        rushStateRef.current = next;
        setRushState(next);
        if (next.wrongAttempts > current.wrongAttempts) {
          setWiggleToken((t) => t + 1);
        }
        if (event.source === 'touch' && next.index > current.index) {
          globalThis.__maestroHaptic?.('LIGHT');
        }
      }
      return;
    }

    if (event.kind === 'off') {
      if (event.source !== 'mic') {
        pianoEngine.noteOff(event.pitch, undefined, 'user');
      }
      setUserPressedNotes((prev) => {
        if (!prev.has(event.pitch)) return prev;
        const next = new Set(prev);
        next.delete(event.pitch);
        return next;
      });
      return;
    }

    pianoEngine.setSustain(event.down, undefined, 'user');
  }, []);

  const handleNoteInputRef = useRef(handleNoteInput);
  handleNoteInputRef.current = handleNoteInput;

  const isPlaying = Boolean(viewActive && selectedLevel && rushState?.phase === 'playing');

  useEffect(() => {
    if (!isPlaying) return;
    return midiController.subscribe((event) => handleNoteInputRef.current(event));
  }, [midiController, isPlaying]);

  useEffect(() => {
    if (!isPlaying) return;
    registerNoteHandler((event) => handleNoteInputRef.current(event));
    registerMicGate(() => pianoEngine.isPlaybackSounding());
    return () => {
      registerNoteHandler(null);
      registerMicGate(null);
      setUserPressedNotes(new Set());
    };
  }, [isPlaying, registerNoteHandler, registerMicGate]);

  useEffect(() => {
    if (!isPlaying) return;
    return attachKeyboardInput({
      octaveShift: () => kbdOctaveShiftRef.current,
      onNote: (event) => handleNoteInputRef.current(event),
      onTogglePlay: () => {},
      onShiftOctave: (delta) =>
        setKbdOctaveShift((prev) => Math.max(-2, Math.min(2, prev + delta))),
    });
  }, [isPlaying]);

  useEffect(() => {
    if (!viewActive) {
      clearCelebrationTimers();
      pianoEngine.stopAll();
      setUserPressedNotes(new Set());
    }
  }, [viewActive, clearCelebrationTimers]);

  useEffect(() => {
    if (!isPlaying || !showTimer || !rushState) return;
    const startedAt = rushState.startedAtMs;
    let rafId = 0;
    let lastBucket = -1;

    const tick = () => {
      const elapsed = Math.max(0, performance.now() - startedAt);
      const bucket = Math.floor(elapsed / 100);
      if (bucket !== lastBucket) {
        lastBucket = bucket;
        setLiveElapsedMs(elapsed);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, showTimer, rushState?.startedAtMs]);

  useEffect(() => {
    if (!selectedLevel || !rushState || rushState.phase !== 'finished') {
      return;
    }
    if (recordedCompletionRef.current) return;
    recordedCompletionRef.current = true;

    const summary = computeNoteRushSummary(rushState, selectedLevel);
    setLiveElapsedMs(summary.elapsedMs);

    setRecords((prev) => {
      const outcome = recordNoteRushResult(
        prev,
        selectedLevel.id,
        summary.elapsedMs,
        summary.stars,
      );
      setIsNewBest(outcome.isNewBest);
      saveNoteRushRecords(outcome.records);
      return outcome.records;
    });

    clearCelebrationTimers();
    void pianoEngine.unlockFromGesture();
    CELEBRATION_ARPEGGIO.forEach((midi, idx) => {
      const onTimer = window.setTimeout(() => {
        pianoEngine.noteOn(midi, 88, undefined, 'playback');
        const offTimer = window.setTimeout(() => {
          pianoEngine.noteOff(midi, undefined, 'playback');
        }, 260);
        celebrationTimersRef.current.push(offTimer);
      }, idx * 110);
      celebrationTimersRef.current.push(onTimer);
    });
  }, [selectedLevel, rushState, clearCelebrationTimers]);

  const levelBounds = useMemo(() => {
    if (!selectedLevel || selectedLevel.notes.length === 0) {
      return { minMidi: 60, maxMidi: 72 };
    }
    let minMidi = selectedLevel.notes[0].midi;
    let maxMidi = selectedLevel.notes[0].midi;
    for (const card of selectedLevel.notes) {
      if (card.midi < minMidi) minMidi = card.midi;
      if (card.midi > maxMidi) maxMidi = card.midi;
    }
    return { minMidi, maxMidi };
  }, [selectedLevel]);

  const pianoRangeMode = useMemo(() => {
    return levelBounds.minMidi >= 60 && levelBounds.maxMidi <= 74 ? 'kid' : 'auto';
  }, [levelBounds]);

  const pianoLayout = useMemo(() => {
    const { minMidi, maxMidi } = computePianoRange(
      pianoRangeMode,
      levelBounds.minMidi,
      levelBounds.maxMidi,
      0,
    );
    return buildPianoLayout(minMidi, maxMidi);
  }, [pianoRangeMode, levelBounds.minMidi, levelBounds.maxMidi]);

  const handlePianoNoteOn = useCallback((pitch: number, velocity = 92) => {
    handleNoteInputRef.current({
      kind: 'on',
      pitch,
      velocity,
      source: 'touch',
      timeMs: performance.now(),
    });
  }, []);

  const handlePianoNoteOff = useCallback((pitch: number) => {
    handleNoteInputRef.current({
      kind: 'off',
      pitch,
      source: 'touch',
      timeMs: performance.now(),
    });
  }, []);

  const getPlaybackPitches = useCallback(() => EMPTY_PLAYBACK_PITCHES, []);
  const getPlaybackSustain = useCallback(() => false, []);

  const cardSurface = darkMode
    ? 'bg-[#1f1a22] border-[#f3eaf0]/[0.08] text-[#f3eaf0]'
    : 'bg-[#fffdfb] border-[#2a1d22]/[0.08] text-[#2a1d22]';
  const subtleSurface = darkMode
    ? 'bg-[#17131a] border-[#f3eaf0]/[0.08] text-[#f3eaf0]'
    : 'bg-[#fbf5f1] border-[#2a1d22]/[0.08] text-[#2a1d22]';
  const secondaryText = darkMode ? 'text-[#b9a9b4]' : 'text-[#6b5560]';
  const mutedText = darkMode ? 'text-[#94838f]' : 'text-[#8a7680]';
  const hairlineBorder = darkMode ? 'border-[#f3eaf0]/[0.08]' : 'border-[#2a1d22]/[0.08]';
  const controlBtn = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#f3eaf0] hover:bg-[#352d3c]'
    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#2a1d22] hover:bg-[#ede0da]';
  const accentFill = darkMode
    ? 'bg-[#f06595] text-[#17131a] hover:bg-[#f47aa4]'
    : 'bg-[#d6336c] text-white hover:bg-[#be2a5e]';
  const chipActive = darkMode
    ? 'border-[#f06595]/50 bg-[#f06595]/15 text-[#f06595]'
    : 'border-[#d6336c]/40 bg-[#d6336c]/10 text-[#d6336c]';
  const chipInactive = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#b9a9b4] hover:text-[#f3eaf0]'
    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#6b5560] hover:text-[#2a1d22]';
  const selectClass = darkMode
    ? 'rounded-[10px] border border-[#f3eaf0]/[0.12] bg-[#17131a] px-2.5 py-2 text-[13px] font-medium text-[#f3eaf0]'
    : 'rounded-[10px] border border-[#2a1d22]/[0.12] bg-[#fffdfb] px-2.5 py-2 text-[13px] font-medium text-[#2a1d22]';

  if (!selectedLevel || !rushState) {
    return (
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5">
        <section className={`rounded-[20px] border p-5 sm:p-6 ${cardSurface}`}>
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-[10px] ${
                    darkMode ? 'bg-[#f06595]/15 text-[#f06595]' : 'bg-[#d6336c]/10 text-[#d6336c]'
                  }`}
                >
                  <Zap className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <h1 className="text-xl font-semibold tracking-[-0.01em] sm:text-2xl">
                  Note Rush
                </h1>
              </div>
              <p className={`mt-1.5 text-sm ${secondaryText}`}>
                Play each note on your piano as fast as you can
              </p>
            </div>

            <div
              className={`flex flex-wrap items-center gap-2 rounded-[14px] border px-3.5 py-2.5 ${subtleSurface}`}
            >
              {midiDevices.length > 0 ? (
                <div className="flex items-center gap-2 text-xs font-medium">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                    }`}
                  />
                  <span>
                    MIDI: {midiDevices.map((d) => d.name).join(', ')}
                  </span>
                </div>
              ) : micActive ? (
                <div className="flex items-center gap-2 text-xs font-medium">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                    }`}
                  />
                  <Mic className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>
                    Mic active: {micPitch ? micPitch.name : 'Listening'}
                  </span>
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className={`ml-1 rounded-[8px] border px-2 py-1 text-[11px] font-medium transition-colors ${controlBtn}`}
                  >
                    Stop
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-xs ${mutedText}`}>No piano connected</span>
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium transition-colors ${controlBtn}`}
                  >
                    <MicOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Enable Mic</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] border px-2.5 text-xs font-medium transition-colors ${controlBtn}`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>MIDI settings</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className={`mt-4 flex flex-wrap items-center gap-2 border-t pt-4 ${hairlineBorder}`}>
            <button
              type="button"
              onClick={() => setShowLandmarks((v) => !v)}
              aria-pressed={showLandmarks}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${
                showLandmarks ? chipActive : chipInactive
              }`}
            >
              <Target className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Landmark hints</span>
            </button>

            <button
              type="button"
              onClick={() => setColorNotes((v) => !v)}
              aria-pressed={colorNotes}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${
                colorNotes ? chipActive : chipInactive
              }`}
            >
              <Palette className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Color notes</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTimer((v) => !v)}
              aria-pressed={showTimer}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${
                showTimer ? chipActive : chipInactive
              }`}
            >
              <Timer className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Timer</span>
            </button>

            <button
              type="button"
              onClick={() => setShowKeyboard((v) => !v)}
              aria-pressed={showKeyboard}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${
                showKeyboard ? chipActive : chipInactive
              }`}
            >
              <Keyboard className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>On-screen keys</span>
            </button>
          </div>
        </section>

        <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {NOTE_RUSH_LEVELS.map((level) => {
            const record = records[level.id];
            const earnedStars = record?.bestStars ?? 0;
            return (
              <button
                key={level.id}
                type="button"
                onClick={() => startLevel(level)}
                className={`group flex flex-col justify-between rounded-[18px] border p-4 text-left transition-all duration-150 ${cardSurface} ${
                  darkMode
                    ? 'hover:border-[#f06595]/50 hover:bg-[#261f2a]'
                    : 'hover:border-[#d6336c]/40 hover:bg-[#fff9f6]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        darkMode
                          ? 'bg-[#2a2430] text-[#b9a9b4]'
                          : 'bg-[#f6ebe6] text-[#6b5560]'
                      }`}
                    >
                      {clefBadgeLabel(level.clef)}
                    </span>
                    <div className="flex items-center gap-0.5" aria-label={`${earnedStars} of 3 stars`}>
                      {[1, 2, 3].map((idx) => (
                        <Star
                          key={idx}
                          className={`h-3.5 w-3.5 ${
                            idx <= earnedStars
                              ? 'fill-amber-400 text-amber-400'
                              : darkMode
                                ? 'text-[#f3eaf0]/20'
                                : 'text-[#2a1d22]/15'
                          }`}
                          strokeWidth={1.75}
                        />
                      ))}
                    </div>
                  </div>

                  <h2 className="mt-3 text-base font-semibold tracking-[-0.01em]">
                    {level.title}
                  </h2>
                  <p className={`mt-0.5 text-xs ${secondaryText}`}>{level.subtitle}</p>
                </div>

                <div
                  className={`mt-4 flex items-center justify-between border-t pt-3 text-xs ${hairlineBorder}`}
                >
                  <div className={`flex items-center gap-2 ${mutedText}`}>
                    <span className="font-mono">{levelSpanLabel(level)}</span>
                    <span>·</span>
                    <span>{level.cardCount} cards</span>
                  </div>
                  <span
                    className={`font-mono font-semibold ${
                      record
                        ? darkMode
                          ? 'text-[#f06595]'
                          : 'text-[#d6336c]'
                        : mutedText
                    }`}
                  >
                    {record ? formatRushTime(record.bestMs) : 'Start'}
                  </span>
                </div>
              </button>
            );
          })}
        </section>

        <section className={`rounded-[20px] border p-4 sm:p-5 ${cardSurface}`}>
          <button
            type="button"
            onClick={() => setCustomExpanded((prev) => !prev)}
            aria-expanded={customExpanded}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <div>
              <div className="text-sm font-semibold">Custom Level Builder</div>
              <div className={`text-xs ${secondaryText}`}>
                Choose clef, pitch range, accidentals, and deck length
              </div>
            </div>
            <span
              className={`inline-flex h-8 w-8 items-center justify-center rounded-[10px] border ${controlBtn}`}
            >
              {customExpanded ? (
                <ChevronUp className="h-4 w-4" strokeWidth={1.75} />
              ) : (
                <ChevronDown className="h-4 w-4" strokeWidth={1.75} />
              )}
            </span>
          </button>

          {customExpanded ? (
            <div className={`mt-4 border-t pt-4 ${hairlineBorder}`}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label className={`mb-1.5 block text-xs font-medium ${secondaryText}`}>
                    Clef
                  </label>
                  <div className="flex gap-1.5">
                    {(['treble', 'bass', 'grand'] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() =>
                          setCustomConfig((prev) => ({
                            ...prev,
                            clef: c,
                            minMidi: c === 'bass' ? 48 : c === 'grand' ? 48 : 60,
                            maxMidi: c === 'bass' ? 60 : 72,
                          }))
                        }
                        className={`flex-1 rounded-[10px] border px-2.5 py-2 text-xs font-medium transition-colors ${
                          customConfig.clef === c ? chipActive : chipInactive
                        }`}
                      >
                        {clefBadgeLabel(c)}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="rush-low-note"
                    className={`mb-1.5 block text-xs font-medium ${secondaryText}`}
                  >
                    Low note
                  </label>
                  <select
                    id="rush-low-note"
                    value={customConfig.minMidi}
                    onChange={(e) =>
                      setCustomConfig((prev) => ({
                        ...prev,
                        minMidi: Number(e.target.value),
                      }))
                    }
                    className={`w-full ${selectClass}`}
                  >
                    {LOW_NOTE_OPTIONS.map((opt) => (
                      <option key={opt.midi} value={opt.midi}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="rush-high-note"
                    className={`mb-1.5 block text-xs font-medium ${secondaryText}`}
                  >
                    High note
                  </label>
                  <select
                    id="rush-high-note"
                    value={customConfig.maxMidi}
                    onChange={(e) =>
                      setCustomConfig((prev) => ({
                        ...prev,
                        maxMidi: Number(e.target.value),
                      }))
                    }
                    className={`w-full ${selectClass}`}
                  >
                    {HIGH_NOTE_OPTIONS.map((opt) => (
                      <option key={opt.midi} value={opt.midi}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className={`mb-1.5 block text-xs font-medium ${secondaryText}`}>
                    Card count
                  </label>
                  <div className="flex gap-1.5">
                    {CUSTOM_COUNTS.map((count) => (
                      <button
                        key={count}
                        type="button"
                        onClick={() =>
                          setCustomConfig((prev) => ({ ...prev, cardCount: count }))
                        }
                        className={`flex-1 rounded-[10px] border px-2 py-2 font-mono text-xs font-medium transition-colors ${
                          customConfig.cardCount === count ? chipActive : chipInactive
                        }`}
                      >
                        {count}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-2">
                  <label className={`block text-xs font-medium ${secondaryText}`}>
                    Accidentals
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setCustomConfig((prev) => ({
                        ...prev,
                        includeAccidentals: !prev.includeAccidentals,
                      }))
                    }
                    aria-pressed={customConfig.includeAccidentals}
                    className={`rounded-[10px] border px-3 py-2 text-xs font-medium transition-colors ${
                      customConfig.includeAccidentals ? chipActive : chipInactive
                    }`}
                  >
                    Sharps & flats: {customConfig.includeAccidentals ? 'On' : 'Off'}
                  </button>
                </div>
              </div>

              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => startLevel(buildCustomNoteRushLevel(customConfig))}
                  className={`inline-flex h-10 items-center gap-2 rounded-[12px] px-4 text-sm font-semibold transition-colors ${accentFill}`}
                >
                  <Play className="h-4 w-4" strokeWidth={1.75} />
                  <span>Start custom rush</span>
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  const activeCard = rushState.deck[rushState.index] ?? rushState.deck[rushState.deck.length - 1];
  const upcomingCards = rushState.deck.slice(rushState.index + 1, rushState.index + 3);
  const summary =
    rushState.phase === 'finished' ? computeNoteRushSummary(rushState, selectedLevel) : null;
  const trickyDrillLevel =
    rushState.phase === 'finished'
      ? buildTrickyDrillLevel(selectedLevel, rushState.missedCounts)
      : null;

  const presetIdx = NOTE_RUSH_LEVELS.findIndex((l) => l.id === selectedLevel.id);
  const nextPresetLevel =
    presetIdx >= 0 && presetIdx + 1 < NOTE_RUSH_LEVELS.length
      ? NOTE_RUSH_LEVELS[presetIdx + 1]
      : null;

  const cardByMidi = new Map<number, boolean>();
  for (const card of selectedLevel.notes) {
    if (!cardByMidi.has(card.midi)) {
      cardByMidi.set(card.midi, card.preferFlats);
    }
  }

  let feedbackText = 'Play this note';
  let feedbackTone = secondaryText;
  if (rushState.lastFeedback.status === 'wrong' && rushState.lastFeedback.playedPitch !== null) {
    const playedName = midiToPitchName(
      rushState.lastFeedback.playedPitch,
      activeCard?.preferFlats ?? false,
    );
    feedbackText = `Played ${playedName}. Try again.`;
    feedbackTone = darkMode ? 'text-[#f87171]' : 'text-[#dc2626]';
  } else if (rushState.lastFeedback.status === 'hit') {
    feedbackText =
      rushState.streak >= 3
        ? 'Correct. Keep going.'
        : 'Correct. Play the next note.';
    feedbackTone = darkMode ? 'text-[#4cc38a]' : 'text-[#16a34a]';
  }
  const rushMultiplier = multiplierForStreak(rushState.streak);
  const rushMilestone =
    rushState.lastFeedback.status === 'hit' ? milestoneForStreak(rushState.streak) : null;

  const displayCount =
    rushState.phase === 'finished'
      ? rushState.deck.length
      : Math.min(rushState.index + 1, rushState.deck.length);

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-3.5">
      <section className={`rounded-[18px] border px-4 py-3 ${cardSurface}`}>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleBackToLevels}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${controlBtn}`}
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Levels</span>
            </button>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{selectedLevel.title}</div>
              <div className={`font-mono text-xs tabular-nums ${mutedText}`}>
                {displayCount} / {rushState.deck.length}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {showTimer ? (
              <div
                className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 font-mono text-sm font-semibold tabular-nums ${subtleSurface}`}
              >
                <Timer className={`h-3.5 w-3.5 ${mutedText}`} strokeWidth={1.75} />
                <span>
                  {formatRushTime(
                    summary ? summary.elapsedMs : liveElapsedMs,
                  )}
                </span>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => setShowLandmarks((v) => !v)}
              aria-pressed={showLandmarks}
              className={`inline-flex h-9 items-center rounded-[11px] border px-2.5 text-xs font-medium transition-colors ${
                showLandmarks ? chipActive : chipInactive
              }`}
            >
              Hints
            </button>

            <button
              type="button"
              onClick={() => setColorNotes((v) => !v)}
              aria-pressed={colorNotes}
              className={`inline-flex h-9 items-center rounded-[11px] border px-2.5 text-xs font-medium transition-colors ${
                colorNotes ? chipActive : chipInactive
              }`}
            >
              Colors
            </button>

            <button
              type="button"
              onClick={() => setShowTimer((v) => !v)}
              aria-pressed={showTimer}
              className={`inline-flex h-9 items-center rounded-[11px] border px-2.5 text-xs font-medium transition-colors ${
                showTimer ? chipActive : chipInactive
              }`}
            >
              Timer
            </button>

            <button
              type="button"
              onClick={() => setShowKeyboard((v) => !v)}
              aria-pressed={showKeyboard}
              className={`inline-flex h-9 items-center rounded-[11px] border px-2.5 text-xs font-medium transition-colors ${
                showKeyboard ? chipActive : chipInactive
              }`}
            >
              Keys
            </button>

            <button
              type="button"
              onClick={handleRestart}
              className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-medium transition-colors ${controlBtn}`}
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Restart</span>
            </button>
          </div>
        </div>

        <div
          className="mt-3 flex max-w-full flex-wrap items-center gap-1 overflow-hidden p-1"
          aria-label="Card progress"
        >
          {rushState.deck.map((card, idx) => {
            const done = idx < rushState.index;
            const current = idx === rushState.index && rushState.phase === 'playing';
            const dotColor = colorNotes
              ? getKeyStickerColor(card.midi).bg
              : darkMode
                ? '#f06595'
                : '#d6336c';
            return (
              <span
                key={idx}
                className={`h-2.5 w-2.5 shrink-0 rounded-full transition-all duration-150 ${
                  current
                    ? darkMode
                      ? 'ring-2 ring-[#f06595] ring-offset-2 ring-offset-[#1f1a22]'
                      : 'ring-2 ring-[#d6336c] ring-offset-2 ring-offset-[#fffdfb]'
                    : ''
                }`}
                style={{
                  backgroundColor: done
                    ? dotColor
                    : current
                      ? darkMode
                        ? '#f3eaf0'
                        : '#2a1d22'
                      : darkMode
                        ? 'rgba(243, 234, 240, 0.14)'
                        : 'rgba(42, 29, 34, 0.12)',
                }}
              />
            );
          })}
        </div>
      </section>

      {rushState.phase === 'playing' && activeCard ? (
        <section className={`rounded-[20px] border px-4 py-5 sm:px-6 ${cardSurface}`}>
          <NoteRushStaff
            clef={selectedLevel.clef}
            activeCard={activeCard}
            upcomingCards={upcomingCards}
            landmarks={selectedLevel.landmarks}
            showLandmarks={showLandmarks}
            colorNotes={colorNotes}
            darkMode={darkMode}
            feedback={rushState.lastFeedback}
          />
          <div className="mt-2 flex h-7 flex-nowrap items-center justify-center gap-2 overflow-hidden whitespace-nowrap text-sm font-medium">
            <span className={`truncate ${feedbackTone}`}>{feedbackText}</span>
            {rushState.streak >= 3 ? (
              <span
                key={`rush-combo-${rushState.lastFeedback.token}`}
                className={`combo-pop inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                  darkMode
                    ? 'border-[#f06595]/35 bg-[#f06595]/10 text-[#f06595]'
                    : 'border-[#d6336c]/25 bg-[#d6336c]/10 text-[#d6336c]'
                }`}
              >
                <span>{rushState.streak} combo</span>
                {rushMultiplier >= 2 ? <span>· {rushMultiplier}x</span> : null}
              </span>
            ) : null}
            {rushMilestone ? (
              <span
                key={`rush-milestone-${rushState.lastFeedback.token}`}
                className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                  darkMode ? 'text-[#4cc38a]' : 'text-[#16a34a]'
                }`}
              >
                {rushMilestone}
                {rushMultiplier >= 2 ? ` · ${rushMultiplier}x` : ''}
              </span>
            ) : null}
          </div>
        </section>
      ) : summary ? (
        <section className={`rounded-[20px] border p-5 sm:p-6 ${cardSurface}`}>
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center gap-1.5" aria-label={`${summary.stars} of 3 stars`}>
              {[1, 2, 3].map((idx) => (
                <Star
                  key={idx}
                  className={`h-8 w-8 ${
                    idx <= summary.stars
                      ? 'fill-amber-400 text-amber-400'
                      : darkMode
                        ? 'text-[#f3eaf0]/20'
                        : 'text-[#2a1d22]/15'
                  }`}
                  strokeWidth={1.6}
                />
              ))}
            </div>

            {isNewBest ? (
              <span
                className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                  darkMode
                    ? 'bg-[#f06595]/15 text-[#f06595]'
                    : 'bg-[#d6336c]/10 text-[#d6336c]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>New personal best</span>
              </span>
            ) : null}

            <h2 className="mt-2.5 text-xl font-semibold">Round complete</h2>
            <p className={`mt-0.5 text-xs ${secondaryText}`}>{selectedLevel.title}</p>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className={`rounded-[14px] border p-3 text-center ${subtleSurface}`}>
              <div className={`text-[11px] font-medium ${mutedText}`}>Total time</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {formatRushTime(summary.elapsedMs)}
              </div>
            </div>
            <div className={`rounded-[14px] border p-3 text-center ${subtleSurface}`}>
              <div className={`text-[11px] font-medium ${mutedText}`}>Avg per note</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {formatRushTime(summary.avgMsPerNote)}
              </div>
            </div>
            <div className={`rounded-[14px] border p-3 text-center ${subtleSurface}`}>
              <div className={`text-[11px] font-medium ${mutedText}`}>Accuracy</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {summary.accuracyPct}%
              </div>
            </div>
            <div className={`rounded-[14px] border p-3 text-center ${subtleSurface}`}>
              <div className={`text-[11px] font-medium ${mutedText}`}>Best streak</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {rushState.bestStreak}
              </div>
            </div>
          </div>

          {summary.trickyMidis.length > 0 ? (
            <div className={`mt-5 rounded-[14px] border p-4 ${subtleSurface}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold">Tricky notes</div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {summary.trickyMidis.map((midi) => {
                      const preferFlats = cardByMidi.get(midi) ?? false;
                      const count = rushState.missedCounts[midi] ?? 0;
                      return (
                        <span
                          key={midi}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-xs font-medium ${cardSurface}`}
                        >
                          <span>{midiToPitchName(midi, preferFlats)}</span>
                          <span className={mutedText}>x{count}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
                {trickyDrillLevel ? (
                  <button
                    type="button"
                    onClick={() => startLevel(trickyDrillLevel)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-[11px] border px-3 text-xs font-semibold transition-colors ${controlBtn}`}
                  >
                    <Target className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Drill tricky notes</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={handleRestart}
              className={`inline-flex h-10 items-center gap-2 rounded-[12px] px-4 text-sm font-semibold transition-colors ${accentFill}`}
            >
              <RotateCcw className="h-4 w-4" strokeWidth={1.75} />
              <span>Play again</span>
            </button>

            {nextPresetLevel ? (
              <button
                type="button"
                onClick={() => startLevel(nextPresetLevel)}
                className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-4 text-sm font-medium transition-colors ${controlBtn}`}
              >
                <span>Next level</span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={handleBackToLevels}
              className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-4 text-sm font-medium transition-colors ${controlBtn}`}
            >
              <span>All levels</span>
            </button>
          </div>
        </section>
      ) : null}

      {showKeyboard && rushState.phase === 'playing' ? (
        <section className={`overflow-hidden rounded-[20px] border ${cardSurface}`}>
          <PianoKeyboard
            layout={pianoLayout}
            rangeMode={pianoRangeMode}
            onRangeModeChange={() => {}}
            octaveShift={0}
            onOctaveShift={() => {}}
            userPressedNotes={userPressedNotes}
            expectedNotes={[]}
            getPlaybackPitches={getPlaybackPitches}
            getPlaybackSustain={getPlaybackSustain}
            userSustainDown={false}
            audioStatus={audioStatus}
            onNoteOn={handlePianoNoteOn}
            onNoteOff={handlePianoNoteOff}
            darkMode={darkMode}
            colorMode={colorNotes ? 'rainbow' : 'hands'}
            showKeyStickers={colorNotes}
            hideControls={true}
            wiggleToken={wiggleToken}
          />
        </section>
      ) : null}
    </div>
  );
}
