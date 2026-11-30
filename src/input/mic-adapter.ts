import { frequencyToNote } from '../music/pitch';
import {
  computeEnvelopeRms,
  createAdaptiveMpmDetector,
  createSpectralPianoDetector,
} from './piano-pitch';
import type { MicPitchReading, NoteInput } from './types';

const FRAME_INTERVAL_MS = 20;
const RELEASE_GRACE_MS = 210;
const TAIL_SUPPRESS_MS = 600;
const HARD_RETRIGGER_MS = 180;
const MAX_CENTS_FOR_NOTE = 48;
const MIN_CLARITY_FOR_NOTE = 0.62;
const STRONG_CLARITY_FOR_NOTE = 0.72;
const REATTACK_CLARITY_FOR_NOTE = 0.88;
const MIN_ENVELOPE_RMS = 0.0012;
const LOW_CLARITY_CONFIRM_MS = 60;
const SUSTAIN_TROUGH_PEAK_RATIO = 0.45;
const SUSTAIN_LAST_PEAK_RATIO = 0.55;
const REATTACK_RMS_JUMP = 1.8;
const SPECTRAL_REATTACK_RMS_JUMP = 1.5;

export type MicArbiterPitchPhase = 'idle' | 'active' | 'tailSuppressed';

export type MicArbiterPitchState = {
  phase: MicArbiterPitchPhase;
  lastOnAt: number;
  lastSeenAt: number;
  lastOffAt: number;
  lastRms: number;
  sustainPeakRms: number;
  minRmsSinceOn: number;
  tailFloorRms: number;
  lastSuppressedFrameAt: number;
};

export type MicFrameInput = {
  rms: number;
  freq: number;
  clarity: number;
  nowMs: number;
  gated?: boolean;
  topMidi?: number | null;
  candidates?: readonly number[];
};

export type MicNoteArbiter = {
  processFrame: (input: MicFrameInput) => NoteInput[];
  flushExpired: (nowMs: number) => NoteInput[];
  releaseAll: (nowMs: number) => NoteInput[];
  getActivePitches: () => number[];
  getLastSeenAt: (pitch: number) => number | undefined;
  getPitchState: (pitch: number) => MicArbiterPitchState | undefined;
  reset: () => void;
};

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

function noteVelocityFromRms(rms: number): number {
  return Math.max(55, Math.min(110, Math.round(64 + rms * 250)));
}

function isHarmonicOvertoneOf(candidateMidi: number, rootMidi: number): boolean {
  const diff = candidateMidi - rootMidi;
  return diff === 12 || diff === 19 || diff === 24 || diff === -12;
}

