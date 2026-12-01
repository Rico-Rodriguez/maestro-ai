import { useCallback, useEffect, useRef, useState } from 'react';
import { Library, Mic, MicOff, Music2, SlidersHorizontal, X, Zap } from 'lucide-react';
import { pianoEngine, type AudioEngineStatus } from './audio/piano-engine';
import LibraryView, { type MuseScoreController } from './components/LibraryView';
import NoteRushView from './components/NoteRushView';
import PracticeStudio from './components/PracticeStudio';
import { MicInputController } from './input/mic-adapter';
import { MidiInputController } from './input/midi-adapter';
import type {
  MicPitchReading,
  MidiAccessState,
  MidiDeviceInfo,
  NoteInput,
} from './input/types';
import { readPracticeMidi } from './music/midi-parser';
import { DEFAULT_TODDLER_SCORE } from './music/toddler-songs';
import type { Score } from './music/types';
import { useMuseScorePaste } from './musescore-paste';
import { renderScorePdf } from './score-pdf.mjs';

type AppTab = 'practice' | 'library' | 'note-rush';

function PianoMark() {
  return (
    <svg
      viewBox="0 0 20 20"
      width="20"
      height="20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1.75"
        y="3.25"
        width="16.5"
        height="13.5"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <line x1="7.25" y1="3.5" x2="7.25" y2="16.5" stroke="currentColor" strokeWidth="1.2" />
      <line x1="12.75" y1="3.5" x2="12.75" y2="16.5" stroke="currentColor" strokeWidth="1.2" />
      <rect x="5.75" y="3.5" width="3" height="7.5" rx="0.75" fill="currentColor" />
      <rect x="11.25" y="3.5" width="3" height="7.5" rx="0.75" fill="currentColor" />
    </svg>
  );
}

