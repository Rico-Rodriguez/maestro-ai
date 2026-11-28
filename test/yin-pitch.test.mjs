import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let yinModule;
let pianoPitchModule;

async function ensureViteServer() {
  if (!viteServer) {
    viteServer = await createServer({
      root,
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'custom',
      logLevel: 'error',
    });
  }
  return viteServer;
}

async function loadYinModule() {
  if (!yinModule) {
    const server = await ensureViteServer();
    yinModule = await server.ssrLoadModule('/src/input/yin.ts');
  }
  return yinModule;
}

async function loadPianoPitchModule() {
  if (!pianoPitchModule) {
    const server = await ensureViteServer();
    pianoPitchModule = await server.ssrLoadModule('/src/input/piano-pitch.ts');
  }
  return pianoPitchModule;
}

after(async () => {
  if (viteServer) await viteServer.close();
});

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function makeSineBuffer(freq, sampleRate, length) {
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    buf[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return buf;
}

function makePianoHarmonicBuffer(freq, sampleRate, length) {
  const buf = new Float32Array(length);
  const nyquist = sampleRate / 2;
  const partials = [
    [1, 0.55],
    [2, 0.28],
    [3, 0.14],
    [4, 0.08],
  ];
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    let sample = 0;
    for (const [mult, amp] of partials) {
      if (freq * mult < nyquist) {
        sample += amp * Math.sin(2 * Math.PI * freq * mult * t);
      }
    }
    buf[i] = sample;
  }
  return buf;
}

function centsError(detectedFreq, targetFreq) {
  return Math.abs(1200 * Math.log2(detectedFreq / targetFreq));
}

test('detectPitchYin achieves >= 95% accuracy within 25 cents across all 88 piano keys for sine and harmonic tones', async () => {
  const { detectPitchYin } = await loadYinModule();
  const sampleRate = 48000;
  const bufferSize = 4096;
  const totalNotes = 108 - 21 + 1;

  let sineAccurate = 0;
  let harmonicAccurate = 0;

  for (let midi = 21; midi <= 108; midi += 1) {
    const expectedFreq = midiToFreq(midi);

    const sineRes = detectPitchYin(makeSineBuffer(expectedFreq, sampleRate, bufferSize), sampleRate);
    if (sineRes && centsError(sineRes.freq, expectedFreq) <= 25) {
      sineAccurate += 1;
    }

    const harmRes = detectPitchYin(
      makePianoHarmonicBuffer(expectedFreq, sampleRate, bufferSize),
      sampleRate,
    );
    if (harmRes && centsError(harmRes.freq, expectedFreq) <= 25) {
      harmonicAccurate += 1;
    }
  }

  const sineAccuracy = sineAccurate / totalNotes;
  const harmonicAccuracy = harmonicAccurate / totalNotes;

  assert.ok(
    sineAccuracy >= 0.95,
    `expected sine accuracy >= 95%, got ${(sineAccuracy * 100).toFixed(1)}% (${sineAccurate}/${totalNotes})`,
  );
  assert.ok(
    harmonicAccuracy >= 0.95,
    `expected harmonic accuracy >= 95%, got ${(harmonicAccuracy * 100).toFixed(1)}% (${harmonicAccurate}/${totalNotes})`,
  );

  assert.equal(detectPitchYin(new Float32Array(bufferSize), sampleRate), null);
});

test('createPitchOnsetTracker triggers on pitch changes and RMS re-attacks without double-firing on sustain', async () => {
  const { createPitchOnsetTracker } = await loadYinModule();
  const tracker = createPitchOnsetTracker();

  // First frame of C4 confirms candidate; second frame triggers.
  assert.deepEqual(tracker.process({ midi: 60, rms: 0.08 }, 0), {
    triggerMidi: null,
    activeMidi: null,
  });
  assert.deepEqual(tracker.process({ midi: 60, rms: 0.08 }, 20), {
    triggerMidi: 60,
    activeMidi: 60,
  });

  // Steady sustain does not double-fire.
  assert.deepEqual(tracker.process({ midi: 60, rms: 0.07 }, 60), {
    triggerMidi: null,
    activeMidi: 60,
  });
  assert.deepEqual(tracker.process({ midi: 60, rms: 0.03 }, 120), {
    triggerMidi: null,
    activeMidi: 60,
  });

  // RMS jump after decay and >= 140ms interval triggers re-attack on same pitch.
  assert.deepEqual(tracker.process({ midi: 60, rms: 0.09 }, 200), {
    triggerMidi: 60,
    activeMidi: 60,
  });

  // Pitch change requires 2 confirmation frames then triggers E4.
  assert.deepEqual(tracker.process({ midi: 64, rms: 0.08 }, 240), {
    triggerMidi: null,
    activeMidi: 60,
  });
  assert.deepEqual(tracker.process({ midi: 64, rms: 0.08 }, 260), {
    triggerMidi: 64,
    activeMidi: 64,
  });
});