export function createMicNoteArbiter(): MicNoteArbiter {
  const pitchStates = new Map<number, MicArbiterPitchState>();
  let pendingMpm: { midi: number; at: number } | null = null;

  const flushExpired = (nowMs: number): NoteInput[] => {
    const events: NoteInput[] = [];
    for (const [pitch, state] of pitchStates) {
      if (state.phase === 'active' && nowMs - state.lastSeenAt >= RELEASE_GRACE_MS) {
        state.phase = 'tailSuppressed';
        state.lastOffAt = nowMs;
        state.tailFloorRms = state.lastRms;
        state.lastSuppressedFrameAt = state.lastSeenAt;
        events.push({ kind: 'off', pitch, source: 'mic', timeMs: nowMs });
      } else if (state.phase === 'tailSuppressed' && nowMs - state.lastOffAt >= TAIL_SUPPRESS_MS) {
        pitchStates.delete(pitch);
      }
    }
    return events;
  };

  const releaseAll = (nowMs: number): NoteInput[] => {
    const events: NoteInput[] = [];
    for (const [pitch, state] of pitchStates) {
      if (state.phase === 'active') {
        events.push({ kind: 'off', pitch, source: 'mic', timeMs: nowMs });
      }
    }
    pitchStates.clear();
    pendingMpm = null;
    return events;
  };

  const reset = (): void => {
    pitchStates.clear();
    pendingMpm = null;
  };

  const processFrame = (input: MicFrameInput): NoteInput[] => {
    const { rms, freq, clarity, nowMs, gated = false, topMidi = null, candidates } = input;
    const events = flushExpired(nowMs);
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;

    if (gated || safeRms < MIN_ENVELOPE_RMS) {
      pendingMpm = null;
      for (const state of pitchStates.values()) {
        if (state.phase === 'tailSuppressed') {
          state.tailFloorRms = safeRms;
          state.lastRms = safeRms;
          state.lastSuppressedFrameAt = nowMs;
        }
      }
      return events;
    }

    const reading = freq > 0 ? toPitchReading(freq, clarity) : null;
    const mpmValid =
      reading !== null &&
      reading.clarity >= MIN_CLARITY_FOR_NOTE &&
      Math.abs(reading.centsOff) < MAX_CENTS_FOR_NOTE;
    const mpmMidi = mpmValid ? reading.midi : null;
    const mpmStrong = mpmValid && reading.clarity >= STRONG_CLARITY_FOR_NOTE;

    const validTopMidi =
      topMidi !== null &&
      topMidi !== undefined &&
      Number.isInteger(topMidi) &&
      topMidi >= 21 &&
      topMidi <= 108
        ? topMidi
        : null;

    const validCandidates: number[] = [];
    if (candidates && candidates.length > 0) {
      for (let i = 0; i < candidates.length; i += 1) {
        const pitch = candidates[i];
        if (!Number.isInteger(pitch) || pitch < 21 || pitch > 108) continue;
        if (!validCandidates.includes(pitch)) {
          validCandidates.push(pitch);
        }
      }
    }

    const detectedSet = new Set<number>();
    if (mpmMidi !== null) detectedSet.add(mpmMidi);
    if (validTopMidi !== null) detectedSet.add(validTopMidi);
    for (let i = 0; i < validCandidates.length; i += 1) {
      detectedSet.add(validCandidates[i]);
    }

    const onsetCandidates: number[] = [];
    const spectralCandidateSet = new Set<number>(validCandidates);

    if (mpmMidi !== null) {
      const mpmState = pitchStates.get(mpmMidi);
      const spectralSupportsMpm =
        validTopMidi === mpmMidi || spectralCandidateSet.has(mpmMidi);

      if (mpmStrong || spectralSupportsMpm || mpmState?.phase === 'active') {
        pendingMpm = null;
        onsetCandidates.push(mpmMidi);
      } else if (
        pendingMpm !== null &&
        pendingMpm.midi === mpmMidi &&
        nowMs - pendingMpm.at <= LOW_CLARITY_CONFIRM_MS
      ) {
        pendingMpm = null;
        onsetCandidates.push(mpmMidi);
      } else {
        pendingMpm = { midi: mpmMidi, at: nowMs };
      }
    } else {
      pendingMpm = null;
    }

    for (let i = 0; i < validCandidates.length; i += 1) {
      const pitch = validCandidates[i];
      if (pitch === mpmMidi) continue;
      if (
        mpmStrong &&
        mpmMidi !== null &&
        (Math.abs(pitch - mpmMidi) <= 1 || isHarmonicOvertoneOf(pitch, mpmMidi))
      ) {
        continue;
      }
      onsetCandidates.push(pitch);
    }

    const onsetSet = new Set<number>(onsetCandidates);
    const velocity = noteVelocityFromRms(safeRms);

    // First update all active pitches seen this frame (sustain renewal or genuine re-strike).
    for (const [pitch, state] of pitchStates) {
      if (state.phase !== 'active') continue;
      if (!detectedSet.has(pitch)) continue;

      const elapsedSinceOn = nowMs - state.lastOnAt;
      const hadSharpTrough =
        state.minRmsSinceOn <= state.sustainPeakRms * SUSTAIN_TROUGH_PEAK_RATIO &&
        state.lastRms <= state.sustainPeakRms * SUSTAIN_LAST_PEAK_RATIO;
      const hasSpectralImpulse =
        spectralCandidateSet.has(pitch) &&
        onsetSet.has(pitch) &&
        safeRms >= Math.max(state.minRmsSinceOn * REATTACK_RMS_JUMP, state.lastRms * 1.4);
      const hasStrongMpmReattack =
        mpmMidi === pitch &&
        clarity >= REATTACK_CLARITY_FOR_NOTE &&
        safeRms >= Math.max(state.minRmsSinceOn * REATTACK_RMS_JUMP, state.lastRms * 1.5);

      if (
        elapsedSinceOn >= HARD_RETRIGGER_MS &&
        hadSharpTrough &&
        (hasSpectralImpulse || hasStrongMpmReattack)
      ) {
        events.push({ kind: 'off', pitch, source: 'mic', timeMs: nowMs });
        events.push({ kind: 'on', pitch, velocity, source: 'mic', timeMs: nowMs });
        state.lastOnAt = nowMs;
        state.lastSeenAt = nowMs;
        state.lastRms = safeRms;
        state.sustainPeakRms = safeRms;
        state.minRmsSinceOn = safeRms;
      } else {
        state.lastSeenAt = nowMs;
        state.lastRms = safeRms;
        state.sustainPeakRms = Math.max(state.sustainPeakRms, safeRms);
        state.minRmsSinceOn = Math.min(state.minRmsSinceOn, safeRms);
      }
    }

    // Evaluate new onsets (idle or tailSuppressed pitches).
    for (let i = 0; i < onsetCandidates.length; i += 1) {
      const pitch = onsetCandidates[i];
      const existing = pitchStates.get(pitch);
      if (existing?.phase === 'active') continue;

      if (existing?.phase === 'tailSuppressed') {
        const sinceOff = nowMs - existing.lastOffAt;
        const hadSilentGap = nowMs - existing.lastSuppressedFrameAt > 120;
        const refRms = Math.max(existing.lastRms, existing.tailFloorRms, MIN_ENVELOPE_RMS);
        const hasSpectralFreshAttack =
          spectralCandidateSet.has(pitch) &&
          (hadSilentGap || safeRms >= refRms * SPECTRAL_REATTACK_RMS_JUMP);
        const hasStrongMpmFreshAttack =
          mpmMidi === pitch &&
          clarity >= REATTACK_CLARITY_FOR_NOTE &&
          safeRms >= refRms * REATTACK_RMS_JUMP;

        if (sinceOff < HARD_RETRIGGER_MS || (!hasSpectralFreshAttack && !hasStrongMpmFreshAttack)) {
          existing.tailFloorRms = safeRms;
          existing.lastRms = safeRms;
          existing.lastSuppressedFrameAt = nowMs;
          continue;
        }
      }

      pitchStates.set(pitch, {
        phase: 'active',
        lastOnAt: nowMs,
        lastSeenAt: nowMs,
        lastOffAt: existing?.lastOffAt ?? -Infinity,
        lastRms: safeRms,
        sustainPeakRms: safeRms,
        minRmsSinceOn: safeRms,
        tailFloorRms: safeRms,
        lastSuppressedFrameAt: -Infinity,
      });
      events.push({ kind: 'on', pitch, velocity, source: 'mic', timeMs: nowMs });
    }

    // Keep decaying tail floor current for any tailSuppressed pitch seen only via sustain/topMidi.
    for (const [pitch, state] of pitchStates) {
      if (state.phase === 'tailSuppressed' && detectedSet.has(pitch) && !onsetSet.has(pitch)) {
        state.tailFloorRms = safeRms;
        state.lastRms = safeRms;
        state.lastSuppressedFrameAt = nowMs;
      }
    }

    return events;
  };

  return {
    processFrame,
    flushExpired,
    releaseAll,
    getActivePitches() {
      const out: number[] = [];
      for (const [pitch, state] of pitchStates) {
        if (state.phase === 'active') out.push(pitch);
      }
      return out;
    },
    getLastSeenAt(pitch: number) {
      return pitchStates.get(pitch)?.lastSeenAt;
    },
    getPitchState(pitch: number) {
      const state = pitchStates.get(pitch);
      return state ? { ...state } : undefined;
    },
    reset,
  };
}