function pdfFileName(title: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim() || 'score';
  return `${cleaned}.pdf`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

function downloadScorePdf(score: Score): void {
  const bytes = renderScorePdf(score);
  const filename = pdfFileName(score.title);
  if (globalThis.__maestroShareFile) {
    void globalThis.__maestroShareFile({
      filename,
      mimeType: 'application/pdf',
      base64: uint8ToBase64(bytes),
    });
    return;
  }
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [tab, setTab] = useState<AppTab>('library');
  const [muteLocalForMidi, setMuteLocalForMidi] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [sessionScores, setSessionScores] = useState<Score[]>([]);
  const [activeScore, setActiveScore] = useState<Score | null>(DEFAULT_TODDLER_SCORE);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const [midiController] = useState(() => new MidiInputController());
  const [midiState, setMidiState] = useState<MidiAccessState>('unknown');
  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);
  const [midiNotice, setMidiNotice] = useState<string | null>(null);

  const [micController] = useState(() => new MicInputController());
  const [micActive, setMicActive] = useState(false);
  const [micPitch, setMicPitch] = useState<MicPitchReading | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const [audioStatus, setAudioStatus] = useState<AudioEngineStatus>(() =>
    pianoEngine.getStatus(),
  );

  const noteHandlerRef = useRef<((event: NoteInput) => void) | null>(null);
  const micGateRef = useRef<(() => boolean) | null>(null);
  const micStarting = useRef(false);

  const registerNoteHandler = useCallback((handler: ((event: NoteInput) => void) | null) => {
    noteHandlerRef.current = handler;
  }, []);

  const registerMicGate = useCallback((gate: (() => boolean) | null) => {
    micGateRef.current = gate;
  }, []);

  useEffect(() => {
    document.body.style.backgroundColor = darkMode ? '#17131a' : '#fbf5f1';
    document.body.style.color = darkMode ? '#f3eaf0' : '#2a1d22';
    void globalThis.__maestroSetSystemBars?.(darkMode)?.catch?.(() => {});
  }, [darkMode]);

  useEffect(() => {
    const unlock = () => {
      void pianoEngine.unlockFromGesture();
    };
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  useEffect(() => {
    return pianoEngine.subscribeStatus(setAudioStatus);
  }, []);

  useEffect(() => {
    const unsub = midiController.onStateChange((nextState, nextDevices) => {
      setMidiState(nextState);
      setMidiDevices(nextDevices);
      if (nextDevices.length > 0) {
        setMidiNotice(null);
      }
    });
    void midiController.probeIfPermitted();
    return () => {
      unsub();
      midiController.dispose();
    };
  }, [midiController]);

  useEffect(() => {
    if (!midiNotice) return;
    const timer = window.setTimeout(() => setMidiNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [midiNotice]);

  useEffect(() => {
    return () => {
      micController.stop();
      void pianoEngine.setRecordingSession(false);
    };
  }, [micController]);

  const openScoreInPractice = useCallback((song: Score) => {
    if (!song.id.startsWith('toddler:')) {
      setSessionScores((prev) => {
        const idx = prev.findIndex((item) => item.id === song.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = song;
          return next;
        }
        return [song, ...prev];
      });
    }
    setActiveScore(song);
    setTab('practice');
    setShowSettings(false);
  }, []);

  const museScore = useMuseScorePaste({
    darkMode,
    readMidi: readPracticeMidi,
    onOpen: openScoreInPractice,
  }) as unknown as MuseScoreController;

  const handleLoadSample = useCallback(async () => {
    setSampleLoading(true);
    setSampleError(null);
    try {
      const baseUrl =
        (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
      const url = `${baseUrl}library/4197961.mid`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Sample download failed (${response.status})`);
      }
      const bytes = await response.arrayBuffer();
      const read = readPracticeMidi(bytes, "Merry-Go-Round of Life (Howl's Moving Castle).mid");
      if (!read.ok) {
        throw new Error('Sample MIDI file could not be parsed');
      }
      const sampleScore: Score = {
        ...read.song,
        id: 'sample:4197961',
        composer: 'Joe Hisaishi',
      };
      openScoreInPractice(sampleScore);
    } catch (err) {
      setSampleError(err instanceof Error ? err.message : 'Could not load sample score');
    } finally {
      setSampleLoading(false);
    }
  }, [openScoreInPractice]);

  const handleConnectMidi = useCallback(async (presentBluetooth = false) => {
    setMidiNotice(null);
    const state = await midiController.connect({ interactive: true, presentBluetooth });
    if (midiController.getDevices().length > 0) {
      setMidiNotice(null);
      return;
    }
    if (state === 'unsupported') {
      setMidiNotice(
        globalThis.__maestroNativeMidi
          ? 'MIDI unavailable on this device'
          : 'Web MIDI is not supported in this browser. Use Chrome, Edge, or the iOS app.',
      );
    } else if (state === 'denied') {
      setMidiNotice('MIDI permission denied. Check MIDI access in device or browser settings.');
    } else if (state === 'ready' && !presentBluetooth) {
      setMidiNotice(
        midiController.getScanMessage() ?? 'No USB MIDI input found. Connect the piano’s USB MIDI port with a data cable, then tap Scan USB again.',
      );
    }
  }, [midiController]);

  const handleToggleMic = useCallback(async () => {
    if (micStarting.current) return;
    if (micActive) {
      micController.stop();
      void pianoEngine.setRecordingSession(false);
      setMicActive(false);
      setMicPitch(null);
      setMicLevel(0);
      setMicError(null);
      return;
    }

    setMicError(null);
    setMicLevel(0);
    micStarting.current = true;
    try {
      if (!globalThis.__maestroNativeMic) {
        await pianoEngine.unlockFromGesture();
        await pianoEngine.setRecordingSession(true);
      }
      await micController.start({
        audioContext: pianoEngine.getContext() ?? undefined,
        onLevel: setMicLevel,
        onPitch: (reading) => setMicPitch(reading),
        onNote: (event) => noteHandlerRef.current?.(event),
        shouldGate: () =>
          micGateRef.current ? micGateRef.current() : pianoEngine.isPlaybackSounding(),
      });
      await pianoEngine.setRecordingSession(true);
      setMicActive(true);
      void pianoEngine.unlockFromGesture();
    } catch (err) {
      void pianoEngine.setRecordingSession(false);
      setMicActive(false);
      setMicPitch(null);
      setMicLevel(0);
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setMicError(
          globalThis.__maestroNativeMic
            ? 'Microphone permission denied. Enable it in iOS Settings under Maestro.'
            : 'Microphone permission denied. Allow mic access in browser settings.',
        );
      } else if (name === 'NotFoundError') {
        setMicError('No microphone found on this device');
      } else {
        setMicError(err instanceof Error ? err.message : 'Could not start microphone input');
      }
    } finally {
      micStarting.current = false;
    }
  }, [micActive, micController]);

  const handleExportPdf = useCallback((score: Score) => {
    setPdfNotice(null);
    try {
      downloadScorePdf(score);
    } catch (err) {
      setPdfNotice(err instanceof Error ? err.message : 'Could not generate PDF');
    }
  }, []);

  const hasDeviceActive = midiDevices.length > 0 || micActive;
  const isPracticeLocked = tab === 'practice' && !showSettings;

  const headerButtonClass = darkMode
    ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#f3eaf0] hover:bg-[#2a2430]'
    : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#2a1d22] hover:bg-[#f6ebe6]';

  const headerActiveClass = darkMode
    ? 'border-[#f06595] bg-[#f06595] text-[#17131a] hover:bg-[#f47aa4]'
    : 'border-[#d6336c] bg-[#d6336c] text-white hover:bg-[#be2a5e]';

  const mutedIconClass = darkMode ? 'text-[#b9a9b4]' : 'text-[#6b5560]';

  return (
    <div
      className={`w-full max-w-full overflow-x-clip flex flex-col transition-colors duration-150 ${
        isPracticeLocked ? 'practice-screen h-[100dvh] overflow-hidden' : 'min-h-[100dvh]'
      } ${darkMode ? 'bg-[#17131a] text-[#f3eaf0]' : 'bg-[#fbf5f1] text-[#2a1d22]'}`}
    >
      <header
        className={`sticky top-0 z-30 shrink-0 relative border-b ${
          darkMode
            ? 'border-[#f3eaf0]/[0.08] bg-[#17131a]/95'
            : 'border-[#2a1d22]/[0.08] bg-[#fbf5f1]/95'
        } backdrop-blur-sm`}
      >
        <div className="mx-auto flex h-14 max-w-[1440px] flex-nowrap items-center justify-between gap-1 px-2 sm:gap-3 sm:px-6">
          <button
            type="button"
            onClick={() => {
              setTab('library');
              setShowSettings(false);
            }}
            aria-label="Maestro Home"
            className="flex shrink-0 items-center gap-1.5 text-left sm:gap-2.5"
          >
            <PianoMark />
            <span className="hidden text-[15px] font-semibold leading-none tracking-[-0.01em] min-[430px]:inline sm:text-[17px]">
              Maestro
            </span>
          </button>

          <nav aria-label="Primary" className="flex shrink-0 items-center gap-1 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                setTab('library');
                setShowSettings(false);
              }}
              aria-current={tab === 'library' ? 'page' : undefined}
              className={`inline-flex h-10 items-center gap-1 rounded-[12px] border px-2 text-[12px] font-medium transition-colors duration-150 sm:gap-1.5 sm:px-3 sm:text-[13px] ${
                tab === 'library' ? headerActiveClass : headerButtonClass
              }`}
            >
              <Library
                className={`h-4 w-4 ${tab === 'library' ? 'text-current' : mutedIconClass}`}
                strokeWidth={1.5}
              />
              <span>Songs</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTab('practice');
                setShowSettings(false);
              }}
              aria-current={tab === 'practice' && !showSettings ? 'page' : undefined}
              className={`inline-flex h-10 items-center gap-1 rounded-[12px] border px-2 text-[12px] font-medium transition-colors duration-150 sm:gap-1.5 sm:px-3 sm:text-[13px] ${
                tab === 'practice' && !showSettings ? headerActiveClass : headerButtonClass
              }`}
            >
              <Music2
                className={`h-4 w-4 ${
                  tab === 'practice' && !showSettings ? 'text-current' : mutedIconClass
                }`}
                strokeWidth={1.5}
              />
              <span>Practice</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTab('note-rush');
                setShowSettings(false);
              }}
              aria-current={tab === 'note-rush' ? 'page' : undefined}
              className={`inline-flex h-10 items-center gap-1 rounded-[12px] border px-2 text-[12px] font-medium transition-colors duration-150 sm:gap-1.5 sm:px-3 sm:text-[13px] ${
                tab === 'note-rush' ? headerActiveClass : headerButtonClass
              }`}
            >
              <Zap
                className={`h-4 w-4 ${tab === 'note-rush' ? 'text-current' : mutedIconClass}`}
                strokeWidth={1.5}
              />
              <span className="sm:hidden">Rush</span>
              <span className="hidden sm:inline">Note Rush</span>
            </button>

            <button
              type="button"
              onClick={() => void handleToggleMic()}
              title={micActive ? 'Stop acoustic microphone' : 'Enable acoustic microphone'}
              aria-pressed={micActive}
              className={`inline-flex h-10 items-center gap-1.5 rounded-[12px] border px-2 text-[12px] font-medium transition-colors duration-150 sm:gap-2 sm:px-3 sm:text-[13px] ${
                micActive
                  ? darkMode
                    ? 'border-[#4cc38a]/40 bg-[#4cc38a]/10 text-[#4cc38a]'
                    : 'border-[#16a34a]/40 bg-[#16a34a]/10 text-[#16a34a]'
                  : headerButtonClass
              }`}
            >
              {micActive ? (
                <>
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                    }`}
                  />
                  <Mic className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span className="w-[52px] sm:w-[68px] truncate text-left font-mono text-xs tabular-nums">
                    {micPitch ? micPitch.name : 'Listening'}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`hidden min-[420px]:block h-1.5 w-6 overflow-hidden rounded-full ${
                      darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]'
                    }`}
                  >
                    <span
                      className={`block h-full rounded-full transition-[width] duration-75 ${
                        darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                      }`}
                      style={{ width: `${Math.round(micLevel * 100)}%` }}
                    />
                  </span>
                </>
              ) : (
                <>
                  <MicOff className={`h-4 w-4 ${mutedIconClass}`} strokeWidth={1.5} />
                  <span className="hidden sm:inline">Mic</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (tab !== 'practice') {
                  setTab('practice');
                  setShowSettings(true);
                } else {
                  setShowSettings((prev) => !prev);
                }
              }}
              title="Studio settings"
              aria-pressed={tab === 'practice' && showSettings}
              className={`inline-flex h-10 items-center gap-1.5 rounded-[12px] border px-2 text-[12px] font-medium transition-colors duration-150 sm:gap-2 sm:px-3 sm:text-[13px] ${
                showSettings && tab === 'practice'
                  ? darkMode
                    ? 'border-[#f06595]/60 bg-[#2a2430] text-[#f3eaf0]'
                    : 'border-[#d6336c]/50 bg-[#f6ebe6] text-[#2a1d22]'
                  : headerButtonClass
              }`}
            >
              <SlidersHorizontal className={`h-4 w-4 ${mutedIconClass}`} strokeWidth={1.5} />
              <span className="hidden sm:inline">Settings</span>
              {hasDeviceActive ? (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    darkMode ? 'bg-[#4cc38a]' : 'bg-[#16a34a]'
                  }`}
                />
              ) : null}
            </button>
          </nav>
        </div>

        {pdfNotice || micError || midiNotice ? (
          <div className="pointer-events-none absolute inset-x-0 top-full z-40">
            {pdfNotice ? (
              <div
                className={`pointer-events-auto border-b px-4 py-2 text-center text-xs font-medium ${
                  darkMode
                    ? 'border-[#e5484d]/30 bg-[#1f1a22] text-[#e5484d]'
                    : 'border-[#dc2626]/20 bg-[#fffdfb] text-[#dc2626]'
                }`}
              >
                {pdfNotice}
              </div>
            ) : null}
            {micError ? (
              <div
                className={`pointer-events-auto flex items-center justify-center gap-2 border-b px-4 py-2 text-xs font-medium ${
                  darkMode
                    ? 'border-[#e5484d]/30 bg-[#1f1a22] text-[#e5484d]'
                    : 'border-[#dc2626]/20 bg-[#fffdfb] text-[#dc2626]'
                }`}
              >
                <span>{micError}</span>
                <button
                  type="button"
                  onClick={() => setMicError(null)}
                  aria-label="Dismiss microphone notice"
                  className="rounded-[8px] p-1 hover:bg-black/5"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
            ) : null}
            {midiNotice ? (
              <div
                className={`pointer-events-auto flex items-center justify-center gap-2 border-b px-4 py-2 text-xs font-medium ${
                  darkMode
                    ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#b9a9b4]'
                    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#6b5560]'
                }`}
              >
                <span>{midiNotice}</span>
                <button
                  type="button"
                  onClick={() => setMidiNotice(null)}
                  aria-label="Dismiss MIDI notice"
                  className="rounded-[8px] p-1 hover:bg-black/5"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </header>

      <main
        className={
          isPracticeLocked
            ? 'practice-viewport-main flex flex-1 min-h-0 flex-col overflow-hidden px-2 py-2 sm:px-4 sm:py-2.5'
            : 'flex-1 px-4 py-4 sm:px-6 sm:py-6'
        }
      >
        <div
          className={
            tab === 'practice'
              ? 'flex flex-1 min-h-0 flex-col overflow-hidden'
              : 'hidden'
          }
        >
          <PracticeStudio
            score={activeScore}
            sessionScores={sessionScores}
            savedScores={museScore.scores}
            scoreBusy={museScore.busy}
            onSelectScore={openScoreInPractice}
            onOpenSavedScore={(scoreId) => void museScore.openSaved(scoreId)}
            onGoToLibrary={() => setTab('library')}
            onLoadSample={handleLoadSample}
            sampleLoading={sampleLoading}
            onExportPdf={handleExportPdf}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((prev) => !prev)}
            showSettings={showSettings}
            muteLocalForMidi={muteLocalForMidi}
            onMuteLocalForMidi={setMuteLocalForMidi}
            onCloseSettings={() => setShowSettings(false)}
            midiController={midiController}
            midiState={midiState}
            midiDevices={midiDevices}
            onConnectMidi={handleConnectMidi}
            micActive={micActive}
            micPitch={micPitch}
            micLevel={micLevel}
            micError={micError}
            onToggleMic={() => void handleToggleMic()}
            audioStatus={audioStatus}
            viewActive={tab === 'practice' && !showSettings}
            registerNoteHandler={registerNoteHandler}
            registerMicGate={registerMicGate}
          />
        </div>

        {tab === 'library' ? (
          <LibraryView
            darkMode={darkMode}
            museScore={museScore}
            sessionScores={sessionScores}
            activeScoreId={activeScore?.id ?? null}
            onOpenScore={openScoreInPractice}
            onLoadSample={handleLoadSample}
            sampleLoading={sampleLoading}
            sampleError={sampleError}
          />
        ) : null}

        {tab === 'note-rush' ? (
          <NoteRushView
            darkMode={darkMode}
            viewActive={tab === 'note-rush'}
            midiController={midiController}
            midiDevices={midiDevices}
            muteLocalForMidi={muteLocalForMidi}
            micActive={micActive}
            micPitch={micPitch}
            audioStatus={audioStatus}
            registerNoteHandler={registerNoteHandler}
            registerMicGate={registerMicGate}
            onToggleMic={() => void handleToggleMic()}
            onOpenSettings={() => {
              setTab('practice');
              setShowSettings(true);
            }}
          />
        ) : null}
      </main>
    </div>
  );
}