test('detectPitchYin detects quiet acoustic harmonic piano signals below the previous microphone threshold within 25 cents', async () => {
  const { computeRms, detectPitchYin } = await loadYinModule();
  const sampleRate = 48000;
  const bufferSize = 4096;

  for (const midi of [45, 57, 60, 64, 69, 76, 84]) {
    const targetFreq = midiToFreq(midi);
    const raw = makePianoHarmonicBuffer(targetFreq, sampleRate, bufferSize);
    let peak = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const abs = Math.abs(raw[i]);
      if (abs > peak) peak = abs;
    }
    const scale = 0.005 / peak;
    const quiet = new Float32Array(bufferSize);
    for (let i = 0; i < bufferSize; i += 1) {
      quiet[i] = raw[i] * scale;
    }
    const rms = computeRms(quiet);
    assert.ok(rms >= 0.0015 && rms < 0.005, `expected quiet RMS below 0.005, got ${rms}`);
    const res = detectPitchYin(quiet, sampleRate);
    assert.ok(res !== null, `expected pitch detection for MIDI ${midi}`);
    assert.ok(
      centsError(res.freq, targetFreq) <= 25,
      `expected <= 25 cents for MIDI ${midi}, got ${centsError(res.freq, targetFreq).toFixed(2)}`,
    );
  }
});

test('a quiet repeat after decay counts once even below 0.012 RMS', async () => {
  const { createPitchOnsetTracker } = await loadYinModule();
  const tracker = createPitchOnsetTracker();
  const levels = [0.006, 0.006, 0.004, 0.002, 0.0022, 0.005, 0.0051, 0.004];
  const attacks = levels.map((rms, i) => tracker.process({ midi: 60, rms }, i * 40).triggerMidi);
  assert.deepEqual(attacks, [null, 60, null, null, null, 60, null, null]);
});

test('detectPitchYin detects a tone present only in the newest half (2048..4095) of a 4096-sample buffer', async () => {
  const { detectPitchYin } = await loadYinModule();
  const sampleRate = 48000;
  const targetFreq = midiToFreq(69); // A4 = 440 Hz
  const buf = new Float32Array(4096);
  const tail = makePianoHarmonicBuffer(targetFreq, sampleRate, 2048);
  buf.set(tail, 2048);

  const res = detectPitchYin(buf, sampleRate);
  assert.ok(res !== null, 'expected YIN to detect tone in newest half of buffer');
  assert.ok(
    centsError(res.freq, targetFreq) <= 25,
    `expected <= 25 cents error, got ${centsError(res.freq, targetFreq).toFixed(2)}`,
  );
});

test('createPitchOnsetTracker tolerates a single null glitch frame within 60ms without resetting candidate confirmation', async () => {
  const { createPitchOnsetTracker } = await loadYinModule();
  const tracker = createPitchOnsetTracker();

  assert.deepEqual(tracker.process({ midi: 64, rms: 0.05 }, 0), {
    triggerMidi: null,
    activeMidi: null,
  });
  // Single null frame 20ms later (<= 60ms) preserves candidate.
  assert.deepEqual(tracker.process(null, 20), {
    triggerMidi: null,
    activeMidi: null,
  });
  // Next matching frame confirms and triggers E4.
  assert.deepEqual(tracker.process({ midi: 64, rms: 0.05 }, 40), {
    triggerMidi: 64,
    activeMidi: 64,
  });

  // A null gap > 60ms clears candidate confirmation.
  assert.deepEqual(tracker.process({ midi: 67, rms: 0.05 }, 100), {
    triggerMidi: null,
    activeMidi: 64,
  });
  assert.deepEqual(tracker.process(null, 170), {
    triggerMidi: null,
    activeMidi: 64,
  });
  assert.deepEqual(tracker.process({ midi: 67, rms: 0.05 }, 190), {
    triggerMidi: null,
    activeMidi: 64,
  });
  assert.deepEqual(tracker.process({ midi: 67, rms: 0.05 }, 210), {
    triggerMidi: 67,
    activeMidi: 67,
  });
});

test('createPitchOnsetTracker re-triggers on a softer ~1.5x RMS repeat after decay while steady sustain never double-fires', async () => {
  const { createPitchOnsetTracker } = await loadYinModule();
  const tracker = createPitchOnsetTracker();

  assert.equal(tracker.process({ midi: 60, rms: 0.02 }, 0).triggerMidi, null);
  assert.equal(tracker.process({ midi: 60, rms: 0.02 }, 20).triggerMidi, 60);

  // Steady sustain never double-fires.
  for (let t = 40; t <= 160; t += 20) {
    assert.equal(tracker.process({ midi: 60, rms: 0.019 }, t).triggerMidi, null);
  }

  // Decays to 0.008 then repeats softly to 0.0124 (~1.55x RMS rise >= 0.0012).
  assert.equal(tracker.process({ midi: 60, rms: 0.008 }, 180).triggerMidi, null);
  assert.equal(tracker.process({ midi: 60, rms: 0.0124 }, 220).triggerMidi, 60);
  // Continuing at that level does not double-fire.
  assert.equal(tracker.process({ midi: 60, rms: 0.0125 }, 240).triggerMidi, null);
});