function processMicFrame(
  rms: number,
  freq: number,
  clarity: number,
  nowMs: number,
  opts: MicControllerOptions,
  arbiter: MicNoteArbiter,
  pendingOffTimers: Map<number, ReturnType<typeof setTimeout>>,
  isEpochCurrent: () => boolean,
  spectralTopMidi?: number | null,
  spectralCandidates?: readonly number[],
): void {
  opts.onLevel?.(clamp01(rms * 6));

  const reading = freq > 0 ? toPitchReading(freq, clarity) : null;
  opts.onPitch(reading);

  const gated = opts.shouldGate();
  const events = arbiter.processFrame({
    rms,
    freq,
    clarity,
    nowMs,
    gated,
    topMidi: spectralTopMidi,
    candidates: spectralCandidates,
  });

  const scheduleOff = (pitch: number, lastSeenAt: number) => {
    const prevTimer = pendingOffTimers.get(pitch);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    const expectedOffAt = lastSeenAt + RELEASE_GRACE_MS;
    const offTimer = setTimeout(() => {
      pendingOffTimers.delete(pitch);
      if (!isEpochCurrent()) return;
      const expired = arbiter.flushExpired(Math.max(performance.now(), expectedOffAt));
      for (let i = 0; i < expired.length; i += 1) {
        opts.onNote(expired[i]);
      }
    }, RELEASE_GRACE_MS);
    pendingOffTimers.set(pitch, offTimer);
  };

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.kind === 'off') {
      const existingTimer = pendingOffTimers.get(ev.pitch);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
        pendingOffTimers.delete(ev.pitch);
      }
    }
    opts.onNote(ev);
  }

  const activePitches = arbiter.getActivePitches();
  for (let i = 0; i < activePitches.length; i += 1) {
    const pitch = activePitches[i];
    const lastSeenAt = arbiter.getLastSeenAt(pitch) ?? nowMs;
    scheduleOff(pitch, lastSeenAt);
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
  private arbiterReset: (() => void) | null = null;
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
    const arbiter = createMicNoteArbiter();
    this.arbiterReset = () => arbiter.reset();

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
            arbiter,
            this.pendingOffTimers,
            isCurrent,
            frame.topMidi,
            frame.candidates,
          );
        });
      } catch (err) {
        if (isCurrent()) {
          this.currentOptions = null;
          this.arbiterReset = null;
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
    const mpmDetector = createAdaptiveMpmDetector(2048, analyser.fftSize);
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
      const rms = computeEnvelopeRms(buffer, 2048);
      const mpm = mpmDetector.detect(buffer, sampleRate);
      const spectral = spectralDetector.process(buffer, sampleRate, now);
      processMicFrame(
        rms,
        mpm?.freq ?? 0,
        mpm?.clarity ?? 0,
        now,
        opts,
        arbiter,
        this.pendingOffTimers,
        isCurrent,
        spectral.topMidi,
        spectral.onsetMidis,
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
    this.arbiterReset?.();
    this.arbiterReset = null;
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
