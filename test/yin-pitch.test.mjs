import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;
let yinModule;
let pianoPitchModule;
let micAdapterModule;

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

async function loadMicAdapterModule() {
  if (!micAdapterModule) {
    const server = await ensureViteServer();
    micAdapterModule = await server.ssrLoadModule('/src/input/mic-adapter.ts');
  }
  return micAdapterModule;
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

test('createMicNoteArbiter fires sustained + gently modulated piano note once without phantom re-triggers', async () => {
  const { createMicNoteArbiter } = await loadMicAdapterModule();
  const arbiter = createMicNoteArbiter();
  const events = [];

  // Frame 1 clean strike -> immediate 'on'.
  events.push(
    ...arbiter.processFrame({
      rms: 0.06,
      freq: 440,
      clarity: 0.94,
      nowMs: 0,
      topMidi: 69,
      candidates: [69],
    }),
  );

  // Sustained beating modulation over 800ms (+/- 22% gentle string beating, never dropping to a sharp trough).
  const rmsPattern = [0.055, 0.044, 0.052, 0.041, 0.050, 0.038, 0.048, 0.039, 0.046];
  for (let i = 0; i < 40; i += 1) {
    const nowMs = (i + 1) * 20;
    const rms = rmsPattern[i % rmsPattern.length];
    events.push(
      ...arbiter.processFrame({
        rms,
        freq: 440,
        clarity: 0.91,
        nowMs,
        topMidi: 69,
        candidates: [],
      }),
    );
  }

  // Silence for 210ms releases the note cleanly.
  events.push(
    ...arbiter.processFrame({
      rms: 0.0002,
      freq: 0,
      clarity: 0,
      nowMs: 1020,
      topMidi: null,
      candidates: [],
    }),
  );

  assert.deepEqual(
    events.map((e) => [e.kind, e.pitch]),
    [
      ['on', 69],
      ['off', 69],
    ],
  );
});

test('newest-2048 window + 3-frame delayed baseline + arbiter detect a 60ms staccato strike immediately', async () => {
  const { createAdaptiveMpmDetector, createSpectralPianoDetector } = await loadPianoPitchModule();
  const { createMicNoteArbiter } = await loadMicAdapterModule();
  const sampleRate = 48000;
  const bufferSize = 4096;
  const c5Freq = midiToFreq(72);

  const mpm = createAdaptiveMpmDetector(2048, bufferSize);
  const spectral = createSpectralPianoDetector(bufferSize);
  const arbiter = createMicNoteArbiter();

  // Simulate a 60ms staccato tone arriving only in the newest ~2048 samples of a 4096 buffer
  // after 2 frames of rising pre-attack ramp (20ms each).
  const makeTailTone = (gain, sampleCount) => {
    const buf = new Float32Array(bufferSize);
    const tone = makePianoHarmonicBuffer(c5Freq, sampleRate, sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      buf[bufferSize - sampleCount + i] = tone[i] * gain;
    }
    return buf;
  };

  // Frame 0 (t=0): silent room noise floor -> no onset.
  const quiet = new Float32Array(bufferSize);
  const s0 = spectral.process(quiet, sampleRate, 0);
  const m0 = mpm.detect(quiet, sampleRate);
  assert.deepEqual(
    arbiter.processFrame({
      rms: m0?.rms ?? 0,
      freq: m0?.freq ?? 0,
      clarity: m0?.clarity ?? 0,
      nowMs: 0,
      topMidi: s0.topMidi,
      candidates: s0.onsetMidis,
    }),
    [],
  );

  // Frame 1 (t=20ms): 60ms staccato note occupies newest 2048 samples -> triggers immediately (< 3 frames).
  const strikeBuf = makeTailTone(0.5, 2048);
  const m1 = mpm.detect(strikeBuf, sampleRate);
  const s1 = spectral.process(strikeBuf, sampleRate, 20);
  assert.ok(m1 !== null && centsError(m1.freq, c5Freq) <= 25, 'adaptive MPM should lock onto newest 2048 staccato');
  assert.ok(s1.onsetMidis.includes(72), `spectral detector should fire C5 onset immediately, got ${JSON.stringify(s1.onsetMidis)}`);

  const onsetEvents = arbiter.processFrame({
    rms: m1.rms,
    freq: m1.freq,
    clarity: m1.clarity,
    nowMs: 20,
    topMidi: s1.topMidi,
    candidates: s1.onsetMidis,
  });
  assert.deepEqual(onsetEvents.map((e) => [e.kind, e.pitch]), [['on', 72]]);
});

test('createMicNoteArbiter suppresses decaying tail within 600ms of off while allowing fresh re-strike >= 180ms gap', async () => {
  const { createMicNoteArbiter } = await loadMicAdapterModule();
  const arbiter = createMicNoteArbiter();

  // Strike A4 at t=0, release at t=40 -> off at t=250.
  const ev0 = arbiter.processFrame({ rms: 0.06, freq: 440, clarity: 0.95, nowMs: 0, topMidi: 69, candidates: [69] });
  assert.deepEqual(ev0.map((e) => [e.kind, e.pitch]), [['on', 69]]);
  assert.deepEqual(
    arbiter.processFrame({ rms: 0.02, freq: 440, clarity: 0.9, nowMs: 40, topMidi: 69, candidates: [] }),
    [],
  );
  // Silence until t=250 -> emits 'off' and enters 600ms tail suppression.
  const evOff = arbiter.processFrame({ rms: 0.0005, freq: 0, clarity: 0, nowMs: 250, topMidi: null, candidates: [] });
  assert.deepEqual(evOff.map((e) => [e.kind, e.pitch]), [['off', 69]]);

  // Residual decaying tail at t=300..400 (< 180ms gap and decaying RMS) stays suppressed.
  for (const [t, rms] of [
    [300, 0.014],
    [340, 0.012],
    [380, 0.013],
    [410, 0.010],
  ]) {
    const tailEv = arbiter.processFrame({
      rms,
      freq: 440,
      clarity: 0.89,
      nowMs: t,
      topMidi: 69,
      candidates: [],
    });
    assert.deepEqual(tailEv, [], `expected decaying tail at t=${t}ms to stay suppressed`);
  }

  // Even at t=480 (230ms after off, still inside 600ms), gentle decaying tail without jump stays suppressed.
  assert.deepEqual(
    arbiter.processFrame({ rms: 0.011, freq: 440, clarity: 0.89, nowMs: 480, topMidi: 69, candidates: [] }),
    [],
  );

  // Fresh struck note at t=520 (270ms >= 180ms gap after off) with crisp RMS jump + spectral impulse triggers cleanly.
  const reStrike = arbiter.processFrame({
    rms: 0.055,
    freq: 440,
    clarity: 0.95,
    nowMs: 520,
    topMidi: 69,
    candidates: [69],
  });
  assert.deepEqual(reStrike.map((e) => [e.kind, e.pitch]), [['on', 69]]);
});

test('createAdaptiveMpmDetector falls back to 4096 for <140Hz bass notes and arbiter filters harmonic ghosts of strong MPM', async () => {
  const { createAdaptiveMpmDetector } = await loadPianoPitchModule();
  const { createMicNoteArbiter } = await loadMicAdapterModule();
  const sampleRate = 48000;
  const adaptive = createAdaptiveMpmDetector(2048, 4096);

  // C2 (~65.4 Hz, MIDI 36) is < 140 Hz -> 4096 fallback locks accurately within 25 cents.
  const c2Freq = midiToFreq(36);
  const c2Buf = makePianoHarmonicBuffer(c2Freq, sampleRate, 4096);
  const c2Res = adaptive.detect(c2Buf, sampleRate);
  assert.ok(c2Res !== null, 'expected C2 detection via 4096 low-bass fallback');
  assert.ok(centsError(c2Res.freq, c2Freq) <= 25, `expected <= 25 cents on C2, got ${centsError(c2Res.freq, c2Freq).toFixed(2)}`);

  // Harmonic ghosts (+12, +19) of strong MPM C4 (60) are rejected, while genuine E4 (64) joins.
  const arbiter = createMicNoteArbiter();
  const events = arbiter.processFrame({
    rms: 0.06,
    freq: midiToFreq(60),
    clarity: 0.93,
    nowMs: 0,
    topMidi: 60,
    candidates: [72, 79, 64],
  });
  assert.deepEqual(events.map((e) => [e.kind, e.pitch]), [
    ['on', 60],
    ['on', 64],
  ]);
});