function makeWeakFundamentalPianoBuffer(freq, sampleRate, length, gain = 1) {
  const buf = new Float32Array(length);
  const nyquist = sampleRate / 2;
  const partials = [
    [1, 0.22],
    [2, 0.55],
    [3, 0.30],
    [4, 0.14],
  ];
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    let sample = 0;
    for (const [mult, amp] of partials) {
      if (freq * mult < nyquist) {
        sample += amp * Math.sin(2 * Math.PI * freq * mult * t);
      }
    }
    buf[i] = sample * gain;
  }
  return buf;
}

function mixBuffers(a, b) {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = a[i] + b[i];
  }
  return out;
}

test('detectPitchMpm achieves >= 95% accuracy within 25 cents across all 88 piano keys for sine and weak-fundamental harmonic tones', async () => {
  const { detectPitchMpm } = await loadPianoPitchModule();
  const sampleRate = 48000;
  const bufferSize = 4096;
  const totalNotes = 108 - 21 + 1;

  let sineAccurate = 0;
  let weakHarmonicAccurate = 0;

  for (let midi = 21; midi <= 108; midi += 1) {
    const expectedFreq = midiToFreq(midi);

    const sineRes = detectPitchMpm(makeSineBuffer(expectedFreq, sampleRate, bufferSize), sampleRate);
    if (sineRes && centsError(sineRes.freq, expectedFreq) <= 25) {
      sineAccurate += 1;
    }

    const weakRes = detectPitchMpm(
      makeWeakFundamentalPianoBuffer(expectedFreq, sampleRate, bufferSize),
      sampleRate,
    );
    if (weakRes && centsError(weakRes.freq, expectedFreq) <= 25) {
      weakHarmonicAccurate += 1;
    }
  }

  const sineAccuracy = sineAccurate / totalNotes;
  const weakAccuracy = weakHarmonicAccurate / totalNotes;

  assert.ok(
    sineAccuracy >= 0.95,
    `expected MPM sine accuracy >= 95%, got ${(sineAccuracy * 100).toFixed(1)}% (${sineAccurate}/${totalNotes})`,
  );
  assert.ok(
    weakAccuracy >= 0.95,
    `expected MPM weak-fundamental accuracy >= 95%, got ${(weakAccuracy * 100).toFixed(1)}% (${weakHarmonicAccurate}/${totalNotes})`,
  );
  assert.equal(detectPitchMpm(new Float32Array(bufferSize), sampleRate), null);
});

test('createSpectralPianoDetector detects G4 onset over decaying C4 and 2-note C4+E4 chord without re-triggering on decay', async () => {
  const { createSpectralPianoDetector } = await loadPianoPitchModule();
  const sampleRate = 48000;
  const fftSize = 4096;
  const c4Freq = midiToFreq(60);
  const e4Freq = midiToFreq(64);
  const g4Freq = midiToFreq(67);

  // Scenario 1: Strike C4, let it decay, then strike G4 while C4 continues decaying.
  const detector1 = createSpectralPianoDetector(fftSize);
  const c4Onset = detector1.process(makePianoHarmonicBuffer(c4Freq, sampleRate, fftSize), sampleRate, 0);
  assert.equal(c4Onset.topMidi, 60);
  assert.deepEqual(c4Onset.onsetMidis, [60]);

  for (let frame = 1; frame <= 8; frame += 1) {
    const decayGain = Math.pow(0.86, frame);
    const raw = makePianoHarmonicBuffer(c4Freq, sampleRate, fftSize);
    const decayBuf = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i += 1) decayBuf[i] = raw[i] * decayGain;
    const res = detector1.process(decayBuf, sampleRate, frame * 20);
    assert.deepEqual(res.onsetMidis, []);
  }

  const decayingC4 = makeWeakFundamentalPianoBuffer(c4Freq, sampleRate, fftSize, 0.25);
  const freshG4 = makePianoHarmonicBuffer(g4Freq, sampleRate, fftSize);
  const g4OverC4 = detector1.process(mixBuffers(decayingC4, freshG4), sampleRate, 200);
  assert.ok(
    g4OverC4.onsetMidis.includes(67),
    `expected G4 (67) onset over decaying C4, got ${JSON.stringify(g4OverC4.onsetMidis)}`,
  );
  assert.equal(g4OverC4.onsetMidis.includes(60), false);

  // Scenario 2: 2-note C4 + E4 chord onset, then decay without re-triggering.
  const detector2 = createSpectralPianoDetector(fftSize);
  const chordBuf = mixBuffers(
    makePianoHarmonicBuffer(c4Freq, sampleRate, fftSize),
    makePianoHarmonicBuffer(e4Freq, sampleRate, fftSize),
  );
  const chordOnset = detector2.process(chordBuf, sampleRate, 0);
  assert.deepEqual([...chordOnset.onsetMidis].sort((a, b) => a - b), [60, 64]);

  for (let frame = 1; frame <= 10; frame += 1) {
    const decay = Math.pow(0.85, frame);
    const decayedChord = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i += 1) {
      decayedChord[i] = chordBuf[i] * decay;
    }
    const res = detector2.process(decayedChord, sampleRate, frame * 25);
    assert.deepEqual(res.onsetMidis, []);
  }
});
