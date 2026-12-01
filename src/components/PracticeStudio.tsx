import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AudioLines,
  CheckCircle2,
  Ear,
  FileDown,
  Hand as HandIcon,
  Headphones,
  Library,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Moon,
  Music2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Sun,
  Usb,
  Volume2,
  X,
} from 'lucide-react';
import { pianoEngine, type AudioEngineStatus, type InstrumentVoice } from '../audio/piano-engine';
import { PlaybackScheduler } from '../audio/scheduler';
import { attachKeyboardInput } from '../input/keyboard-adapter';
import type { MidiInputController } from '../input/midi-adapter';
import type { MicPitchReading, MidiAccessState, MidiDeviceInfo, NoteInput } from '../input/types';
import { midiToPitchName } from '../music/pitch';
import { bpmAtBeat } from '../music/midi-parser';
import {
  findToddlerSongSpec,
  getSongPreviewPitches,
  songArtUrl,
} from '../music/toddler-songs';
import type { Hand, Score } from '../music/types';
import {
  createPracticeState,
  getAccuracyPercent,
  getAverageOffsetMs,
  getExpectedNotes,
  getHardestMeasure,
  reducePractice,
  type HandFilter,
  type PracticeAction,
  type PracticeMode,
  type PracticeState,
} from '../practice/engine';
import {
  computeSongRank,
  computeVisualHoldDurationMs,
  judgeHit,
  milestoneForStreak,
  multiplierForStreak,
  pointsForHit,
  RIBBON_DISSOLVE_MS,
  RIBBON_HOLD_MIN_BEATS,
  type HitJudgement,
} from '../practice/groove';
import {
  buildRecitalSummary,
  loadPassportState,
  PASSPORT_CHARMS,
  savePassportState,
  type RecitalSummary,
} from '../practice/passport';
import FallingNotesCanvas, { type HoldTrail } from './FallingNotesCanvas';
import GrandStaff from './GrandStaff';
import { computeSeedWindowLimit, deriveKidPrompt } from './kid-feedback';
import type { SavedMuseScore } from './LibraryView';
import { gardenFromGrades, getKeyStickerColor, type ColorMode } from './note-colors';
import { MasteryRing, MelodyStars, PassportCharmIcon } from './PassportBadges';
import {
  autoOctaveShiftForPitches,
  buildPianoLayout,
  chooseSmartRangeMode,
  computePianoRange,
  initialOctaveShiftForScore,
  type PianoRangeMode,
} from './piano-geometry';
import PianoKeyboard from './PianoKeyboard';

export type StudioViewLayout = 'combined' | 'falling' | 'notation';

export interface PracticeStudioProps {
  score: Score | null;
  sessionScores: Score[];
  savedScores: SavedMuseScore[];
  scoreBusy: boolean;
  onSelectScore: (score: Score) => void;
  onOpenSavedScore: (scoreId: string) => void;
  onGoToLibrary: () => void;
  onLoadSample: () => Promise<void>;
  sampleLoading: boolean;
  onExportPdf: (score: Score) => void;
  darkMode: boolean;
  onToggleDarkMode?: () => void;
  showSettings: boolean;
  muteLocalForMidi: boolean;
  onMuteLocalForMidi: (mute: boolean) => void;
  onCloseSettings: () => void;
  midiController: MidiInputController;
  midiState: MidiAccessState;
  midiDevices: MidiDeviceInfo[];
  onConnectMidi: (presentBluetooth?: boolean) => void;
  micActive: boolean;
  micPitch: MicPitchReading | null;
  micLevel?: number;
  micError: string | null;
  onToggleMic: () => void;
  audioStatus: AudioEngineStatus;
  viewActive: boolean;
  registerNoteHandler: (handler: ((event: NoteInput) => void) | null) => void;
  registerMicGate: (gate: (() => boolean) | null) => void;
}

const EMPTY_PRACTICE_STATE: PracticeState = {
  mode: 'wait',
  handFilter: 'BOTH',
  beat: 0,
  running: false,
  chords: [],
  cursor: 0,
  grades: {},
  loop: { enabled: false, startMeasure: 1, endMeasure: 1 },
  stats: {
    hits: 0,
    misses: 0,
    wrongNotes: 0,
    streak: 0,
    bestStreak: 0,
    offsetsMs: [],
    missesByMeasure: {},
  },
  finished: false,
  lastFeedback: { status: 'idle', text: 'Open a score to begin' },
  awaitingRelease: false,
  heldChordPitches: [],
};

const VOICE_OPTIONS: readonly { id: InstrumentVoice; label: string }[] = [
  { id: 'grand-piano', label: 'Concert Grand' },
  { id: 'electric-piano', label: 'Electric Piano' },
  { id: 'warm-upright', label: 'Warm Upright' },
];

const LAYOUT_OPTIONS: readonly { id: StudioViewLayout; label: string }[] = [
  { id: 'falling', label: 'Falling' },
  { id: 'notation', label: 'Sheet' },
  { id: 'combined', label: 'Split' },
];

const HAND_OPTIONS: readonly { id: HandFilter; label: string }[] = [
  { id: 'BOTH', label: 'Both' },
  { id: 'R', label: 'R' },
  { id: 'L', label: 'L' },
];

const KEY_SIZE_OPTIONS: readonly { mode: PianoRangeMode; label: string }[] = [
  { mode: 'kid', label: 'Big 15' },
  { mode: 'compact', label: '25' },
  { mode: 'auto', label: 'Auto' },
  { mode: '61', label: '61' },
  { mode: '88', label: '88' },
];

const COLOR_MODE_OPTIONS: readonly { id: ColorMode; label: string }[] = [
  { id: 'rainbow', label: 'Rainbow' },
  { id: 'hands', label: 'Hands' },
];

const GROWNUP_PRACTICE_MODES: readonly { id: PracticeMode; label: string }[] = [
  { id: 'wait', label: 'Play along' },
  { id: 'tempo', label: 'Keep time' },
  { id: 'listen', label: 'Listen' },
];

const CELEBRATION_ARPEGGIO = [72, 76, 79, 84] as const;
const PETAL_ANGLES = [0, 72, 144, 216, 288] as const;

function ChromaFlower({
  color,
  size = 20,
  className = '',
  style,
}: {
  color: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      style={style}
    >
      {PETAL_ANGLES.map((deg) => (
        <ellipse
          key={deg}
          cx="12"
          cy="6.2"
          rx="3.4"
          ry="4.8"
          fill={color}
          transform={`rotate(${deg} 12 12)`}
        />
      ))}
      <circle cx="12" cy="12" r="3.4" fill="#fff6d6" />
    </svg>
  );
}

