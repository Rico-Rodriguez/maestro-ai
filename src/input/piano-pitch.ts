import { PitchDetector } from 'pitchy';

export type MpmPitchResult = {
  freq: number;
  clarity: number;
  rms: number;
};

export type MpmPitchDetector = {
  detect: (buffer: Float32Array, sampleRate: number) => MpmPitchResult | null;
};

export type SpectralPianoResult = {
  topMidi: number | null;
  onsetMidis: number[];
};

export type SpectralPianoDetector = {
  process: (buffer: Float32Array, sampleRate: number, timeMs?: number) => SpectralPianoResult;
  reset: () => void;
};

const MIN_ENVELOPE_RMS = 0.0012;
const MIN_PIANO_FREQ = 27;
const MAX_PIANO_FREQ = 4250;
const MIN_MPM_CLARITY = 0.65;
const ADAPTIVE_MPM_STRONG_CLARITY = 0.72;
const ADAPTIVE_MPM_LOW_BASS_HZ = 140;

const MIN_SPECTRAL_MIDI = 36;
const MAX_SPECTRAL_MIDI = 96;
const SPECTRAL_MIDI_COUNT = MAX_SPECTRAL_MIDI - MIN_SPECTRAL_MIDI + 1;
const HARMONIC_WEIGHTS = [1.0, 0.85, 0.60, 0.35] as const;
const ABS_MIN_SCORE = 0.0018;
const MIN_FLUX = 0.0012;
const NOISE_FLOOR_MULT = 3.8;
const FLUX_BASELINE_RATIO = 0.65;
const ONSET_COOLDOWN_MS = 150;
const BASELINE_HISTORY_FRAMES = 3;
const SPECTRAL_WINDOW_SIZE = 2048;
const MAX_ONSETS_PER_FRAME = 2;

const MIDI_FREQS = new Float64Array(SPECTRAL_MIDI_COUNT);
for (let i = 0; i < SPECTRAL_MIDI_COUNT; i += 1) {
  MIDI_FREQS[i] = 440 * Math.pow(2, (MIN_SPECTRAL_MIDI + i - 69) / 12);
}

type FftTables = {
  size: number;
  bits: number;
  bitRev: Uint32Array;
  hann: Float64Array;
  cos: Float64Array;
  sin: Float64Array;
};

const fftTableCache = new Map<number, FftTables>();
const mpmDetectorCache = new Map<number, MpmPitchDetector>();

function getFftTables(size: number): FftTables {
  const existing = fftTableCache.get(size);
  if (existing) return existing;

  const bits = Math.round(Math.log2(size));
  const bitRev = new Uint32Array(size);
  for (let i = 0; i < size; i += 1) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b += 1) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  const hann = new Float64Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }

  const half = size >> 1;
  const cos = new Float64Array(half);
  const sin = new Float64Array(half);
  for (let k = 0; k < half; k += 1) {
    const angle = (-2 * Math.PI * k) / size;
    cos[k] = Math.cos(angle);
    sin[k] = Math.sin(angle);
  }

  const tables: FftTables = { size, bits, bitRev, hann, cos, sin };
  fftTableCache.set(size, tables);
  return tables;
}

function fftInPlace(re: Float64Array, im: Float64Array, tables: FftTables): void {
  const n = tables.size;
  const bitRev = tables.bitRev;
  for (let i = 0; i < n; i += 1) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const cos = tables.cos;
  const sin = tables.sin;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let start = 0; start < n; start += len) {
      for (let j = 0; j < half; j += 1) {
        const tw = j * step;
        const wr = cos[tw];
        const wi = sin[tw];
        const even = start + j;
        const odd = even + half;
        const or = re[odd];
        const oi = im[odd];
        const tr = wr * or - wi * oi;
        const ti = wr * oi + wi * or;
        re[odd] = re[even] - tr;
        im[odd] = im[even] - ti;
        re[even] += tr;
        im[even] += ti;
      }
    }
  }
}

export function computeEnvelopeRms(buffer: Float32Array, tailSamples = 1024): number {
  if (buffer.length === 0 || tailSamples <= 0) return 0;
  const count = Math.min(tailSamples, buffer.length);
  const start = buffer.length - count;
  let sumSq = 0;
  for (let i = start; i < buffer.length; i += 1) {
    const sample = buffer[i];
    sumSq += sample * sample;
  }
  const rms = Math.sqrt(sumSq / count);
  return Number.isFinite(rms) ? rms : 0;
}

