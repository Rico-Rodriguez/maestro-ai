import { frequencyToNote } from '../music/pitch';
import {
  computeEnvelopeRms,
  createMpmPitchDetector,
  createSpectralPianoDetector,
} from './piano-pitch';
import type { MicPitchReading, NoteInput } from './types';
import { createPitchOnsetTracker, type PitchOnsetTracker } from './yin';

const FRAME_INTERVAL_MS = 20;
const RELEASE_GRACE_MS = 220;
const MAX_CENTS_FOR_NOTE = 48;
const MIN_CLARITY_FOR_NOTE = 0.62;
const CONSENSUS_MIN_CLARITY = 0.72;

function toPitchReading(freq: number, clarity: number): MicPitchReading | null {
  const note = frequencyToNote(freq);
  if (!note) return null;
  return {
    midi: note.midi,
    name: note.name,
    freq: note.freq,
    centsOff: note.centsOff,
    clarity,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function processMicFrame(
  rms: number,
  freq: number,
  clarity: number,
  nowMs: number,
  opts: MicControllerOptions,
  tracker: PitchOnsetTracker,
  pendingOffTimers: Map<number, ReturnType<typeof setTimeout>>,
  isEpochCurrent: () => boolean,
  spectralTopMidi?: number | null,
  spectralCandidates?: readonly number[],
  spectralHoldUntil?: Map<number, number>,
): void {
  opts.onLevel?.(clamp01(rms * 6));

  const reading = freq > 0 ? toPitchReading(freq, clarity) : null;
  opts.onPitch(reading);

  const gated = opts.shouldGate();
  const trackerInput =
    !gated && reading && reading.clarity >= MIN_CLARITY_FOR_NOTE && Math.abs(reading.centsOff) < MAX_CENTS_FOR_NOTE
      ? { midi: reading.midi, rms }
      : null;

  const hasConsensus = Boolean(
    !gated &&
      reading &&
      reading.clarity >= CONSENSUS_MIN_CLARITY &&
      Math.abs(reading.centsOff) < MAX_CENTS_FOR_NOTE &&
      (spectralTopMidi === reading.midi || spectralCandidates?.includes(reading.midi)),
  );
  let trackerResult = tracker.process(trackerInput, nowMs);
  if (hasConsensus && trackerInput && trackerResult.activeMidi !== trackerInput.midi) {
    trackerResult = tracker.process(trackerInput, nowMs);
  }
  const { activeMidi, triggerMidi } = trackerResult;

  const scheduleOff = (pitch: number) => {
    const prevTimer = pendingOffTimers.get(pitch);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    const offTimer = setTimeout(() => {
      pendingOffTimers.delete(pitch);
      spectralHoldUntil?.delete(pitch);
      if (isEpochCurrent()) {
        opts.onNote({ kind: 'off', pitch, source: 'mic', timeMs: performance.now() });
      }
    }, RELEASE_GRACE_MS);
    pendingOffTimers.set(pitch, offTimer);
  };

  const velocity = Math.max(55, Math.min(110, Math.round(64 + rms * 250)));

  if (activeMidi !== null && trackerInput?.midi === activeMidi) {
    // A confident frame renews the sounding note. Silence or a stalled capture
    // releases it after a short grace period for noisy frames.
    for (const [pitch, timer] of pendingOffTimers) {
      const holdActive = (spectralHoldUntil?.get(pitch) ?? -Infinity) > nowMs;
      if (pitch === activeMidi ? triggerMidi !== null : !holdActive) {
        clearTimeout(timer);
        pendingOffTimers.delete(pitch);
        spectralHoldUntil?.delete(pitch);
        opts.onNote({ kind: 'off', pitch, source: 'mic', timeMs: nowMs });
      }
    }
    if (!pendingOffTimers.has(activeMidi)) {
      opts.onNote({ kind: 'on', pitch: activeMidi, velocity, source: 'mic', timeMs: nowMs });
    }
    scheduleOff(activeMidi);
  }

  if (!gated && spectralCandidates && spectralCandidates.length > 0) {
    for (const pitch of spectralCandidates) {
      if (!Number.isInteger(pitch) || pitch < 21 || pitch > 108) continue;
      const canEmit = !pendingOffTimers.has(pitch) || (activeMidi !== null && pitch !== activeMidi);
      if (!canEmit) continue;
      const existing = pendingOffTimers.get(pitch);
      if (existing !== undefined) {
        clearTimeout(existing);
        pendingOffTimers.delete(pitch);
        opts.onNote({ kind: 'off', pitch, source: 'mic', timeMs: nowMs });
      }
      spectralHoldUntil?.set(pitch, nowMs + RELEASE_GRACE_MS);
      opts.onNote({ kind: 'on', pitch, velocity, source: 'mic', timeMs: nowMs });
      scheduleOff(pitch);
    }
  }
}

export type MicControllerOptions = {
  onPitch: (reading: MicPitchReading | null) => void;
  onNote: (event: NoteInput) => void;
  onLevel?: (level01: number) => void;
  shouldGate: () => boolean;
  audioContext?: AudioContext;
};

export class MicInputController {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private ownsContext = false;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private silentGain: GainNode | null = null;
  private rafId: number | null = null;
  private nativeStop: (() => Promise<void>) | null = null;
  private pendingOffTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private spectralReset: (() => void) | null = null;
  private currentOptions: MicControllerOptions | null = null;
  private epoch = 0;

  isActive(): boolean {
    return this.analyser !== null || this.nativeStop !== null;
  }

  async start(opts: MicControllerOptions): Promise<void> {
    this.stop();
    const callEpoch = this.epoch;
    const isCurrent = () => callEpoch === this.epoch;
    const tracker = createPitchOnsetTracker();
    const spectralHoldUntil = new Map<number, number>();

    if (globalThis.__maestroNativeMic) {
      this.currentOptions = opts;
      let nativeStop: (() => Promise<void>) | null = null;
      try {
        nativeStop = await globalThis.__maestroNativeMic.start((frame) => {
          if (!isCurrent()) return;
          processMicFrame(
            frame.rms,
            frame.freq,
            frame.clarity,
            performance.now(),
            opts,
            tracker,
            this.pendingOffTimers,
            isCurrent,
            frame.topMidi,
            frame.candidates,
            spectralHoldUntil,
          );
        });
      } catch (err) {
        if (isCurrent()) {
          this.currentOptions = null;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (/permission|denied/i.test(message)) {
          const permissionError = new Error(message);
          permissionError.name = 'NotAllowedError';
          throw permissionError;
        }
        if (!isCurrent()) return;
        if (!navigator.mediaDevices?.getUserMedia) throw err;
        // A silent or unavailable native input tap can still have a working WebKit capture route.
      }

      if (nativeStop) {
        if (!isCurrent()) await nativeStop().catch(() => {});
        else this.nativeStop = nativeStop;
        return;
      }
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      const error = new Error('Microphone unavailable');
      error.name = 'NotFoundError';
      throw error;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: false,
          channelCount: 1,
        },
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSupportedError') {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } else {
        throw err;
      }
    }

    if (!isCurrent()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    const ctx = opts.audioContext ?? new AudioContext();
    const ownsContext = !opts.audioContext;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    if (!isCurrent()) {
      stream.getTracks().forEach((track) => track.stop());
      if (ownsContext) {
        ctx.close().catch(() => {});
      }
      return;
    }

    const sourceNode = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    sourceNode.connect(analyser);
    analyser.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.stream = stream;
    this.audioContext = ctx;
    this.ownsContext = ownsContext;
    this.sourceNode = sourceNode;
    this.analyser = analyser;
    this.silentGain = silentGain;
    this.currentOptions = opts;

    const buffer = new Float32Array(analyser.fftSize);
    const mpmDetector = createMpmPitchDetector(analyser.fftSize);
    const spectralDetector = createSpectralPianoDetector(analyser.fftSize);
    this.spectralReset = () => spectralDetector.reset();
    let lastSampleMs = -Infinity;

    const tick = () => {
      if (!isCurrent() || !this.analyser || !this.audioContext) return;
      this.rafId = requestAnimationFrame(tick);

      const now = performance.now();
      if (now - lastSampleMs < FRAME_INTERVAL_MS) return;
      lastSampleMs = now;

      this.analyser.getFloatTimeDomainData(buffer);
      const sampleRate = this.audioContext.sampleRate;
      const rms = computeEnvelopeRms(buffer, 1024);
      const mpm = mpmDetector.detect(buffer, sampleRate);
      const spectral = spectralDetector.process(buffer, sampleRate, now);
      processMicFrame(
        rms,
        mpm?.freq ?? 0,
        mpm?.clarity ?? 0,
        now,
        opts,
        tracker,
        this.pendingOffTimers,
        isCurrent,
        spectral.topMidi,
        spectral.onsetMidis,
        spectralHoldUntil,
      );
    };

    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    this.epoch += 1;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.nativeStop) {
      const nativeStop = this.nativeStop;
      this.nativeStop = null;
      void nativeStop().catch(() => {});
    }

    const opts = this.currentOptions;
    this.pendingOffTimers.forEach((timerId, pitch) => {
      clearTimeout(timerId);
      opts?.onNote({ kind: 'off', pitch, source: 'mic', timeMs: performance.now() });
    });
    this.pendingOffTimers.clear();
    this.spectralReset?.();
    this.spectralReset = null;

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }

    if (this.audioContext && this.ownsContext) {
      this.audioContext.close().catch(() => {});
    }
    this.audioContext = null;
    this.ownsContext = false;
    this.currentOptions = null;
  }
}