export default function PracticeStudio({
  score,
  sessionScores,
  savedScores,
  scoreBusy,
  onSelectScore,
  onOpenSavedScore,
  onGoToLibrary,
  onLoadSample,
  sampleLoading,
  onExportPdf,
  darkMode,
  onToggleDarkMode,
  showSettings,
  muteLocalForMidi,
  onMuteLocalForMidi,
  onCloseSettings: closeSettings,
  midiController,
  midiState,
  midiDevices,
  onConnectMidi,
  micActive,
  micPitch,
  micLevel = 0,
  micError,
  onToggleMic,
  audioStatus,
  viewActive,
  registerNoteHandler,
  registerMicGate,
}: PracticeStudioProps) {
  const hasExternalInput = midiDevices.length > 0 || micActive;
  const [practiceState, setPracticeState] = useState<PracticeState>(() =>
    score ? createPracticeState(score) : EMPTY_PRACTICE_STATE,
  );
  const holdTrails = useRef(new Map<number, HoldTrail>());
  const [userPressedNotes, setUserPressedNotes] = useState<Set<number>>(() => new Set());
  const [userSustainDown, setUserSustainDown] = useState(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 390,
  );
  const [manualRangeOverride, setManualRangeOverride] = useState(false);
  const [rangeMode, setRangeMode] = useState<PianoRangeMode>(() =>
    chooseSmartRangeMode({
      minPitch: score?.minPitch,
      maxPitch: score?.maxPitch,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 390,
      mode: EMPTY_PRACTICE_STATE.mode,
      hasExternalInput,
    }),
  );
  const [octaveShift, setOctaveShift] = useState<number>(() => {
    if (!score) return 0;
    const initMode = chooseSmartRangeMode({
      minPitch: score.minPitch,
      maxPitch: score.maxPitch,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 390,
      mode: EMPTY_PRACTICE_STATE.mode,
      hasExternalInput,
    });
    return initialOctaveShiftForScore(
      score.minPitch,
      score.maxPitch,
      initMode === 'kid' ? 'kid' : 'compact',
      score.events.slice(0, 12).map((e) => e.pitch),
    );
  });
  const [viewLayout, setViewLayout] = useState<StudioViewLayout>('falling');
  const [colorMode, setColorMode] = useState<ColorMode>('rainbow');
  const [tempoScale, setTempoScale] = useState(0.85);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const [guideSoundOn, setGuideSoundOn] = useState(true);
  const [lastMidiNote, setLastMidiNote] = useState<number | null>(null);
  useEffect(() => {
    setLastMidiNote(null);
    if (!showSettings || !midiDevices.length) return;
    return midiController.subscribe((event) => {
      if (event.kind === 'on') setLastMidiNote(event.pitch);
    });
  }, [showSettings, midiController, midiDevices]);

  const [headphonesMode, setHeadphonesMode] = useState(false);
  const [voice, setVoice] = useState<InstrumentVoice>('grand-piano');
  const [volume, setVolume] = useState(0.85);
  const [liveBpm, setLiveBpm] = useState<number>(() => (score ? Math.round(score.tempo || 120) : 120));
  const [nudgeToken, setNudgeToken] = useState(0);
  const [wiggleToken, setWiggleToken] = useState(0);
  const [nudgeResetKey, setNudgeResetKey] = useState(0);
  const [artFailedId, setArtFailedId] = useState<string | null>(null);
  const [scorePoints, setScorePoints] = useState(0);
  const [lastJudgement, setLastJudgement] = useState<{ text: HitJudgement; token: number } | null>(null);
  const [milestoneToast, setMilestoneToast] = useState<{ text: string; token: number } | null>(null);
  const [phraseSweepToken, setPhraseSweepToken] = useState(0);
  const [recitalSummary, setRecitalSummary] = useState<RecitalSummary | null>(null);
  const hadMissOnChordRef = useRef(false);
  const hadLongHoldRef = useRef(false);
  const viewLayoutRef = useRef(viewLayout);
  viewLayoutRef.current = viewLayout;


  const scoreRef = useRef<Score | null>(score);
  const practiceStateRef = useRef<PracticeState>(practiceState);
  const schedulerRef = useRef<PlaybackScheduler | null>(null);
  const tempoScaleRef = useRef(tempoScale);
  const metronomeOnRef = useRef(metronomeOn);
  const audibleGuide = guideSoundOn && (!micActive || headphonesMode);
  const guideSoundOnRef = useRef(audibleGuide);
  const muteLocalForMidiRef = useRef(muteLocalForMidi);
  const headphonesModeRef = useRef(headphonesMode);
  const octaveShiftRef = useRef(octaveShift);
  const viewportWidthRef = useRef(viewportWidth);
  const hasExternalInputRef = useRef(hasExternalInput);
  const prevFinishedRef = useRef(false);
  const celebrationTimersRef = useRef<number[]>([]);

  scoreRef.current = score;
  tempoScaleRef.current = tempoScale;
  metronomeOnRef.current = metronomeOn;
  guideSoundOnRef.current = audibleGuide;
  muteLocalForMidiRef.current = muteLocalForMidi;
  headphonesModeRef.current = headphonesMode;
  octaveShiftRef.current = octaveShift;
  viewportWidthRef.current = viewportWidth;
  hasExternalInputRef.current = hasExternalInput;

  const handleManualRangeModeChange = useCallback((mode: PianoRangeMode) => {
    setManualRangeOverride(true);
    setRangeMode(mode);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  const clearCelebrationTimers = useCallback(() => {
    for (const timerId of celebrationTimersRef.current) {
      window.clearTimeout(timerId);
    }
    celebrationTimersRef.current = [];
  }, []);

  const dispatchPractice = useCallback((action: PracticeAction): PracticeState => {
    const activeScore = scoreRef.current;
    if (!activeScore) return practiceStateRef.current;
    if (action.type !== 'tick' && action.type !== 'noteOn' && action.type !== 'noteOff') {
      holdTrails.current.clear();
    }
    const next = reducePractice(practiceStateRef.current, action, activeScore);
    practiceStateRef.current = next;
    setPracticeState(next);
    return next;
  }, []);

  useEffect(() => {
    const scheduler = new PlaybackScheduler(pianoEngine, {
      score: scoreRef.current,
      mode: practiceStateRef.current.mode,
      handFilter: practiceStateRef.current.handFilter,
      tempoScale: tempoScaleRef.current,
      loop: practiceStateRef.current.loop,
      metronomeOn: metronomeOnRef.current,
      guideSoundOn: guideSoundOnRef.current,
      onBeatAdvance: (_prevBeat, nextBeat, bpm) => {
        setLiveBpm(Math.round(bpm));
        const activeScore = scoreRef.current;
        if (!activeScore) return;
        const prev = practiceStateRef.current;
        if (prev.mode === 'wait') return;
        const dtBeats = Math.max(0, nextBeat - prev.beat);
        dispatchPractice({ type: 'tick', dtSec: dtBeats, tempo: 60 });
      },
      onLoopWrap: (loopStartBeat) => {
        dispatchPractice({ type: 'seek', beat: loopStartBeat });
      },
      onEnd: () => {
        const activeScore = scoreRef.current;
        if (!activeScore) return;
        const prev = practiceStateRef.current;
        if (!prev.finished) {
          const endBeat = Math.max(prev.beat, activeScore.totalBeats);
          dispatchPractice({ type: 'tick', dtSec: Math.max(0, endBeat - prev.beat), tempo: 60 });
          if (!practiceStateRef.current.finished) {
            dispatchPractice({ type: 'setRunning', running: false });
          }
        }
      },
    });
    schedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
    };
  }, [dispatchPractice]);

  useEffect(() => {
    clearCelebrationTimers();
    prevFinishedRef.current = false;
    const next = score
      ? createPracticeState(score, {
          mode: practiceStateRef.current.mode,
          handFilter: practiceStateRef.current.handFilter,
        })
      : EMPTY_PRACTICE_STATE;
    practiceStateRef.current = next;
    setPracticeState(next);
    holdTrails.current.clear();
    setUserPressedNotes(new Set());
    setUserSustainDown(false);
    setManualRangeOverride(false);
    setScorePoints(0);
    setLastJudgement(null);
    setMilestoneToast(null);
    setPhraseSweepToken(0);
    setRecitalSummary(null);
    hadMissOnChordRef.current = false;
    hadLongHoldRef.current = false;
    const nextMode = chooseSmartRangeMode({
      minPitch: score?.minPitch,
      maxPitch: score?.maxPitch,
      viewportWidth: viewportWidthRef.current,
      mode: next.mode,
      hasExternalInput: hasExternalInputRef.current,
    });
    setRangeMode(nextMode);
    setOctaveShift(
      score
        ? initialOctaveShiftForScore(
            score.minPitch,
            score.maxPitch,
            nextMode === 'kid' ? 'kid' : 'compact',
            score.events.slice(0, 12).map((e) => e.pitch),
          )
        : 0,
    );
    setLiveBpm(score ? Math.round(bpmAtBeat(score, 0)) : 120);
    schedulerRef.current?.pause();
    schedulerRef.current?.updateConfig({
      score,
      mode: next.mode,
      handFilter: next.handFilter,
      loop: next.loop,
    });
  }, [score, clearCelebrationTimers]);

  useEffect(() => {
    if (manualRangeOverride) return;
    const nextMode = chooseSmartRangeMode({
      minPitch: score?.minPitch,
      maxPitch: score?.maxPitch,
      viewportWidth,
      mode: practiceState.mode,
      hasExternalInput,
    });
    setRangeMode(nextMode);
  }, [
    manualRangeOverride,
    score?.minPitch,
    score?.maxPitch,
    viewportWidth,
    practiceState.mode,
    hasExternalInput,
  ]);

  useEffect(() => {
    return () => {
      clearCelebrationTimers();
    };
  }, [clearCelebrationTimers]);

  useEffect(() => {
    if (!practiceState.finished) {
      prevFinishedRef.current = false;
      setRecitalSummary(null);
      return;
    }
    if (!prevFinishedRef.current && practiceState.mode !== 'listen' && score) {
      prevFinishedRef.current = true;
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

      const finishedState = practiceStateRef.current;
      const finalAccuracy = getAccuracyPercent(finishedState.stats);
      const result = buildRecitalSummary(loadPassportState(), {
        songId: score.id,
        accuracyPct: finalAccuracy,
        bestStreak: finishedState.stats.bestStreak,
        mode: finishedState.mode,
        viewLayout: viewLayoutRef.current,
        handFilter: finishedState.handFilter,
        pitchSpanSemitones: Math.max(0, score.maxPitch - score.minPitch),
        hadLongHold: hadLongHoldRef.current,
      });
      savePassportState(result.state);
      setRecitalSummary(result.summary);
    }
  }, [practiceState.finished, practiceState.mode, score, clearCelebrationTimers]);

  useEffect(() => {
    schedulerRef.current?.updateConfig({
      mode: practiceState.mode,
      handFilter: practiceState.handFilter,
      loop: practiceState.loop,
      tempoScale,
      metronomeOn,
      guideSoundOn: audibleGuide,
    });
  }, [
    practiceState.mode,
    practiceState.handFilter,
    practiceState.loop,
    tempoScale,
    metronomeOn,
    audibleGuide,
  ]);

  useEffect(() => {
    pianoEngine.setVoice(voice);
  }, [voice]);

  useEffect(() => {
    pianoEngine.setVolume(volume);
  }, [volume]);

  useEffect(() => {
    if (!score || !practiceState.running || practiceState.mode !== 'wait' || practiceState.finished) {
      return;
    }
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dtSec = Math.min(0.08, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const prev = practiceStateRef.current;
      const baseBpm = bpmAtBeat(score, prev.beat);
      setLiveBpm(Math.round(baseBpm));
      const next = dispatchPractice({
        type: 'tick',
        dtSec,
        tempo: baseBpm * tempoScaleRef.current,
      });

      if (next.beat !== prev.beat) {
        schedulerRef.current?.setClampedBeat(next.beat);
      }
      if (next.finished) {
        schedulerRef.current?.pause();
        return;
      }
      if (next.running && next.mode === 'wait') {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [score, practiceState.running, practiceState.mode, practiceState.finished, dispatchPractice]);

  const handleNoteInput = useCallback(
    (event: NoteInput) => {
      if (event.kind === 'on') {
        const nowPerfMs = performance.now();
        for (const [pitch, trail] of holdTrails.current) {
          if (
            nowPerfMs - trail.startedMs >= trail.durationMs ||
            (trail.releasingAtMs !== undefined && nowPerfMs - trail.releasingAtMs >= RIBBON_DISSOLVE_MS)
          ) {
            holdTrails.current.delete(pitch);
          }
        }
        holdTrails.current.delete(event.pitch);
        if (event.source !== 'mic') {
          void pianoEngine.unlockFromGesture();
          if (!(event.source === 'midi' && muteLocalForMidiRef.current)) {
            pianoEngine.noteOn(event.pitch, event.velocity, undefined, 'user');
          }
        }
        setUserPressedNotes((prev) => {
          if (prev.has(event.pitch)) return prev;
          const next = new Set(prev);
          next.add(event.pitch);
          return next;
        });

        if (scoreRef.current) {
          setNudgeResetKey((k) => k + 1);
          const prev = practiceStateRef.current;
          const next = dispatchPractice({
            type: 'noteOn',
            pitch: event.pitch,
            timeMs: event.timeMs,
          });
          if (prev.mode === 'wait' && next.stats.wrongNotes > prev.stats.wrongNotes) {
            setWiggleToken((w) => w + 1);
          }
          if (next.stats.wrongNotes > prev.stats.wrongNotes || next.stats.misses > prev.stats.misses) {
            hadMissOnChordRef.current = true;
          }
          if (next.stats.hits > prev.stats.hits) {
            if (prev.mode === 'wait' && next.cursor !== prev.cursor) {
              const completedOnset = prev.chords[prev.cursor]?.onset ?? 0;
              for (const [pitch, trail] of holdTrails.current) {
                if (
                  pitch !== event.pitch &&
                  trail.releasingAtMs === undefined &&
                  trail.note.onset < completedOnset - 1e-4
                ) {
                  trail.releasingAtMs = nowPerfMs;
                }
              }
            }
            let matchedNote: (typeof prev.chords)[number]['notes'][number] | undefined;
            const maxChordIdx =
              prev.mode === 'wait' ? Math.min(next.cursor, prev.chords.length - 1) : prev.chords.length - 1;
            for (let i = prev.cursor; i <= maxChordIdx; i += 1) {
              const chord = prev.chords[i];
              if (!chord) break;
              if (prev.mode === 'tempo' && chord.onset > prev.beat + 1.5) break;
              const found = chord.notes.find(
                (n) => n.pitch === event.pitch && !prev.grades[n.id] && next.grades[n.id]?.status === 'hit',
              );
              if (found) {
                matchedNote = found;
                break;
              }
            }
            if (matchedNote && matchedNote.duration >= RIBBON_HOLD_MIN_BEATS) {
              hadLongHoldRef.current = true;
              holdTrails.current.set(event.pitch, {
                note: matchedNote,
                source: event.source,
                startedMs: nowPerfMs,
                durationMs: computeVisualHoldDurationMs(
                  matchedNote.durationSec,
                  tempoScaleRef.current,
                ),
              });
            }
            const newStreak = next.stats.streak;
            const mult = multiplierForStreak(newStreak);
            const deltaMs =
              next.mode === 'tempo' && next.stats.offsetsMs.length > prev.stats.offsetsMs.length
                ? next.stats.offsetsMs[next.stats.offsetsMs.length - 1]
                : null;
            const judgement = judgeHit({
              mode: next.mode,
              deltaMs,
              streak: newStreak,
              hadPriorMiss: hadMissOnChordRef.current,
            });
            setScorePoints((pts) => pts + pointsForHit(judgement, mult));
            setLastJudgement((prevJ) => ({ text: judgement, token: (prevJ?.token ?? 0) + 1 }));
            const prevM = prev.chords[prev.cursor]?.measure ?? 1;
            const nextM = next.chords[next.cursor]?.measure ?? prevM;
            if (nextM > prevM && (nextM - 1) % 4 === 0 && next.stats.streak >= 4) {
              setPhraseSweepToken((t) => t + 1);
            }
            const milestone = milestoneForStreak(newStreak);
            if (milestone) {
              const label = mult >= 2 ? `${milestone} · ${mult}x` : milestone;
              setMilestoneToast((prevM) => ({ text: label, token: (prevM?.token ?? 0) + 1 }));
            }
          }
          if (next.cursor !== prev.cursor) {
            hadMissOnChordRef.current = false;
          }
          if (event.source === 'touch' && next.stats.hits > prev.stats.hits) {
            globalThis.__maestroHaptic?.('LIGHT');
          }
          if (prev.mode === 'wait' && (next.beat !== prev.beat || next.cursor !== prev.cursor)) {
            schedulerRef.current?.setClampedBeat(next.beat);
          }
          if (next.finished && !prev.finished) {
            schedulerRef.current?.pause();
          }
        }
        return;
      }

      if (event.kind === 'off') {
        const existing = holdTrails.current.get(event.pitch);
        if (existing && existing.source === event.source && existing.releasingAtMs === undefined) {
          existing.releasingAtMs = performance.now();
        }
        if (event.source !== 'mic') {
          pianoEngine.noteOff(event.pitch, undefined, 'user');
        }
        setUserPressedNotes((prev) => {
          if (!prev.has(event.pitch)) return prev;
          const next = new Set(prev);
          next.delete(event.pitch);
          return next;
        });
        if (scoreRef.current) {
          const prev = practiceStateRef.current;
          const next = dispatchPractice({ type: 'noteOff', pitch: event.pitch });
          if (next.cursor !== prev.cursor) {
            hadMissOnChordRef.current = false;
            const prevM = prev.chords[prev.cursor]?.measure ?? 1;
            const nextM = next.chords[next.cursor]?.measure ?? prevM;
            if (nextM > prevM && (nextM - 1) % 4 === 0 && next.stats.streak >= 4) {
              setPhraseSweepToken((t) => t + 1);
            }
          }
          if (next.beat !== prev.beat || next.cursor !== prev.cursor) {
            schedulerRef.current?.setClampedBeat(next.beat);
          }
          if (next.finished && !prev.finished) {
            schedulerRef.current?.pause();
          }
        }
        return;
      }

      pianoEngine.setSustain(event.down, undefined, 'user');
      setUserSustainDown(event.down);
    },
    [dispatchPractice],
  );

  const handleNoteInputRef = useRef(handleNoteInput);
  handleNoteInputRef.current = handleNoteInput;

  const togglePlay = useCallback(() => {
    const activeScore = scoreRef.current;
    if (!activeScore) return;
    const prev = practiceStateRef.current;
    if (prev.running) {
      dispatchPractice({ type: 'setRunning', running: false });
      schedulerRef.current?.pause();
      return;
    }

    void pianoEngine.unlockFromGesture();
    const wasFinished = prev.finished;
    const next = dispatchPractice({ type: 'setRunning', running: true });
    if (wasFinished) {
      clearCelebrationTimers();
      schedulerRef.current?.seekBeat(next.beat);
    }
    schedulerRef.current?.play();
  }, [dispatchPractice, clearCelebrationTimers]);

  const togglePlayRef = useRef(togglePlay);
  togglePlayRef.current = togglePlay;

  const shiftOctave = useCallback((delta: number) => {
    setOctaveShift((prev) => Math.max(-2, Math.min(2, prev + delta)));
  }, []);

  const shiftOctaveRef = useRef(shiftOctave);
  shiftOctaveRef.current = shiftOctave;

  useEffect(() => {
    if (!viewActive) return;
    return midiController.subscribe((event) => handleNoteInputRef.current(event));
  }, [midiController, viewActive]);

  useEffect(() => {
    if (!viewActive) return;
    registerNoteHandler((event) => handleNoteInputRef.current(event));
    registerMicGate(() => !headphonesModeRef.current && pianoEngine.isPlaybackSounding());
    return () => {
      registerNoteHandler(null);
      registerMicGate(null);
      schedulerRef.current?.pause();
      pianoEngine.stopAll();
      setUserPressedNotes(new Set());
      setUserSustainDown(false);
      dispatchPractice({ type: 'setRunning', running: false });
    };
  }, [registerNoteHandler, registerMicGate, viewActive, dispatchPractice]);

  useEffect(() => {
    if (!viewActive) return;
    return attachKeyboardInput({
      octaveShift: () => octaveShiftRef.current,
      onNote: (event) => handleNoteInputRef.current(event),
      onTogglePlay: () => togglePlayRef.current(),
      onShiftOctave: (delta) => shiftOctaveRef.current(delta),
    });
  }, [viewActive]);

  const handleRestart = useCallback(() => {
    if (!scoreRef.current) return;
    clearCelebrationTimers();
    schedulerRef.current?.pause();
    setScorePoints(0);
    setLastJudgement(null);
    setMilestoneToast(null);
    setPhraseSweepToken(0);
    setRecitalSummary(null);
    hadMissOnChordRef.current = false;
    hadLongHoldRef.current = false;
    const next = dispatchPractice({ type: 'reset' });
    schedulerRef.current?.seekBeat(next.beat);
  }, [dispatchPractice, clearCelebrationTimers]);

  const handleModeChange = useCallback(
    (mode: PracticeMode) => {
      dispatchPractice({ type: 'setMode', mode });
    },
    [dispatchPractice],
  );

  const handleHandChange = useCallback(
    (handFilter: HandFilter) => {
      dispatchPractice({ type: 'setHandFilter', handFilter });
    },
    [dispatchPractice],
  );

  const handleSeekBeat = useCallback(
    (beat: number) => {
      if (!scoreRef.current) return;
      clearCelebrationTimers();
      setRecitalSummary(null);
      dispatchPractice({ type: 'seek', beat });
      schedulerRef.current?.seekBeat(beat);
    },
    [dispatchPractice, clearCelebrationTimers],
  );

  const handlePreviewPitch = useCallback((pitch: number) => {
    void pianoEngine.unlockFromGesture();
    pianoEngine.noteOn(pitch, 88, undefined, 'user');
    window.setTimeout(() => {
      pianoEngine.noteOff(pitch, undefined, 'user');
    }, 320);
  }, []);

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

  const getLiveBeat = useCallback(() => {
    const state = practiceStateRef.current;
    if (state.running && state.mode !== 'wait' && schedulerRef.current) {
      return schedulerRef.current.getLiveBeat();
    }
    return state.beat;
  }, []);

  const getPlaybackPitches = useCallback(
    () => schedulerRef.current?.getActivePlaybackPitches() ?? new Map<number, Hand>(),
    [],
  );

  const getPlaybackSustain = useCallback(
    () => schedulerRef.current?.getPlaybackSustain() ?? false,
    [],
  );

  const pianoLayout = useMemo(() => {
    const { minMidi, maxMidi } = computePianoRange(
      rangeMode,
      score?.minPitch,
      score?.maxPitch,
      octaveShift,
    );
    return buildPianoLayout(minMidi, maxMidi);
  }, [rangeMode, score?.minPitch, score?.maxPitch, octaveShift]);

  const filteredEvents = useMemo(() => {
    if (!score) return [];
    if (practiceState.handFilter === 'BOTH') return score.events;
    return score.events.filter((ev) => ev.hand === practiceState.handFilter);
  }, [score, practiceState.handFilter]);

  const expectedNotes = useMemo(() => {
    if (!score) return [];
    return getExpectedNotes(practiceState);
  }, [score, practiceState]);

  const expectedPitches = useMemo(() => {
    if (practiceState.mode === 'listen' || practiceState.finished) return [];
    return expectedNotes.map((n) => n.pitch);
  }, [practiceState.mode, practiceState.finished, expectedNotes]);

  const kidPrompt = useMemo(
    () => deriveKidPrompt(practiceState, expectedNotes),
    [practiceState, expectedNotes],
  );

  const defaultBeatsPerMeasure = useMemo(() => {
    if (!score) return 4;
    const [num, den] = score.timeSignature;
    return Math.max(1, num * (4 / Math.max(1, den)));
  }, [score]);

  useEffect(() => {
    if (!score || practiceState.mode !== 'wait' || !practiceState.running || practiceState.finished) {
      return;
    }
    let intervalId = 0;
    const timeoutId = window.setTimeout(() => {
      setNudgeToken((n) => n + 1);
      intervalId = window.setInterval(() => {
        setNudgeToken((n) => n + 1);
      }, 3000);
    }, 1500);
    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId) window.clearInterval(intervalId);
    };
  }, [score, practiceState.mode, practiceState.running, practiceState.finished, nudgeResetKey]);

  useEffect(() => {
    if (!score) return;
    if (rangeMode !== 'kid' && rangeMode !== 'compact') return;

    const pitches =
      practiceState.mode === 'listen'
        ? filteredEvents
            .filter(
              (ev) =>
                ev.onset >= practiceState.beat - 0.1 &&
                ev.onset <= practiceState.beat + 1.2,
            )
            .map((ev) => ev.pitch)
        : expectedNotes.map((n) => n.pitch);

    if (pitches.length === 0) return;

    setOctaveShift((prev) => {
      const next = autoOctaveShiftForPitches(pitches, prev, rangeMode);
      return next !== prev ? next : prev;
    });
  }, [score, rangeMode, practiceState.mode, practiceState.beat, filteredEvents, expectedNotes]);

  const effectiveBpm = Math.max(1, Math.round(liveBpm * tempoScale));
  const totalAttempts =
    practiceState.stats.hits + practiceState.stats.misses + practiceState.stats.wrongNotes;
  const accuracyPct = getAccuracyPercent(practiceState.stats);
  const avgOffsetMs = getAverageOffsetMs(practiceState.stats);
  const hardestMeasure = getHardestMeasure(practiceState.stats);
  const totalMeasures = score ? Math.max(1, score.totalMeasures) : 1;

  const toddlerSpec = useMemo(() => findToddlerSongSpec(score?.id ?? null), [score?.id]);
  const thumbColors = useMemo(() => {
    if (toddlerSpec) {
      return getSongPreviewPitches(toddlerSpec, 4).map((p) => getKeyStickerColor(p).bg);
    }
    if (!score) return [];
    return score.events.slice(0, 4).map((ev) => getKeyStickerColor(ev.pitch).bg);
  }, [toddlerSpec, score]);

  const gardenFlowers = useMemo(() => {
    if (!score || !practiceState.finished) return [];
    return gardenFromGrades(score.events, practiceState.grades);
  }, [score, practiceState.finished, practiceState.grades]);

  const seedWindow = useMemo(() => {
    const chords = practiceState.chords;
    if (chords.length === 0) return [];
    const maxSeeds = computeSeedWindowLimit(viewportWidth);
    const offset = Math.min(8, Math.floor(maxSeeds / 3));
    const start =
      chords.length <= maxSeeds
        ? 0
        : Math.max(0, Math.min(chords.length - maxSeeds, practiceState.cursor - offset));
    return chords.slice(start, start + maxSeeds);
  }, [practiceState.chords, practiceState.cursor, viewportWidth]);

  const unopenedSaved = useMemo(() => {
    const openIds = new Set(sessionScores.map((s) => s.id));
    return savedScores.filter((row) => !openIds.has(`musescore:${row.scoreId}`));
  }, [sessionScores, savedScores]);

  const handleScoreDropdown = (value: string) => {
    if (!value) return;
    if (value.startsWith('saved:')) {
      onOpenSavedScore(value.slice(6));
      return;
    }
    const found = sessionScores.find((s) => s.id === value);
    if (found) onSelectScore(found);
  };

  const handleDrillHardest = () => {
    if (!score || hardestMeasure === null) return;
    clearCelebrationTimers();
    setTempoScale(0.75);
    setScorePoints(0);
    setLastJudgement(null);
    setMilestoneToast(null);
    setPhraseSweepToken(0);
    setRecitalSummary(null);
    hadMissOnChordRef.current = false;
    hadLongHoldRef.current = false;
    const loop = { enabled: true, startMeasure: hardestMeasure, endMeasure: hardestMeasure };
    dispatchPractice({ type: 'setLoop', loop });
    const reset = dispatchPractice({ type: 'reset' });
    schedulerRef.current?.updateConfig({ tempoScale: 0.75, loop });
    schedulerRef.current?.seekBeat(reset.beat);
    void pianoEngine.unlockFromGesture();
    dispatchPractice({ type: 'setRunning', running: true });
    schedulerRef.current?.play();
  };

  const cardSurface = darkMode
    ? 'bg-[#1f1a22] border-[#f3eaf0]/[0.08] text-[#f3eaf0]'
    : 'bg-[#fffdfb] border-[#2a1d22]/[0.08] text-[#2a1d22]';
  const drawerCard = darkMode
    ? 'rounded-[16px] border border-[#f3eaf0]/[0.08] bg-[#17131a] p-4'
    : 'rounded-[16px] border border-[#2a1d22]/[0.08] bg-[#fbf5f1] p-4';
  const segmentedTrack = darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]';
  const segmentedInactive = darkMode
    ? 'text-[#b9a9b4] hover:text-[#f3eaf0]'
    : 'text-[#6b5560] hover:text-[#2a1d22]';
  const segmentedActive = darkMode
    ? 'bg-[#1f1a22] text-[#f3eaf0]'
    : 'bg-[#fffdfb] text-[#2a1d22]';
  const secondaryText = darkMode ? 'text-[#b9a9b4]' : 'text-[#6b5560]';
  const mutedText = darkMode ? 'text-[#94838f]' : 'text-[#8a7680]';
  const hairlineBorder = darkMode ? 'border-[#f3eaf0]/[0.08]' : 'border-[#2a1d22]/[0.08]';
  const controlBtn = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#f3eaf0] hover:bg-[#352d3c]'
    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#2a1d22] hover:bg-[#ede0da]';
  const accentFill = darkMode
    ? 'bg-[#f06595] text-[#17131a] hover:bg-[#f47aa4]'
    : 'bg-[#d6336c] text-white hover:bg-[#be2a5e]';
  const accentText = darkMode ? 'text-[#f06595]' : 'text-[#d6336c]';
  const accentInput = darkMode ? 'accent-[#f06595]' : 'accent-[#d6336c]';
  const positiveText = darkMode ? 'text-[#4cc38a]' : 'text-[#16a34a]';

  const selectValue = score ? score.id : '';
  const songWiderThanKeys = Boolean(
    score && (score.minPitch < pianoLayout.minMidi || score.maxPitch > pianoLayout.maxMidi),
  );
  const showBiggerKeys = Boolean(
    score &&
      !songWiderThanKeys &&
      (rangeMode === 'auto' || rangeMode === '61' || rangeMode === '88') &&
      pianoLayout.whiteCount > 16,
  );

  const renderKeyboard = (flushTop: boolean) => (
    <PianoKeyboard
      layout={pianoLayout}
      rangeMode={rangeMode}
      onRangeModeChange={handleManualRangeModeChange}
      octaveShift={octaveShift}
      onOctaveShift={shiftOctave}
      userPressedNotes={userPressedNotes}
      expectedNotes={practiceState.mode === 'listen' || practiceState.finished ? [] : expectedNotes}
      getPlaybackPitches={getPlaybackPitches}
      getPlaybackSustain={getPlaybackSustain}
      userSustainDown={userSustainDown}
      audioStatus={audioStatus}
      onNoteOn={handlePianoNoteOn}
      onNoteOff={handlePianoNoteOff}
      darkMode={darkMode}
      colorMode={colorMode}
      showKeyStickers={true}
      flushTop={flushTop}
      nudgeToken={nudgeToken}
      wiggleToken={wiggleToken}
    />
  );

  return (
    <div
      className={
        showSettings
          ? 'mx-auto flex w-full max-w-[1440px] flex-col gap-3'
          : 'mx-auto flex h-full w-full max-w-[1440px] flex-1 min-h-0 flex-col gap-2 overflow-hidden'
      }
    >
      {showSettings ? (
        <section className={`rounded-[20px] border p-5 ${cardSurface}`}>
          <div className={`mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3 ${hairlineBorder}`}>
            <div>
              <h2 className="text-base font-semibold">Studio settings</h2>
              <p className={`text-xs ${mutedText}`}>
                Practice mode, keyboard range, audio, MIDI, and microphone
              </p>
            </div>
            <div className="flex items-center gap-2">
              {onToggleDarkMode ? (
                <button
                  type="button"
                  onClick={onToggleDarkMode}
                  className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-3 text-[13px] font-medium transition-colors duration-150 ${controlBtn}`}
                >
                  {darkMode ? (
                    <Sun className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                  ) : (
                    <Moon className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                  )}
                  <span>{darkMode ? 'Day' : 'Night'}</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={closeSettings}
                aria-label="Close settings"
                className={`inline-flex h-10 w-10 items-center justify-center rounded-[12px] border transition-colors duration-150 ${controlBtn}`}
              >
                <X className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className={`space-y-4 ${drawerCard}`}>
              <div>
                <div className="mb-1.5 text-xs font-medium">Practice mode</div>
                <div className={`inline-flex flex-wrap items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                  {GROWNUP_PRACTICE_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleModeChange(m.id)}
                      className={`h-8 rounded-[8px] px-2.5 text-xs font-medium transition-colors duration-150 ${
                        practiceState.mode === m.id ? segmentedActive : segmentedInactive
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-medium">View</div>
                <div className={`inline-flex items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                  {LAYOUT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setViewLayout(opt.id)}
                      className={`h-8 rounded-[8px] px-2.5 text-xs font-medium transition-colors duration-150 ${
                        viewLayout === opt.id ? segmentedActive : segmentedInactive
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-medium">
                  <span>Key size</span>
                  {(rangeMode === 'kid' || rangeMode === 'compact') && (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={octaveShift <= -2}
                        onClick={() => shiftOctave(-1)}
                        className={`rounded-[8px] border px-2 py-0.5 font-mono text-[11px] font-medium disabled:opacity-40 ${controlBtn}`}
                      >
                        -8va
                      </button>
                      <button
                        type="button"
                        disabled={octaveShift >= 2}
                        onClick={() => shiftOctave(1)}
                        className={`rounded-[8px] border px-2 py-0.5 font-mono text-[11px] font-medium disabled:opacity-40 ${controlBtn}`}
                      >
                        +8va
                      </button>
                    </div>
                  )}
                </div>
                <div className={`inline-flex flex-wrap items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                  {KEY_SIZE_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() => handleManualRangeModeChange(opt.mode)}
                      className={`h-8 rounded-[8px] px-2.5 text-xs font-medium transition-colors duration-150 ${
                        rangeMode === opt.mode ? segmentedActive : segmentedInactive
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-medium">Hand focus</div>
                <div className={`inline-flex items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                  {HAND_OPTIONS.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => handleHandChange(h.id)}
                      className={`h-8 rounded-[8px] px-2.5 text-xs font-medium transition-colors duration-150 ${
                        practiceState.handFilter === h.id ? segmentedActive : segmentedInactive
                      }`}
                    >
                      {h.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-xs font-medium">Note colors</div>
                <div className={`inline-flex items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                  {COLOR_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setColorMode(opt.id)}
                      className={`h-8 rounded-[8px] px-2.5 text-xs font-medium transition-colors duration-150 ${
                        colorMode === opt.id ? segmentedActive : segmentedInactive
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {(sessionScores.length > 0 || unopenedSaved.length > 0) && (
                <div>
                  <div className="mb-1.5 text-xs font-medium">Switch score</div>
                  <select
                    aria-label="Open score"
                    value={selectValue}
                    disabled={scoreBusy}
                    onChange={(e) => handleScoreDropdown(e.target.value)}
                    className={`h-10 w-full truncate rounded-[12px] border px-3 text-xs font-medium focus:outline-none ${
                      darkMode
                        ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0]'
                        : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22]'
                    }`}
                  >
                    {!score || score.id.startsWith('toddler:') ? (
                      <option value="">Choose uploaded or saved score</option>
                    ) : null}
                    {sessionScores.length > 0 ? (
                      <optgroup label="Opened">
                        {sessionScores.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {unopenedSaved.length > 0 ? (
                      <optgroup label="Saved library">
                        {unopenedSaved.map((row) => (
                          <option key={row.scoreId} value={`saved:${row.scoreId}`}>
                            {row.title}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </div>
              )}
            </div>

            <div className={`space-y-4 ${drawerCard}`}>
              <div>
                <div className="flex items-center justify-between text-xs font-medium">
                  <span>
                    Tempo (<span className="font-mono tabular-nums">{effectiveBpm}</span> BPM)
                  </span>
                  <span className={`font-mono tabular-nums ${accentText}`}>
                    {Math.round(tempoScale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={1.4}
                  step={0.05}
                  value={tempoScale}
                  onChange={(e) => setTempoScale(Number(e.target.value))}
                  className={`mt-2 w-full ${accentInput}`}
                />
                <div className={`mt-1 flex items-center justify-between font-mono text-[11px] tabular-nums ${mutedText}`}>
                  <span>40%</span>
                  <button
                    type="button"
                    onClick={() => setTempoScale(1)}
                    className={`font-sans text-[11px] font-medium transition-colors duration-150 ${
                      darkMode ? 'hover:text-[#f3eaf0]' : 'hover:text-[#2a1d22]'
                    }`}
                  >
                    Reset 100%
                  </button>
                  <span>140%</span>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">Metronome click</span>
                <input
                  type="checkbox"
                  checked={metronomeOn}
                  onChange={(e) => setMetronomeOn(e.target.checked)}
                  className={`h-4 w-4 ${accentInput}`}
                />
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium">Guide piano</div>
                  <div className={`text-[11px] ${mutedText}`}>
                    {micActive && !headphonesMode
                      ? 'Use headphones to hear reference notes while the mic is listening.'
                      : 'Plays reference notes in Keep time mode'}
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={micActive && !headphonesMode}
                  checked={audibleGuide}
                  onChange={(e) => setGuideSoundOn(e.target.checked)}
                  className={`h-4 w-4 ${accentInput}`}
                />
              </div>

              <div>
                <div className="text-xs font-medium">Voice</div>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {VOICE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setVoice(opt.id)}
                      className={`h-9 rounded-[12px] border px-2 text-[11px] font-medium transition-colors duration-150 ${
                        voice === opt.id
                          ? darkMode
                            ? 'border-[#f06595]/60 bg-[#2a2430] text-[#f3eaf0]'
                            : 'border-[#d6336c]/50 bg-[#fffdfb] text-[#d6336c]'
                          : controlBtn
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="inline-flex items-center gap-2">
                    <Volume2 className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                    Volume
                  </span>
                  <span className="font-mono text-xs tabular-nums">{Math.round(volume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  className={`mt-2 w-full ${accentInput}`}
                />
              </div>

              <div className={`space-y-2 border-t pt-3 ${hairlineBorder}`}>
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-xs font-medium">
                    <Repeat className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                    <span>Measure loop</span>
                  </label>
                  <input
                    type="checkbox"
                    disabled={!score}
                    checked={practiceState.loop.enabled}
                    onChange={(e) =>
                      dispatchPractice({
                        type: 'setLoop',
                        loop: { enabled: e.target.checked },
                      })
                    }
                    className={`h-4 w-4 ${accentInput}`}
                  />
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className={mutedText}>Bars</span>
                  <input
                    type="number"
                    min={1}
                    max={totalMeasures}
                    disabled={!score}
                    value={practiceState.loop.startMeasure}
                    onChange={(e) =>
                      dispatchPractice({
                        type: 'setLoop',
                        loop: { startMeasure: Number(e.target.value) || 1 },
                      })
                    }
                    className={`h-9 w-16 rounded-[12px] border px-2 font-mono text-xs tabular-nums ${
                      darkMode
                        ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0]'
                        : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22]'
                    }`}
                  />
                  <span className={mutedText}>to</span>
                  <input
                    type="number"
                    min={practiceState.loop.startMeasure}
                    max={totalMeasures}
                    disabled={!score}
                    value={practiceState.loop.endMeasure}
                    onChange={(e) =>
                      dispatchPractice({
                        type: 'setLoop',
                        loop: { endMeasure: Number(e.target.value) || totalMeasures },
                      })
                    }
                    className={`h-9 w-16 rounded-[12px] border px-2 font-mono text-xs tabular-nums ${
                      darkMode
                        ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0]'
                        : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22]'
                    }`}
                  />
                </div>
              </div>

              <div className={`border-t pt-3 ${hairlineBorder}`}>
                <button
                  type="button"
                  disabled={!score}
                  onClick={() => score && onExportPdf(score)}
                  className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-[12px] border px-3 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${controlBtn}`}
                >
                  <FileDown className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                  <span>Export sheet music PDF</span>
                </button>
              </div>
            </div>

            <div className={`space-y-4 ${drawerCard}`}>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-2 text-xs font-medium">
                      <Usb className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                      MIDI keyboard
                    </div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      {midiDevices.length > 0
                        ? midiDevices.map((d) => d.name).join(', ')
                        : midiState === 'denied'
                          ? 'Permission denied'
                          : midiState === 'unsupported'
                            ? 'Web MIDI unsupported'
                            : midiState === 'ready'
                              ? 'No MIDI input connected'
                              : 'Not connected'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onConnectMidi()}
                    className={`h-9 rounded-[12px] border px-3 text-xs font-medium transition-colors duration-150 ${controlBtn}`}
                  >
                    Scan USB
                  </button>
                </div>
                {globalThis.__maestroNativeMidi && (
                  <button
                    type="button"
                    className={`h-9 rounded-[12px] border px-3 text-xs font-medium ${controlBtn}`}
                    onClick={() => onConnectMidi(true)}
                  >
                    Pair Bluetooth MIDI
                  </button>
                )}
                {midiDevices.length > 0 && (
                  <p className={`text-xs ${mutedText}`}>
                    {lastMidiNote === null
                      ? 'Play a piano key to test MIDI input.'
                      : `Received MIDI note · ${midiToPitchName(lastMidiNote)}`}
                  </p>
                )}
                {midiDevices.length === 0 ? (
                  <p className={`text-[11px] leading-snug ${mutedText}`}>
                    {midiController.getScanMessage() ||
                      'Connect the piano’s USB MIDI port to your phone, then tap Scan USB.'}
                  </p>
                ) : null}
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium">Mute local sound for MIDI</div>
                  <div className={`text-[11px] ${mutedText}`}>
                    Avoid double audio with piano speakers
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={muteLocalForMidi}
                  onChange={(e) => onMuteLocalForMidi(e.target.checked)}
                  className={`h-4 w-4 ${accentInput}`}
                />
              </div>

              <div className={`space-y-2.5 border-t pt-3 ${hairlineBorder}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-2 text-xs font-medium">
                      <AudioLines className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                      Acoustic microphone
                    </div>
                    <div className={`mt-0.5 font-mono text-[11px] tabular-nums ${mutedText}`}>
                      {micActive
                        ? micPitch
                          ? `${micPitch.name} · ${micPitch.centsOff >= 0 ? '+' : ''}${micPitch.centsOff}¢`
                          : audioStatus.playbackSounding && !headphonesMode
                            ? 'Paused during playback'
                            : 'Listening'
                        : 'Off'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onToggleMic}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-[12px] px-3 text-xs font-medium transition-colors duration-150 ${
                      micActive
                        ? darkMode
                          ? 'bg-[#e5484d] text-white hover:bg-[#dc2626]'
                          : 'bg-[#dc2626] text-white hover:bg-[#b91c1c]'
                        : accentFill
                    }`}
                  >
                    {micActive ? (
                      <Mic className="h-4 w-4" strokeWidth={1.5} />
                    ) : (
                      <MicOff className="h-4 w-4" strokeWidth={1.5} />
                    )}
                    {micActive ? 'Stop' : 'Enable'}
                  </button>
                </div>

                <div>
                  <div className={`mb-1 flex items-center justify-between text-[11px] ${mutedText}`}>
                    <span>Input level</span>
                    <span className="font-mono tabular-nums">{Math.round(micLevel * 100)}%</span>
                  </div>
                  <div
                    className={`h-1.5 w-full overflow-hidden rounded-full ${segmentedTrack}`}
                  >
                    <div
                      className={`h-full rounded-full transition-[width] duration-75 ${
                        darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                      }`}
                      style={{ width: `${Math.round(micLevel * 100)}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-xs font-medium">
                    <Headphones className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                    Using headphones
                  </label>
                  <input
                    type="checkbox"
                    checked={headphonesMode}
                    onChange={(e) => setHeadphonesMode(e.target.checked)}
                    className={`h-4 w-4 ${accentInput}`}
                  />
                </div>

                {micError ? (
                  <p className={`text-[11px] font-medium ${darkMode ? 'text-[#e5484d]' : 'text-[#dc2626]'}`}>
                    {micError}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      ) : viewActive ? (
        <>
          <div
            className={`practice-transport shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-[16px] border p-1.5 sm:p-2 ${cardSurface}`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <button
                type="button"
                disabled={!score}
                onClick={togglePlay}
                aria-label={practiceState.running ? 'Pause' : 'Play'}
                className={`inline-flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-full transition-colors duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 ${accentFill}`}
              >
                {practiceState.running ? (
                  <Pause className="h-5 w-5 sm:h-6 sm:w-6 fill-current" strokeWidth={1.5} />
                ) : (
                  <Play className="h-5 w-5 sm:h-6 sm:w-6 fill-current" strokeWidth={1.5} />
                )}
              </button>

              {score ? (
                <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                  <div
                    className={`flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center overflow-hidden rounded-[12px] ${
                      darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]'
                    }`}
                  >
                    {toddlerSpec && artFailedId !== toddlerSpec.id ? (
                      <img
                        src={songArtUrl(toddlerSpec)}
                        alt={toddlerSpec.title}
                        className="h-full w-full object-cover"
                        onError={() => setArtFailedId(toddlerSpec.id)}
                      />
                    ) : thumbColors.length > 0 ? (
                      <div className="grid grid-cols-2 gap-1" aria-hidden="true">
                        {thumbColors.map((bg, idx) => (
                          <span
                            key={`${score.id}-thumb-${idx}`}
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: bg }}
                          />
                        ))}
                      </div>
                    ) : (
                      <Music2 className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                    )}
                  </div>
                  <span className="truncate text-[14px] sm:text-[15px] font-semibold">{score.title}</span>
                </div>
              ) : (
                <span className="truncate text-[14px] sm:text-[15px] font-semibold">Ready to play</span>
              )}

              <button
                type="button"
                disabled={!score}
                onClick={handleRestart}
                title="Start song over"
                aria-label="Restart song"
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 ${controlBtn}`}
              >
                <RotateCcw className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <div className={`inline-flex items-center rounded-[12px] p-1 ${segmentedTrack}`}>
                <button
                  type="button"
                  onClick={() => handleModeChange('wait')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-150 ${
                    practiceState.mode === 'wait' ? segmentedActive : segmentedInactive
                  }`}
                >
                  <HandIcon className="h-4 w-4" strokeWidth={1.5} />
                  <span>Play along</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('listen')}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-150 ${
                    practiceState.mode === 'listen' ? segmentedActive : segmentedInactive
                  }`}
                >
                  <Ear className="h-4 w-4" strokeWidth={1.5} />
                  <span>Listen</span>
                </button>
                {practiceState.mode === 'tempo' ? (
                  <button
                    type="button"
                    onClick={() => handleModeChange('tempo')}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium transition-colors duration-150 ${segmentedActive}`}
                  >
                    <span>Keep time</span>
                  </button>
                ) : null}
              </div>

              <div
                role="group"
                aria-label="View layout"
                className={`inline-flex items-center rounded-[12px] p-1 ${segmentedTrack}`}
              >
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setViewLayout(opt.id)}
                    aria-pressed={viewLayout === opt.id}
                    className={`inline-flex h-8 items-center rounded-[8px] px-2.5 text-[13px] font-medium transition-colors duration-150 ${
                      viewLayout === opt.id ? segmentedActive : segmentedInactive
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {score && songWiderThanKeys ? (
                <button
                  type="button"
                  onClick={() => handleManualRangeModeChange('auto')}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[12px] border px-2.5 text-xs font-medium transition-colors duration-150 ${controlBtn}`}
                >
                  <Maximize2 className={`h-3.5 w-3.5 ${secondaryText}`} strokeWidth={1.5} />
                  <span>Fit song</span>
                </button>
              ) : showBiggerKeys ? (
                <button
                  type="button"
                  onClick={() => handleManualRangeModeChange('compact')}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[12px] border px-2.5 text-xs font-medium transition-colors duration-150 ${controlBtn}`}
                >
                  <Minimize2 className={`h-3.5 w-3.5 ${secondaryText}`} strokeWidth={1.5} />
                  <span>Bigger keys</span>
                </button>
              ) : null}
            </div>
          </div>

          {score ? (
            <div
              className={`practice-cue h-11 sm:h-12 shrink-0 flex flex-nowrap items-center justify-between gap-2 overflow-hidden rounded-[14px] border px-3 ${cardSurface}`}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center">
                  {kidPrompt.targetNote && !practiceState.finished && practiceState.mode !== 'listen' ? (
                    <span
                      style={{
                        backgroundColor: kidPrompt.targetNote.bg,
                        color: kidPrompt.targetNote.text,
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ring-2 ring-white"
                    >
                      {kidPrompt.targetNote.letter}
                    </span>
                  ) : practiceState.finished ? (
                    <CheckCircle2 className={`h-4 w-4 ${positiveText}`} strokeWidth={1.5} />
                  ) : (
                    <Music2 className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                  )}
                </span>

                <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-hidden whitespace-nowrap">
                  <span className="truncate text-[14px] sm:text-[15px] font-semibold leading-none">
                    {kidPrompt.headline}
                  </span>
                  {kidPrompt.cheerBadge ? (
                    <span className={`hidden md:inline shrink-0 text-[13px] font-medium leading-none ${positiveText}`}>
                      {kidPrompt.cheerBadge}
                    </span>
                  ) : null}
                  {practiceState.stats.streak >= 3 && !practiceState.finished && practiceState.mode !== 'listen' ? (
                    <span
                      key={`cue-combo-${lastJudgement?.token ?? practiceState.stats.streak}`}
                      className={`combo-pop shrink-0 inline-flex h-6 items-center gap-1 rounded-full border px-2 font-mono text-[12px] font-semibold tabular-nums ${
                        darkMode
                          ? 'border-[#f06595]/35 bg-[#f06595]/10 text-[#f06595]'
                          : 'border-[#d6336c]/25 bg-[#d6336c]/10 text-[#d6336c]'
                      }`}
                    >
                      <span>{practiceState.stats.streak} combo</span>
                      {multiplierForStreak(practiceState.stats.streak) >= 2 ? (
                        <span>· {multiplierForStreak(practiceState.stats.streak)}x</span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              </div>

              <div
                className="flex min-w-0 max-w-[42%] sm:max-w-[48%] flex-nowrap items-center justify-end gap-1 overflow-hidden"
                aria-label="Song progress"
              >
                {seedWindow.map((chord) => {
                  const hitNote = chord.notes.find(
                    (n) => practiceState.grades[n.id]?.status === 'hit',
                  );
                  if (hitNote) {
                    return (
                      <ChromaFlower
                        key={chord.index}
                        color={getKeyStickerColor(hitNote.pitch).bg}
                        size={10}
                        className="shrink-0"
                      />
                    );
                  }
                  return (
                    <span
                      key={chord.index}
                      className={`h-[10px] w-[10px] shrink-0 rounded-full border ${
                        darkMode
                          ? 'border-[#f3eaf0]/20 bg-[#2a2430]'
                          : 'border-[#2a1d22]/15 bg-[#f6ebe6]'
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          ) : null}

          {!score ? (
            <div className="flex flex-1 min-h-0 flex-col justify-between gap-2 overflow-hidden">
              <div className={`flex flex-1 min-h-0 flex-col items-center justify-center rounded-[20px] border px-6 py-6 text-center ${cardSurface}`}>
                <h2 className="text-xl font-semibold">Ready at the bench</h2>
                <p className={`mt-2 max-w-md text-xs leading-relaxed ${mutedText}`}>
                  Pick a starter song, open a saved score, or load the bundled sample piece
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={sampleLoading}
                    onClick={() => void onLoadSample()}
                    className={`inline-flex h-10 items-center gap-2 rounded-[12px] px-4 text-[13px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${accentFill}`}
                  >
                    {sampleLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                    ) : (
                      <Play className="h-4 w-4" strokeWidth={1.5} />
                    )}
                    <span>Load sample</span>
                  </button>
                  <button
                    type="button"
                    onClick={onGoToLibrary}
                    className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-4 text-[13px] font-medium transition-colors duration-150 ${controlBtn}`}
                  >
                    <Library className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                    <span>Browse songs</span>
                  </button>
                </div>
              </div>

              {renderKeyboard(false)}
            </div>
          ) : (
            <div className="relative flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
              {viewLayout === 'notation' ? (
                <>
                  <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
                    <GrandStaff
                      score={score}
                      events={filteredEvents}
                      grades={practiceState.grades}
                      loop={practiceState.loop}
                      getLiveBeat={getLiveBeat}
                      onSeekBeat={handleSeekBeat}
                      onPreviewPitch={handlePreviewPitch}
                      darkMode={darkMode}
                      colorMode={colorMode}
                      compact={true}
                    />
                  </div>
                  {renderKeyboard(false)}
                </>
              ) : (
                <>
                  {viewLayout === 'combined' ? (
                    <div className="flex shrink-0 h-[34%] min-h-0 flex-col overflow-hidden">
                      <GrandStaff
                        score={score}
                        events={filteredEvents}
                        grades={practiceState.grades}
                        loop={practiceState.loop}
                        getLiveBeat={getLiveBeat}
                        onSeekBeat={handleSeekBeat}
                        onPreviewPitch={handlePreviewPitch}
                        darkMode={darkMode}
                        colorMode={colorMode}
                        compact={true}
                      />
                    </div>
                  ) : null}

                  <div className={`flex flex-1 min-h-0 flex-col overflow-hidden rounded-[16px] sm:rounded-[20px] border ${hairlineBorder}`}>
                    <div className="flex flex-1 min-h-0 w-full flex-col overflow-hidden">
                      <FallingNotesCanvas
                        holdTrails={holdTrails.current}
                        pressedPitches={userPressedNotes}
                        events={filteredEvents}
                        layout={pianoLayout}
                        timeSignatures={score.timeSignatures}
                        defaultBeatsPerMeasure={defaultBeatsPerMeasure}
                        grades={practiceState.grades}
                        getLiveBeat={getLiveBeat}
                        darkMode={darkMode}
                        colorMode={colorMode}
                        onColorModeChange={setColorMode}
                        flushBottom
                        hideToolbar={colorMode === 'rainbow'}
                        canShiftOctave={rangeMode === 'kid' || rangeMode === 'compact'}
                        octaveShift={octaveShift}
                        onOctaveShift={shiftOctave}
                        expectedPitches={expectedPitches}
                        playfulMode={colorMode === 'rainbow'}
                        lookaheadOverride={tempoScale <= 0.7 ? 8 : 6}
                        streak={practiceState.stats.streak}
                        bestStreak={practiceState.stats.bestStreak}
                        scorePoints={scorePoints}
                        lastJudgement={lastJudgement}
                        milestoneText={milestoneToast}
                        phraseSweepToken={phraseSweepToken}
                      />
                    </div>

                    {renderKeyboard(true)}
                  </div>
                </>
              )}

              {practiceState.finished ? (() => {
                const stampedCharm = recitalSummary
                  ? PASSPORT_CHARMS.find((c) => c.id === recitalSummary.stampedCharmId) ?? null
                  : null;
                const roundedAccuracy = Math.max(0, Math.min(100, Math.round(accuracyPct)));
                const bestDeltaPct =
                  recitalSummary?.isNewBestAccuracy && recitalSummary.previousBestAccuracy !== null
                    ? roundedAccuracy - recitalSummary.previousBestAccuracy
                    : null;
                const headline =
                  practiceState.mode === 'listen'
                    ? kidPrompt.headline
                    : (recitalSummary?.headline ?? 'Song finished');
                const metricSurface = darkMode
                  ? 'border-[#f3eaf0]/[0.08] bg-[#17131a]'
                  : 'border-[#2a1d22]/[0.08] bg-[#fbf5f1]';

                return (
                  <div
                    className={`absolute inset-0 z-20 flex items-center justify-center rounded-[16px] p-3 backdrop-blur-[2px] ${
                      darkMode ? 'bg-[#17131a]/60' : 'bg-[#fbf5f1]/60'
                    }`}
                  >
                    <div
                      className={`flex max-h-full w-full max-w-xl flex-col items-center gap-4 overflow-y-auto rounded-[20px] border p-6 text-center ${cardSurface}`}
                    >
                      {recitalSummary ? (
                        <MelodyStars
                          stars={recitalSummary.starsEarned}
                          size={34}
                          darkMode={darkMode}
                          animated={true}
                        />
                      ) : null}

                      <div className="flex flex-col items-center gap-1">
                        <p className={`text-xs font-medium ${secondaryText}`}>{score.title}</p>
                        <h3 className="text-[20px] font-semibold tracking-tight">{headline}</h3>
                        {recitalSummary?.subline ? (
                          <p className={`text-sm ${secondaryText}`}>{recitalSummary.subline}</p>
                        ) : null}
                      </div>

                      <div className="grid w-full grid-cols-3 gap-2.5">
                        <div className={`flex flex-col items-center justify-center gap-1 rounded-[14px] border px-3 py-2.5 ${metricSurface}`}>
                          <span className={`text-[11px] font-medium ${mutedText}`}>Mastery</span>
                          <MasteryRing accuracyPct={accuracyPct} darkMode={darkMode} size={30} />
                          {bestDeltaPct !== null && bestDeltaPct > 0 ? (
                            <span className={`font-mono text-[11px] font-medium tabular-nums ${positiveText}`}>
                              +{bestDeltaPct}% best
                            </span>
                          ) : null}
                        </div>

                        <div className={`flex flex-col items-center justify-center gap-1 rounded-[14px] border px-3 py-2.5 ${metricSurface}`}>
                          <span className={`text-[11px] font-medium ${mutedText}`}>Smooth streak</span>
                          <span className="font-mono text-lg font-semibold tabular-nums">
                            {practiceState.stats.bestStreak}
                          </span>
                        </div>

                        <div className={`flex flex-col items-center justify-center gap-1 rounded-[14px] border px-3 py-2.5 ${metricSurface}`}>
                          <span className={`text-[11px] font-medium ${mutedText}`}>Rank</span>
                          <span className={`font-mono text-lg font-semibold tabular-nums ${accentText}`}>
                            {totalAttempts > 0 && practiceState.mode !== 'listen'
                              ? computeSongRank(accuracyPct)
                              : '-'}
                          </span>
                        </div>
                      </div>

                      {recitalSummary && stampedCharm ? (
                        <div
                          className={`animate-stamp-drop flex w-full items-center justify-between gap-3 rounded-[14px] border px-3.5 py-3 text-left ${metricSurface}`}
                          style={{ animationDelay: '340ms' }}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div
                              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border"
                              style={{
                                backgroundColor: `${stampedCharm.color}1a`,
                                borderColor: `${stampedCharm.color}45`,
                              }}
                            >
                              <PassportCharmIcon
                                charmId={stampedCharm.id}
                                color={stampedCharm.color}
                                size={24}
                              />
                            </div>
                            <div className="min-w-0">
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                  recitalSummary.isNewCharm
                                    ? darkMode
                                      ? 'bg-[#4cc38a]/15 text-[#4cc38a]'
                                      : 'bg-[#16a34a]/10 text-[#16a34a]'
                                    : darkMode
                                      ? 'bg-[#f3eaf0]/[0.08] text-[#b9a9b4]'
                                      : 'bg-[#2a1d22]/[0.06] text-[#6b5560]'
                                }`}
                              >
                                {recitalSummary.isNewCharm ? 'New passport stamp' : 'Passport stamped'}
                              </span>
                              <p className="mt-0.5 truncate text-sm font-semibold">{stampedCharm.name}</p>
                              <p className={`truncate text-xs ${secondaryText}`}>
                                {stampedCharm.description}
                              </p>
                            </div>
                          </div>
                          <span className={`shrink-0 font-mono text-xs tabular-nums ${secondaryText}`}>
                            {recitalSummary.earnedCharmsCount}/{PASSPORT_CHARMS.length} charms ·{' '}
                            {recitalSummary.litDaysCount}/7 days
                          </span>
                        </div>
                      ) : null}

                      {gardenFlowers.length > 0 ? (
                        <div className="flex flex-wrap items-center justify-center gap-1.5">
                          {gardenFlowers.map((flower, idx) => (
                            <ChromaFlower
                              key={flower.id}
                              color={flower.color}
                              size={20}
                              className="animate-garden-grow shrink-0"
                              style={{ animationDelay: `${(idx % 6) * 40}ms` }}
                            />
                          ))}
                        </div>
                      ) : null}

                      <div className={`flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums ${mutedText}`}>
                        <span>
                          {practiceState.stats.hits}/{Math.max(1, practiceState.chords.length)} notes
                        </span>
                        <span>Score {scorePoints.toLocaleString()}</span>
                        <span>
                          Avg offset{' '}
                          {practiceState.stats.offsetsMs.length > 0
                            ? `${avgOffsetMs >= 0 ? '+' : ''}${avgOffsetMs} ms`
                            : 'N/A'}
                        </span>
                        <span>
                          Hardest bar {hardestMeasure !== null ? hardestMeasure : 'None'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={handleRestart}
                          className={`inline-flex h-10 items-center gap-2 rounded-[12px] px-4 text-[13px] font-medium transition-colors duration-150 active:scale-[0.97] ${accentFill}`}
                        >
                          <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
                          <span>Play again</span>
                        </button>
                        <button
                          type="button"
                          onClick={onGoToLibrary}
                          className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-4 text-[13px] font-medium transition-colors duration-150 ${controlBtn}`}
                        >
                          <Library className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                          <span>Choose a song</span>
                        </button>
                        {hardestMeasure !== null ? (
                          <button
                            type="button"
                            onClick={handleDrillHardest}
                            className={`inline-flex h-10 items-center gap-2 rounded-[12px] border px-4 text-[13px] font-medium transition-colors duration-150 ${controlBtn}`}
                          >
                            <Repeat className={`h-4 w-4 ${secondaryText}`} strokeWidth={1.5} />
                            <span>Drill bar {hardestMeasure}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })() : null}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