export function createMpmPitchDetector(bufferSize = 4096): MpmPitchDetector {
  const detector = PitchDetector.forFloat32Array(bufferSize);
  let scratch: Float32Array | null = null;
  const envelopeSize = Math.min(2048, bufferSize);

  return {
    detect(buffer: Float32Array, sampleRate: number): MpmPitchResult | null {
      if (buffer.length === 0 || sampleRate <= 0) return null;
      const rms = computeEnvelopeRms(buffer, envelopeSize);
      if (!Number.isFinite(rms) || rms < MIN_ENVELOPE_RMS) return null;

      let input = buffer;
      if (buffer.length !== bufferSize) {
        if (!scratch) scratch = new Float32Array(bufferSize);
        scratch.fill(0);
        if (buffer.length < bufferSize) {
          scratch.set(buffer, bufferSize - buffer.length);
        } else {
          scratch.set(buffer.subarray(buffer.length - bufferSize));
        }
        input = scratch;
      }

      const [freq, clarity] = detector.findPitch(input, sampleRate);
      if (
        !Number.isFinite(freq) ||
        !Number.isFinite(clarity) ||
        freq < MIN_PIANO_FREQ ||
        freq > MAX_PIANO_FREQ ||
        clarity < MIN_MPM_CLARITY
      ) {
        return null;
      }

      return { freq, clarity, rms };
    },
  };
}

export function createAdaptiveMpmDetector(fastSize = 2048, fallbackSize = 4096): MpmPitchDetector {
  const fastDetector = createMpmPitchDetector(fastSize);
  const fallbackDetector = createMpmPitchDetector(fallbackSize);

  return {
    detect(buffer: Float32Array, sampleRate: number): MpmPitchResult | null {
      if (buffer.length === 0 || sampleRate <= 0) return null;
      const rms = computeEnvelopeRms(buffer, Math.min(fastSize, buffer.length));
      if (!Number.isFinite(rms) || rms < MIN_ENVELOPE_RMS) return null;

      const fast = fastDetector.detect(buffer, sampleRate);
      if (fast && fast.clarity >= ADAPTIVE_MPM_STRONG_CLARITY && fast.freq >= ADAPTIVE_MPM_LOW_BASS_HZ) {
        return { ...fast, rms };
      }

      if (buffer.length <= fastSize) {
        return fast ? { ...fast, rms } : null;
      }

      const slow = fallbackDetector.detect(buffer, sampleRate);
      if (!fast) return slow ? { ...slow, rms } : null;
      if (!slow) return { ...fast, rms };
      if (fast.freq < ADAPTIVE_MPM_LOW_BASS_HZ) return { ...slow, rms };
      return slow.clarity > fast.clarity ? { ...slow, rms } : { ...fast, rms };
    },
  };
}

export function detectPitchMpm(buffer: Float32Array, sampleRate: number): MpmPitchResult | null {
  if (buffer.length === 0 || sampleRate <= 0) return null;
  let detector = mpmDetectorCache.get(buffer.length);
  if (!detector) {
    detector = createMpmPitchDetector(buffer.length);
    mpmDetectorCache.set(buffer.length, detector);
  }
  return detector.detect(buffer, sampleRate);
}

function normalizePow2Size(requested: number): number {
  let n = 256;
  while (n < requested) n <<= 1;
  return n;
}

export function createSpectralPianoDetector(fftSize = 4096): SpectralPianoDetector {
  const size = normalizePow2Size(fftSize);
  const windowSize = Math.min(SPECTRAL_WINDOW_SIZE, size);
  const halfSize = size >> 1;
  const tables = getFftTables(size);
  const windowTables = getFftTables(windowSize);

  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const mag = new Float64Array(halfSize + 1);
  const scores = new Float64Array(SPECTRAL_MIDI_COUNT);
  const f1Energy = new Float64Array(SPECTRAL_MIDI_COUNT);
  const flux = new Float64Array(SPECTRAL_MIDI_COUNT);
  const scoreHistory = Array.from(
    { length: BASELINE_HISTORY_FRAMES },
    () => new Float64Array(SPECTRAL_MIDI_COUNT),
  );
  let historyIndex = 0;
  const lastOnsetMs = new Float64Array(SPECTRAL_MIDI_COUNT);
  lastOnsetMs.fill(-Infinity);
  const bandScratch = new Float64Array(halfSize + 1);
  const isRawCandidate = new Uint8Array(SPECTRAL_MIDI_COUNT);

  const reset = () => {
    for (let f = 0; f < BASELINE_HISTORY_FRAMES; f += 1) {
      scoreHistory[f].fill(0);
    }
    historyIndex = 0;
    lastOnsetMs.fill(-Infinity);
  };

  return {
    reset,
    process(buffer: Float32Array, sampleRate: number, timeMs?: number): SpectralPianoResult {
      if (buffer.length === 0 || sampleRate <= 0) {
        reset();
        return { topMidi: null, onsetMidis: [] };
      }

      const rms = computeEnvelopeRms(buffer, windowSize);
      if (!Number.isFinite(rms) || rms < MIN_ENVELOPE_RMS) {
        reset();
        return { topMidi: null, onsetMidis: [] };
      }

      const nowMs = timeMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const copyCount = Math.min(windowSize, buffer.length);
      const srcOffset = buffer.length - copyCount;
      const dstOffset = windowSize - copyCount;
      const hann = windowTables.hann;

      re.fill(0);
      im.fill(0);
      for (let i = 0; i < copyCount; i += 1) {
        const idx = dstOffset + i;
        re[idx] = buffer[srcOffset + i] * hann[idx];
      }

      fftInPlace(re, im, tables);

      const dcScale = 2 / windowSize;
      const scale = 4 / windowSize;
      mag[0] = Math.abs(re[0]) * dcScale;
      for (let k = 1; k < halfSize; k += 1) {
        mag[k] = Math.hypot(re[k], im[k]) * scale;
      }
      mag[halfSize] = Math.abs(re[halfSize]) * dcScale;

      const binFreq = sampleRate / size;
      const nyquist = sampleRate * 0.5;

      const loBandBin = Math.max(1, Math.floor((MIDI_FREQS[0] * 0.9) / binFreq));
      const hiBandBin = Math.min(
        halfSize - 1,
        Math.ceil(Math.min(nyquist - binFreq, MIDI_FREQS[SPECTRAL_MIDI_COUNT - 1] * 2.1) / binFreq),
      );
      let bandCount = 0;
      for (let b = loBandBin; b <= hiBandBin; b += 1) {
        bandScratch[bandCount] = mag[b];
        bandCount += 1;
      }
      let noiseFloor = 0;
      if (bandCount > 0) {
        const bandView = bandScratch.subarray(0, bandCount);
        bandView.sort();
        noiseFloor = bandView[bandCount >> 1];
      }

      const minScore = Math.max(ABS_MIN_SCORE, noiseFloor * NOISE_FLOOR_MULT);
      const minF1ForSuppress = Math.max(ABS_MIN_SCORE * 0.5, noiseFloor * 3.0);
      const delayedBaseline = scoreHistory[historyIndex];

      for (let idx = 0; idx < SPECTRAL_MIDI_COUNT; idx += 1) {
        const f0 = MIDI_FREQS[idx];
        let total = 0;
        let f1 = 0;
        for (let h = 0; h < HARMONIC_WEIGHTS.length; h += 1) {
          const harmonicFreq = f0 * (h + 1);
          if (harmonicFreq >= nyquist) break;
          const centerBin = Math.round(harmonicFreq / binFreq);
          const bLo = Math.max(1, centerBin - 1);
          const bHi = Math.min(halfSize - 1, centerBin + 1);
          let peak = 0;
          for (let b = bLo; b <= bHi; b += 1) {
            if (mag[b] > peak) peak = mag[b];
          }
          if (h === 0) f1 = peak;
          total += peak * HARMONIC_WEIGHTS[h];
        }
        scores[idx] = total;
        f1Energy[idx] = f1;
        flux[idx] = Math.max(0, total - delayedBaseline[idx]);
      }

      let topIdx = -1;
      let topScore = minScore;
      for (let idx = 0; idx < SPECTRAL_MIDI_COUNT; idx += 1) {
        if (scores[idx] > topScore) {
          topScore = scores[idx];
          topIdx = idx;
        }
      }
      if (topIdx !== -1) {
        if (topIdx >= 12) {
          const subIdx = topIdx - 12;
          if (
            scores[subIdx] >= scores[topIdx] * 0.8 &&
            f1Energy[subIdx] >= f1Energy[topIdx] * 0.22 &&
            f1Energy[subIdx] >= minF1ForSuppress
          ) {
            topIdx = subIdx;
          }
        }
        if (topIdx + 12 < SPECTRAL_MIDI_COUNT) {
          const octIdx = topIdx + 12;
          if (
            scores[octIdx] > scores[topIdx] * 1.1 &&
            f1Energy[octIdx] > f1Energy[topIdx] * 3.0 &&
            f1Energy[topIdx] < minF1ForSuppress
          ) {
            topIdx = octIdx;
          }
        }
      }
      const topMidi = topIdx === -1 ? null : MIN_SPECTRAL_MIDI + topIdx;

      isRawCandidate.fill(0);
      const rawIndices: number[] = [];
      for (let idx = 0; idx < SPECTRAL_MIDI_COUNT; idx += 1) {
        if (
          scores[idx] >= minScore &&
          f1Energy[idx] >= minF1ForSuppress * 0.8 &&
          f1Energy[idx] >= scores[idx] * 0.04 &&
          flux[idx] >= delayedBaseline[idx] * FLUX_BASELINE_RATIO + MIN_FLUX &&
          nowMs - lastOnsetMs[idx] >= ONSET_COOLDOWN_MS
        ) {
          isRawCandidate[idx] = 1;
          rawIndices.push(idx);
        }
      }

      const filteredIndices: number[] = [];
      for (let i = 0; i < rawIndices.length; i += 1) {
        const idx = rawIndices[i];
        let suppressed = false;

        // Adjacent semitones share +/-1 FFT bins and 2048-Hann mainlobe skirts; reject non-peak leakage.
        if (
          (idx >= 1 && scores[idx - 1] >= scores[idx] * 1.05) ||
          (idx + 1 < SPECTRAL_MIDI_COUNT && scores[idx + 1] >= scores[idx] * 1.05)
        ) {
          suppressed = true;
        }

        if (!suppressed && idx >= 12) {
          const lowerIdx = idx - 12;
          if (
            f1Energy[lowerIdx] >= minF1ForSuppress &&
            f1Energy[lowerIdx] >= f1Energy[idx] * 0.25 &&
            scores[lowerIdx] >= scores[idx] * 0.75 &&
            (isRawCandidate[lowerIdx] === 1 || scores[lowerIdx] >= scores[idx] * 0.95)
          ) {
            suppressed = true;
          }
        }

        if (!suppressed && idx + 12 < SPECTRAL_MIDI_COUNT) {
          const upperIdx = idx + 12;
          if (
            scores[upperIdx] > scores[idx] * 1.15 &&
            f1Energy[idx] < minF1ForSuppress &&
            f1Energy[upperIdx] > f1Energy[idx] * 3.0
          ) {
            suppressed = true;
          }
        }

        // Suppress 3rd-harmonic octave+5th ghosts when the root is strongly present.
        if (!suppressed && idx >= 19) {
          const rootIdx = idx - 19;
          if (
            f1Energy[rootIdx] >= minF1ForSuppress &&
            scores[rootIdx] >= scores[idx] * 2.2 &&
            (isRawCandidate[rootIdx] === 1 || f1Energy[rootIdx] >= f1Energy[idx] * 0.6)
          ) {
            suppressed = true;
          }
        }

        // Reject weak sub-harmonic / mainlobe leakage ghosts when a dominant pitch is sounding.
        if (
          !suppressed &&
          topIdx !== -1 &&
          idx !== topIdx &&
          scores[idx] < topScore * 0.25 &&
          f1Energy[idx] < f1Energy[topIdx] * 0.05
        ) {
          suppressed = true;
        }

        if (!suppressed) {
          filteredIndices.push(idx);
        }
      }

      filteredIndices.sort((a, b) => flux[b] - flux[a]);
      const chosen = filteredIndices.slice(0, MAX_ONSETS_PER_FRAME);
      const onsetMidis: number[] = [];
      for (let i = 0; i < chosen.length; i += 1) {
        const idx = chosen[i];
        lastOnsetMs[idx] = nowMs;
        onsetMidis.push(MIN_SPECTRAL_MIDI + idx);
      }

      delayedBaseline.set(scores);
      historyIndex = (historyIndex + 1) % BASELINE_HISTORY_FRAMES;

      return { topMidi, onsetMidis };
    },
  };
}
