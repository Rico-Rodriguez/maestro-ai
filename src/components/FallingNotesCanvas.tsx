import { useEffect, useMemo, useRef, useState } from 'react';
import type { NoteEvent, TimeSigPoint } from '../music/types';
import type { PracticeGrade } from '../practice/engine';
import {
  grooveProgressForStreak,
  multiplierForStreak,
  RIBBON_DISSOLVE_MS,
  RIBBON_HOLD_MIN_BEATS,
  stageIntensityForStreak,
  type HitJudgement,
} from '../practice/groove';
import {
  getKeyStickerColor,
  getNotePalette,
  type ColorMode,
  type NotePalette,
} from './note-colors';
import type { PianoLayout } from './piano-geometry';

export interface HoldTrail {
  note: NoteEvent;
  startedMs: number;
  durationMs: number;
  source: string;
  releasingAtMs?: number;
}

export interface FallingNotesCanvasProps {
  events: NoteEvent[];
  layout: PianoLayout;
  timeSignatures: TimeSigPoint[];
  defaultBeatsPerMeasure: number;
  grades: Record<string, PracticeGrade>;
  holdTrails?: ReadonlyMap<number, HoldTrail>;
  pressedPitches?: ReadonlySet<number>;
  getLiveBeat: () => number;
  darkMode: boolean;
  colorMode?: ColorMode;
  onColorModeChange?: (mode: ColorMode) => void;
  flushBottom?: boolean;
  hideToolbar?: boolean;
  canShiftOctave?: boolean;
  octaveShift?: number;
  onOctaveShift?: (delta: number) => void;
  expectedPitches?: readonly number[];
  playfulMode?: boolean;
  lookaheadOverride?: number;
  streak?: number;
  bestStreak?: number;
  scorePoints?: number;
  lastJudgement?: { text: HitJudgement; token: number } | null;
  milestoneText?: { text: string; token: number } | null;
  phraseSweepToken?: number;
}

interface MeasureLine {
  measure: number;
  beat: number;
}

interface BloomBurst {
  x: number;
  y: number;
  age: number;
  duration: number;
  color: string;
  maxScale: number;
}

interface DriftingPetal {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  age: number;
  duration: number;
  color: string;
}

interface ShockwaveRing {
  x: number;
  y: number;
  age: number;
  duration: number;
  color: string;
  echo: boolean;
}

interface JudgementStamp {
  x: number;
  y: number;
  text: HitJudgement;
  age: number;
  duration: number;
}

interface StarSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  age: number;
  duration: number;
  color: string;
}

interface StageStar {
  nx: number;
  ny: number;
  r: number;
  phase: number;
  speed: number;
}

interface StageFirefly {
  x: number;
  y: number;
  vy: number;
  r: number;
  phase: number;
  swayAmp: number;
  age: number;
  duration: number;
}

interface DrawableBar {
  ev: NoteEvent;
  barX: number;
  barW: number;
  colW: number;
  isBlack: boolean;
  clampedTop: number;
  barH: number;
  palette: NotePalette;
  isActive: boolean;
}

const STRIKE_OFFSET_PX = 8;
const FLUSH_STRIKE_OFFSET_PX = 2;
const NOTE_TOP_GAP_PX = 2.5;
const MAX_PETALS = 60;
const MAX_STAR_SPARKS = 140;
const MAX_FIREFLIES = 24;
const PETAL_GRAVITY = 140;
const SPARK_GRAVITY = 120;
const OCTAVE_WATERMARKS = new Set(['C2', 'C3', 'C4', 'C5', 'C6']);

const STAGE_STARS: readonly StageStar[] = Array.from({ length: 38 }, (_, i) => {
  const frac = (seed: number) => {
    const v = Math.sin((i + 1) * seed) * 43758.5453;
    return v - Math.floor(v);
  };
  return {
    nx: 0.03 + frac(12.9898) * 0.94,
    ny: 0.04 + frac(78.233) * 0.56,
    r: 0.9 + frac(39.346) * 1.3,
    phase: frac(93.989) * Math.PI * 2,
    speed: 1.4 + frac(45.164) * 2.1,
  };
});

function hexToRgba(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  if (!hex.startsWith('#')) return hex;
  const raw = hex.slice(1);
  if (raw.length === 3) {
    const r = Number.parseInt(raw[0] + raw[0], 16);
    const g = Number.parseInt(raw[1] + raw[1], 16);
    const b = Number.parseInt(raw[2] + raw[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`;
  }
  if (raw.length === 6) {
    const r = Number.parseInt(raw.slice(0, 2), 16);
    const g = Number.parseInt(raw.slice(2, 4), 16);
    const b = Number.parseInt(raw.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`;
  }
  return hex;
}

const SPEED_OPTIONS = [
  { id: 'slow', label: 'Slow', beats: 8 },
  { id: 'normal', label: 'Normal', beats: 6 },
  { id: 'fast', label: 'Fast', beats: 4.2 },
] as const;

const PALETTE_HIT: NotePalette = {
  top: '#16a34a',
  bottom: '#16a34a',
  border: 'rgba(255, 255, 255, 0.7)',
  glow: 'rgba(22, 163, 74, 0.25)',
  stickerBg: '#16a34a',
  stickerText: '#ffffff',
};

const PALETTE_MISS: NotePalette = {
  top: '#dc2626',
  bottom: '#dc2626',
  border: 'rgba(255, 255, 255, 0.7)',
  glow: 'rgba(220, 38, 38, 0.25)',
  stickerBg: '#dc2626',
  stickerText: '#ffffff',
};

function buildMeasureLines(
  timeSignatures: readonly TimeSigPoint[],
  defaultBeatsPerMeasure: number,
  maxBeat: number,
): { lines: MeasureLine[]; tailBpb: number } {
  const safeDefault = Math.max(0.25, defaultBeatsPerMeasure || 4);
  const sorted = [...timeSignatures].sort((a, b) => a.beat - b.beat);
  const lines: MeasureLine[] = [];
  let measure = 1;
  let cursorBeat = 0;

  if (sorted.length === 0) {
    while (cursorBeat <= maxBeat) {
      lines.push({ measure, beat: cursorBeat });
      measure += 1;
      cursorBeat += safeDefault;
    }
    return { lines, tailBpb: safeDefault };
  }

  if (sorted[0].beat > 1e-4) {
    const firstEnd = sorted[0].beat;
    while (cursorBeat < firstEnd - 1e-4 && cursorBeat <= maxBeat) {
      lines.push({ measure, beat: cursorBeat });
      measure += 1;
      cursorBeat += safeDefault;
    }
    cursorBeat = firstEnd;
  }

  let tailBpb = safeDefault;
  for (let i = 0; i < sorted.length; i += 1) {
    const ts = sorted[i];
    const bpb = Math.max(0.25, ts.numerator * (4 / Math.max(1, ts.denominator)));
    tailBpb = bpb;
    const hasNext = i + 1 < sorted.length;
    const segEnd = hasNext ? sorted[i + 1].beat : maxBeat;
    let beat = Math.max(cursorBeat, ts.beat);
    while ((hasNext ? beat < segEnd - 1e-4 : beat <= maxBeat) && beat <= maxBeat) {
      lines.push({ measure, beat });
      measure += 1;
      beat += bpb;
    }
    cursorBeat = hasNext ? segEnd : beat;
  }

  return { lines, tailBpb };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawFivePetalFlower(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  alpha = 1,
): void {
  if (alpha <= 0 || radius <= 0.5) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(cx, cy);
  const petalDist = radius * 0.52;
  const petalRx = radius * 0.44;
  const petalRy = radius * 0.3;

  ctx.fillStyle = color;
  for (let p = 0; p < 5; p += 1) {
    const angle = (p * Math.PI * 2) / 5 - Math.PI / 2;
    ctx.save();
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.ellipse(petalDist, 0, petalRx, petalRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.fillStyle = '#fff6d6';
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1.5, radius * 0.28), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function lowerBoundOnset(sortedEvents: readonly NoteEvent[], targetBeat: number): number {
  let lo = 0;
  let hi = sortedEvents.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedEvents[mid].onset < targetBeat) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function lowerBoundMeasure(lines: readonly MeasureLine[], targetBeat: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].beat < targetBeat) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function FallingNotesCanvas({
  events,
  layout,
  timeSignatures,
  defaultBeatsPerMeasure,
  grades,
  holdTrails,
  pressedPitches,
  getLiveBeat,
  darkMode,
  colorMode = 'rainbow',
  onColorModeChange,
  flushBottom = false,
  hideToolbar = false,
  canShiftOctave = false,
  octaveShift = 0,
  onOctaveShift,
  expectedPitches = [],
  playfulMode = colorMode === 'rainbow',
  lookaheadOverride,
  streak = 0,
  bestStreak = 0,
  scorePoints = 0,
  lastJudgement = null,
  milestoneText = null,
  phraseSweepToken = 0,
}: FallingNotesCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const [lookaheadBeats, setLookaheadBeats] = useState<number>(8);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const effectiveLookahead = lookaheadOverride ?? lookaheadBeats;

  const indexedEvents = useMemo(() => {
    const sorted = [...events].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
    const nextOnsetByIndex = new Float64Array(sorted.length);
    const nextByPitch = new Map<number, number>();
    let maxDuration = 4;
    let maxEndBeat = 32;
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const ev = sorted[i];
      nextOnsetByIndex[i] = nextByPitch.get(ev.pitch) ?? Infinity;
      nextByPitch.set(ev.pitch, ev.onset);
      if (ev.duration > maxDuration) maxDuration = ev.duration;
      const end = ev.onset + ev.duration;
      if (end > maxEndBeat) maxEndBeat = end;
    }
    return { sorted, nextOnsetByIndex, maxDuration, maxEndBeat };
  }, [events]);

  const measureIndex = useMemo(
    () => buildMeasureLines(timeSignatures, defaultBeatsPerMeasure, indexedEvents.maxEndBeat + 32),
    [timeSignatures, defaultBeatsPerMeasure, indexedEvents.maxEndBeat],
  );

  const stateRef = useRef({
    indexedEvents,
    measureIndex,
    layout,
    grades,
    holdTrails,
    pressedPitches,
    getLiveBeat,
    darkMode,
    lookaheadBeats: effectiveLookahead,
    showLabels,
    colorMode,
    flushBottom,
    hideToolbar,
    expectedPitches,
    playfulMode,
    streak,
    bestStreak,
    scorePoints,
    lastJudgement,
    milestoneText,
    phraseSweepToken,
  });
  stateRef.current = {
    indexedEvents,
    measureIndex,
    layout,
    grades,
    holdTrails,
    pressedPitches,
    getLiveBeat,
    darkMode,
    lookaheadBeats: effectiveLookahead,
    showLabels,
    colorMode,
    flushBottom,
    hideToolbar,
    expectedPitches,
    playfulMode,
    streak,
    bestStreak,
    scorePoints,
    lastJudgement,
    milestoneText,
    phraseSweepToken,
  };

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateSize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      sizeRef.current = { width, height, dpr };
      const targetW = Math.max(1, Math.round(width * dpr));
      const targetH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    window.addEventListener('resize', updateSize);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const blooms: BloomBurst[] = [];
    const petals: DriftingPetal[] = [];
    const starSparks: StarSpark[] = [];
    const shockwaves: ShockwaveRing[] = [];
    const judgementStamps: JudgementStamp[] = [];
    const fireflies: StageFirefly[] = [];
    const celebratedHitIds = new Set<string>();
    const completedHoldIds = new Set<string>();
    const beamAlpha = new Map<number, number>();
    let prevActiveIds = new Set<string>();
    let prevSortedRef = stateRef.current.indexedEvents.sorted;
    let prevLiveBeat = 0;
    let hasAdvancedBeat = false;
    let lastFrameMs = performance.now();
    let strikeFlashRemaining = 0;
    let comboPopRemaining = 0;
    let lastHitX: number | null = null;
    let lastJudgementToken = 0;
    let lastMilestoneToken = 0;
    let activeMilestone: { text: string; age: number; duration: number } | null = null;
    let stageIntensity = 0;
    let fireflySpawnAcc = 0;
    let lastPhraseSweepToken = 0;
    let phraseSweepProgress = -1;

    const spawnBloom = (x: number, y: number, color: string, maxScale: number) => {
      blooms.push({
        x,
        y,
        age: 0,
        duration: 0.65,
        color,
        maxScale,
      });
    };

    const spawnHitPetals = (x: number, y: number, w: number, color: string) => {
      for (let k = 0; k < 6; k += 1) {
        if (petals.length >= MAX_PETALS) {
          petals.shift();
        }
        const spread = (k - 2.5) / 2.5;
        petals.push({
          x: x + w * (0.3 + Math.random() * 0.4),
          y: y - 2,
          vx: spread * 48 + (Math.random() - 0.5) * 24,
          vy: -(60 + Math.random() * 50),
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 6,
          age: 0,
          duration: 0.9,
          color,
        });
      }
    };

    const spawnStarSparks = (x: number, y: number, color: string, count: number) => {
      for (let k = 0; k < count; k += 1) {
        if (starSparks.length >= MAX_STAR_SPARKS) {
          starSparks.shift();
        }
        const spread = count > 1 ? (k / (count - 1)) * 2 - 1 : 0;
        starSparks.push({
          x: x + (Math.random() - 0.5) * 8,
          y: y - 1,
          vx: spread * 68 + (Math.random() - 0.5) * 34,
          vy: -(70 + Math.random() * 115),
          r: 1.6 + Math.random() * 2.0,
          age: 0,
          duration: 0.42 + Math.random() * 0.28,
          color: Math.random() < 0.45 ? '#ffffff' : color,
        });
      }
    };

    const draw = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const { width, height, dpr } = sizeRef.current;
      if (width > 0 && height > 0) {
        const currentDpr = Math.max(1, window.devicePixelRatio || 1);
        if (currentDpr !== dpr) {
          sizeRef.current.dpr = currentDpr;
          canvas.width = Math.max(1, Math.round(width * currentDpr));
          canvas.height = Math.max(1, Math.round(height * currentDpr));
        }

        const activeDpr = sizeRef.current.dpr;
        ctx.setTransform(activeDpr, 0, 0, activeDpr, 0, 0);

        const {
          indexedEvents: evData,
          measureIndex: mData,
          layout: activeLayout,
          grades: activeGrades,
          holdTrails: activeHoldTrails,
          pressedPitches: activePressedPitches,
          getLiveBeat: readBeat,
          darkMode: isDark,
          lookaheadBeats: activeLookahead,
          showLabels: activeShowLabels,
          colorMode: activeColorMode,
          flushBottom: isFlushBottom,
          hideToolbar: isHideToolbar,
          expectedPitches: activeExpectedPitches,
          playfulMode: isPlayful,
          streak: activeStreak,
          lastJudgement: activeLastJudgement,
          milestoneText: activeMilestoneText,
          phraseSweepToken: activePhraseSweepToken,
        } = stateRef.current;

        const activeMultiplier = multiplierForStreak(activeStreak);
        const suppressChrome = isPlayful && isHideToolbar;

        const liveBeat = readBeat();
        if (evData.sorted !== prevSortedRef || liveBeat < prevLiveBeat - 0.5) {
          if (evData.sorted !== prevSortedRef) {
            beamAlpha.clear();
          }
          prevSortedRef = evData.sorted;
          celebratedHitIds.clear();
          completedHoldIds.clear();
          shockwaves.length = 0;
          starSparks.length = 0;
          judgementStamps.length = 0;
          fireflies.length = 0;
          fireflySpawnAcc = 0;
          phraseSweepProgress = -1;
          lastPhraseSweepToken = activePhraseSweepToken;
          activeMilestone = null;
          strikeFlashRemaining = 0;
          comboPopRemaining = 0;
          lastHitX = null;
          prevActiveIds = new Set<string>();
          hasAdvancedBeat = false;
        }
        if (liveBeat > prevLiveBeat + 1e-4) {
          hasAdvancedBeat = true;
        }
        prevLiveBeat = liveBeat;

        const strikeOffset = isFlushBottom ? FLUSH_STRIKE_OFFSET_PX : STRIKE_OFFSET_PX;
        const strikeY = Math.max(24, height - strikeOffset);
        const pxPerBeat = Math.max(8, strikeY / activeLookahead);
        const tailBeats = strikeOffset / pxPerBeat + 0.5;
        const visibleMinBeat = liveBeat - tailBeats;
        const visibleMaxBeat = liveBeat + activeLookahead + 0.75;

        const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
        bgGrad.addColorStop(0, isDark ? '#17131a' : '#fdf3ef');
        bgGrad.addColorStop(1, isDark ? '#1f1a22' : '#fbf7f2');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);

        const targetStageIntensity = stageIntensityForStreak(activeStreak);
        stageIntensity += (targetStageIntensity - stageIntensity) * Math.min(1, dt * 2.4);

        if (stageIntensity > 0.15) {
          const starFade = Math.min(1, (stageIntensity - 0.15) / 0.19);
          const starMaxAlpha = (isDark ? 0.68 : 0.28) * starFade;
          const starColor = isDark ? '#fff6d6' : '#d97706';
          ctx.save();
          ctx.fillStyle = starColor;
          for (let i = 0; i < STAGE_STARS.length; i += 1) {
            const s = STAGE_STARS[i];
            const twinkle = 0.42 + 0.58 * Math.sin(nowMs * 0.001 * s.speed + s.phase);
            ctx.globalAlpha = starMaxAlpha * twinkle;
            ctx.beginPath();
            ctx.arc(s.nx * width, s.ny * strikeY, s.r, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        if (stageIntensity > 0.5) {
          const auroraFade = Math.min(1, (stageIntensity - 0.5) / 0.17);
          const auroraAlpha = (isDark ? 0.22 : 0.13) * auroraFade;
          const tSec = nowMs * 0.001;
          const auroraGrad = ctx.createLinearGradient(0, 0, width, 0);
          auroraGrad.addColorStop(0, '#f472b6');
          auroraGrad.addColorStop(0.5, '#38bdf8');
          auroraGrad.addColorStop(1, '#fbbf24');
          ctx.save();
          ctx.fillStyle = auroraGrad;
          const bandHeights = [52, 36] as const;
          const bandWeights = [0.45, 0.55] as const;
          for (let b = 0; b < bandHeights.length; b += 1) {
            const maxY = Math.min(bandHeights[b], strikeY);
            ctx.globalAlpha = auroraAlpha * bandWeights[b];
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(width, 0);
            const steps = Math.max(12, Math.ceil(width / 28));
            for (let s = steps; s >= 0; s -= 1) {
              const x = (s / steps) * width;
              const wave =
                Math.sin(x * 0.012 + tSec * 0.9 + b * 0.8) * 7 +
                Math.cos(x * 0.024 - tSec * 0.65) * 4;
              const y = Math.max(8, Math.min(maxY, maxY * 0.72 + wave));
              ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }

        if (activeMultiplier >= 4) {
          fireflySpawnAcc += dt;
          while (fireflySpawnAcc >= 0.16 && fireflies.length < MAX_FIREFLIES) {
            fireflySpawnAcc -= 0.16;
            fireflies.push({
              x: (0.06 + Math.random() * 0.88) * width,
              y: strikeY - 4,
              vy: -(22 + Math.random() * 26),
              r: 1.5 + Math.random() * 1.8,
              phase: Math.random() * Math.PI * 2,
              swayAmp: 8 + Math.random() * 14,
              age: 0,
              duration: 3.0 + Math.random() * 1.8,
            });
          }
          if (fireflies.length >= MAX_FIREFLIES) {
            fireflySpawnAcc = 0;
          }
        } else {
          fireflySpawnAcc = 0;
        }

        if (fireflies.length > 0) {
          ctx.save();
          ctx.fillStyle = isDark ? '#fde047' : '#d97706';
          for (let i = fireflies.length - 1; i >= 0; i -= 1) {
            const f = fireflies[i];
            f.age += dt;
            if (f.age >= f.duration || f.y < -8) {
              fireflies.splice(i, 1);
              continue;
            }
            f.y += f.vy * dt;
            const life = f.age / f.duration;
            const fadeIn = Math.min(1, life / 0.18);
            const fadeOut = life > 0.65 ? Math.max(0, 1 - (life - 0.65) / 0.35) : 1;
            const fx = f.x + Math.sin(f.age * 2.1 + f.phase) * f.swayAmp;
            ctx.globalAlpha = (isDark ? 0.82 : 0.55) * fadeIn * fadeOut;
            ctx.beginPath();
            ctx.arc(fx, f.y, f.r, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        if (activePhraseSweepToken !== lastPhraseSweepToken) {
          lastPhraseSweepToken = activePhraseSweepToken;
          if (activePhraseSweepToken > 0) {
            phraseSweepProgress = 0;
          }
        }

        if (phraseSweepProgress >= 0) {
          phraseSweepProgress += dt / 0.9;
          if (phraseSweepProgress >= 1) {
            phraseSweepProgress = -1;
          } else {
            const sweepW = 140;
            const centerX = phraseSweepProgress * width;
            const x0 = centerX - sweepW * 0.5;
            const x1 = centerX + sweepW * 0.5;
            const sweepGrad = ctx.createLinearGradient(x0, 0, x1, 0);
            const peak = isDark ? 'rgba(253, 224, 71, 0.34)' : 'rgba(245, 158, 11, 0.24)';
            sweepGrad.addColorStop(0, 'rgba(253, 224, 71, 0)');
            sweepGrad.addColorStop(0.5, peak);
            sweepGrad.addColorStop(1, 'rgba(253, 224, 71, 0)');
            ctx.save();
            ctx.fillStyle = sweepGrad;
            ctx.fillRect(Math.max(0, x0), Math.max(0, strikeY - 18), Math.min(width, x1) - Math.max(0, x0), 26);
            ctx.restore();
          }
        }

        ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.3)' : 'rgba(42, 29, 34, 0.035)';
        for (let i = 0; i < activeLayout.blackKeys.length; i += 1) {
          const bk = activeLayout.blackKeys[i];
          ctx.fillRect(bk.x * width, 0, bk.width * width, strikeY);
        }

        ctx.lineWidth = 1;
        ctx.font = '500 10px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        for (let i = 0; i < activeLayout.whiteKeys.length; i += 1) {
          const wk = activeLayout.whiteKeys[i];
          const pc = ((wk.midi % 12) + 12) % 12;
          const x = Math.round(wk.x * width) + 0.5;
          ctx.strokeStyle = isDark
            ? pc === 0
              ? 'rgba(243, 234, 240, 0.14)'
              : 'rgba(243, 234, 240, 0.06)'
            : pc === 0
              ? 'rgba(42, 29, 34, 0.14)'
              : 'rgba(42, 29, 34, 0.06)';
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, strikeY);
          ctx.stroke();

          if (!suppressChrome && wk.isC && OCTAVE_WATERMARKS.has(wk.label)) {
            ctx.fillStyle = isDark ? 'rgba(243, 234, 240, 0.36)' : 'rgba(42, 29, 34, 0.42)';
            ctx.fillText(wk.label, x + 4, 6);
          }
        }

        const resolvePalette = (
          pitch: number,
          hand: NoteEvent['hand'],
          grade?: PracticeGrade,
        ): NotePalette => {
          if (activeColorMode === 'hands') {
            if (grade?.status === 'hit') return PALETTE_HIT;
            if (grade?.status === 'miss') return PALETTE_MISS;
          }
          return getNotePalette(pitch, hand, activeColorMode);
        };

        const activeBeamPitches = new Set<number>();
        if (activePressedPitches) {
          for (const pitch of activePressedPitches) {
            activeBeamPitches.add(pitch);
            if (!beamAlpha.has(pitch)) beamAlpha.set(pitch, 0);
          }
        }
        if (activeHoldTrails) {
          for (const [pitch, trail] of activeHoldTrails) {
            if (trail.releasingAtMs === undefined && nowMs - trail.startedMs < trail.durationMs) {
              activeBeamPitches.add(pitch);
              if (!beamAlpha.has(pitch)) beamAlpha.set(pitch, 0);
            }
          }
        }
        const beamLerp = Math.min(1, dt * 14);
        for (const [pitch, alpha] of beamAlpha) {
          const target = activeBeamPitches.has(pitch) ? 1 : 0;
          const nextAlpha = alpha + (target - alpha) * beamLerp;
          if (target === 0 && nextAlpha < 0.005) {
            beamAlpha.delete(pitch);
            continue;
          }
          beamAlpha.set(pitch, nextAlpha);
          const geom = activeLayout.byMidi.get(pitch);
          if (!geom || nextAlpha <= 0.005) continue;
          const trailHand = activeHoldTrails?.get(pitch)?.note.hand ?? 'R';
          const palette = resolvePalette(pitch, trailHand);
          const peakAlpha = (geom.isBlack ? (isDark ? 0.24 : 0.20) : (isDark ? 0.20 : 0.16)) * nextAlpha;
          const beamGrad = ctx.createLinearGradient(0, 0, 0, strikeY);
          beamGrad.addColorStop(0, hexToRgba(palette.stickerBg, 0));
          beamGrad.addColorStop(0.55, hexToRgba(palette.stickerBg, peakAlpha * 0.35));
          beamGrad.addColorStop(1, hexToRgba(palette.stickerBg, peakAlpha));
          ctx.fillStyle = beamGrad;
          ctx.fillRect(geom.x * width, 0, geom.width * width, strikeY);
        }

        const startMeasureIdx = Math.max(0, lowerBoundMeasure(mData.lines, visibleMinBeat) - 1);
        ctx.font = '500 10px Nunito, ui-rounded, system-ui, sans-serif';
        ctx.textAlign = 'left';

        const drawMeasureWithSubBeats = (measureNum: number, beat: number, nextBeat: number) => {
          ctx.strokeStyle = isDark ? 'rgba(243, 234, 240, 0.05)' : 'rgba(42, 29, 34, 0.05)';
          ctx.lineWidth = 1;
          for (let subBeat = beat + 1; subBeat < nextBeat - 0.05; subBeat += 1) {
            if (subBeat < visibleMinBeat || subBeat > visibleMaxBeat) continue;
            const subY = strikeY - (subBeat - liveBeat) * pxPerBeat;
            if (subY < 0 || subY > strikeY + 1) continue;
            const crispSubY = Math.round(subY) + 0.5;
            ctx.beginPath();
            ctx.moveTo(0, crispSubY);
            ctx.lineTo(width, crispSubY);
            ctx.stroke();
          }

          const y = strikeY - (beat - liveBeat) * pxPerBeat;
          if (y < 0 || y > strikeY + 2) return;
          const crispY = Math.round(y) + 0.5;
          ctx.strokeStyle = isDark ? 'rgba(243, 234, 240, 0.12)' : 'rgba(42, 29, 34, 0.12)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, crispY);
          ctx.lineTo(width, crispY);
          ctx.stroke();

          if (!suppressChrome) {
            const barLabel = `Bar ${measureNum}`;
            const textW = ctx.measureText(barLabel).width;
            const pillX = 6;
            const pillW = textW + 10;
            const pillH = 15;
            const pillY = crispY - pillH - 2;
            if (pillY >= 0) {
              traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 4);
              ctx.fillStyle = isDark ? 'rgba(42, 36, 48, 0.92)' : 'rgba(42, 29, 34, 0.78)';
              ctx.fill();
              ctx.fillStyle = isDark ? '#f3eaf0' : '#fffdfb';
              ctx.textBaseline = 'middle';
              ctx.fillText(barLabel, pillX + 5, pillY + pillH / 2);
            }
          }
        };

        for (let i = startMeasureIdx; i < mData.lines.length; i += 1) {
          const m = mData.lines[i];
          if (m.beat > visibleMaxBeat) break;
          const nextBeat =
            i + 1 < mData.lines.length ? mData.lines[i + 1].beat : m.beat + mData.tailBpb;
          drawMeasureWithSubBeats(m.measure, m.beat, nextBeat);
        }

        const lastKnown = mData.lines[mData.lines.length - 1];
        if (lastKnown && visibleMaxBeat > lastKnown.beat) {
          let extraMeasure = lastKnown.measure + 1;
          let extraBeat = lastKnown.beat + mData.tailBpb;
          while (extraBeat <= visibleMaxBeat) {
            const nextExtra = extraBeat + mData.tailBpb;
            if (nextExtra >= visibleMinBeat) {
              drawMeasureWithSubBeats(extraMeasure, extraBeat, nextExtra);
            }
            extraMeasure += 1;
            extraBeat = nextExtra;
          }
        }

        if (activeExpectedPitches.length > 0) {
          const seenExpected = new Set<number>();
          for (let i = 0; i < activeExpectedPitches.length; i += 1) {
            const pitch = activeExpectedPitches[i];
            if (seenExpected.has(pitch)) continue;
            seenExpected.add(pitch);
            const geom = activeLayout.byMidi.get(pitch);
            if (!geom) continue;
            const palette = resolvePalette(pitch, 'R');
            ctx.save();
            ctx.globalAlpha = 0.08;
            ctx.fillStyle = palette.stickerBg;
            ctx.fillRect(geom.x * width, 0, geom.width * width, strikeY);
            ctx.restore();
          }
        }

        const whiteBars: DrawableBar[] = [];
        const blackBars: DrawableBar[] = [];
        const nextActiveIds = new Set<string>();
        let offLeftPitch: number | null = null;
        let offRightPitch: number | null = null;
        let offLeftDist = Infinity;
        let offRightDist = Infinity;
        const startEventIdx = lowerBoundOnset(
          evData.sorted,
          visibleMinBeat - evData.maxDuration - 0.5,
        );

        for (let i = startEventIdx; i < evData.sorted.length; i += 1) {
          const ev = evData.sorted[i];
          if (ev.onset > visibleMaxBeat) break;
          const noteEnd = ev.onset + ev.duration;
          if (noteEnd < visibleMinBeat) continue;

          if (ev.pitch < activeLayout.minMidi) {
            const dist = ev.onset <= liveBeat && noteEnd >= liveBeat ? 0 : Math.abs(ev.onset - liveBeat);
            if (offLeftPitch === null || dist < offLeftDist) {
              offLeftPitch = ev.pitch;
              offLeftDist = dist;
            }
          } else if (ev.pitch > activeLayout.maxMidi) {
            const dist = ev.onset <= liveBeat && noteEnd >= liveBeat ? 0 : Math.abs(ev.onset - liveBeat);
            if (offRightPitch === null || dist < offRightDist) {
              offRightPitch = ev.pitch;
              offRightDist = dist;
            }
          }

          const geom = activeLayout.byMidi.get(ev.pitch);
          if (!geom) continue;

          const colX = geom.x * width;
          const colW = geom.width * width;
          const inset = geom.isBlack
            ? Math.min(1.5, colW * 0.08)
            : Math.max(2, colW * 0.12);
          const barX = colX + inset;
          const barW = Math.max(3, colW - inset * 2);

          const rawBottom = strikeY - (ev.onset - liveBeat) * pxPerBeat;
          const rawTop = strikeY - (noteEnd - liveBeat) * pxPerBeat;
          const clampedBottom = Math.min(height + 4, rawBottom);
          if (clampedBottom <= -2) continue;

          const minPillH = activeShowLabels && barW >= 12 ? 16 : 7;
          const nextOnsetBeat = evData.nextOnsetByIndex[i];
          const minAllowedTop = Number.isFinite(nextOnsetBeat)
            ? strikeY - (nextOnsetBeat - liveBeat) * pxPerBeat + NOTE_TOP_GAP_PX
            : -4;
          const desiredTop = Math.min(rawTop + NOTE_TOP_GAP_PX, clampedBottom - minPillH);
          const safeTop = Math.max(minAllowedTop, desiredTop);
          const clampedTop = Math.max(-4, Math.min(clampedBottom - 4, safeTop));
          const barH = Math.max(4, clampedBottom - clampedTop);

          const grade = activeGrades[ev.id];
          const palette = resolvePalette(ev.pitch, ev.hand, grade);

          const isActive = ev.onset <= liveBeat && noteEnd >= liveBeat;
          if (isActive) {
            nextActiveIds.add(ev.id);
          }

          if (grade?.status === 'hit' && !celebratedHitIds.has(ev.id)) {
            celebratedHitIds.add(ev.id);
            const hitX = barX + barW / 2;
            lastHitX = hitX;
            spawnBloom(hitX, strikeY, palette.stickerBg, 1.0);
            spawnHitPetals(barX, strikeY, barW, palette.stickerBg);
            spawnStarSparks(hitX, strikeY, palette.stickerBg, 12);
            shockwaves.push({
              x: hitX,
              y: strikeY,
              age: 0,
              duration: 0.34,
              color: palette.stickerBg,
              echo: activeMultiplier >= 3,
            });
            strikeFlashRemaining = 0.16;
            comboPopRemaining = 0.16;
          } else if (
            hasAdvancedBeat &&
            isActive &&
            !prevActiveIds.has(ev.id) &&
            !celebratedHitIds.has(ev.id) &&
            grade?.status !== 'hit'
          ) {
            spawnBloom(barX + barW / 2, strikeY, palette.stickerBg, 0.7);
          }

          if (grade?.status === 'hit' && ev.onset <= liveBeat) continue;
          if (activeHoldTrails?.get(ev.pitch)?.note.id === ev.id) continue;
          const bar: DrawableBar = {
            ev,
            barX,
            barW,
            colW,
            isBlack: geom.isBlack,
            clampedTop,
            barH,
            palette,
            isActive,
          };
          if (geom.isBlack) {
            blackBars.push(bar);
          } else {
            whiteBars.push(bar);
          }
        }
        prevActiveIds = nextActiveIds;

        const drawNoteBar = ({ ev, barX, barW, colW, isBlack, clampedTop, barH, palette }: DrawableBar) => {
          const clampedBottom = clampedTop + barH;
          const gemH =
            barH <= 18
              ? Math.max(8, barH)
              : Math.min(24, Math.max(15, barW * 0.62), barH);
          const gemTop = clampedBottom - gemH;
          const gemRadius = Math.min(barW / 2, 12, gemH / 2);

          if (ev.duration >= RIBBON_HOLD_MIN_BEATS && gemTop - clampedTop >= 6) {
            const ribW = isBlack ? Math.max(4, colW * 0.42) : Math.max(6, colW * 0.34);
            const ribX = barX + (barW - ribW) / 2;
            const ribBottom = gemTop + gemH * 0.45;
            const ribH = Math.max(4, ribBottom - clampedTop);
            const ribRadius = Math.min(ribW / 2, ribH / 2);
            const ribGrad = ctx.createLinearGradient(0, clampedTop, 0, ribBottom);
            ribGrad.addColorStop(0, hexToRgba(palette.stickerBg, 0.36));
            ribGrad.addColorStop(1, hexToRgba(palette.stickerBg, 0.85));
            traceRoundedRect(ctx, ribX, clampedTop, ribW, ribH, ribRadius);
            ctx.fillStyle = ribGrad;
            ctx.fill();
          }

          traceRoundedRect(ctx, barX, gemTop + 2, barW, gemH, gemRadius);
          ctx.fillStyle = isDark ? 'rgba(0, 0, 0, 0.32)' : 'rgba(42, 29, 34, 0.16)';
          ctx.fill();

          traceRoundedRect(ctx, barX, gemTop, barW, gemH, gemRadius);
          ctx.fillStyle = palette.stickerBg;
          ctx.fill();

          ctx.save();
          traceRoundedRect(ctx, barX, gemTop, barW, gemH, gemRadius);
          ctx.clip();
          const hlRx = Math.max(1, barW * 0.36);
          const hlRy = Math.max(1, Math.min(gemH * 0.2, 4));
          const hlY = gemTop + Math.min(gemH * 0.26, hlRy + 2);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
          ctx.beginPath();
          ctx.ellipse(barX + barW / 2, hlY, hlRx, hlRy, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          ctx.save();
          const rimGrad = ctx.createLinearGradient(0, gemTop, 0, gemTop + gemH * 0.6);
          rimGrad.addColorStop(0, 'rgba(255, 255, 255, 0.45)');
          rimGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          traceRoundedRect(
            ctx,
            barX + 0.5,
            gemTop + 0.5,
            Math.max(1, barW - 1),
            Math.max(1, gemH - 1),
            Math.max(0, gemRadius - 0.5),
          );
          ctx.lineWidth = 1;
          ctx.strokeStyle = rimGrad;
          ctx.stroke();
          ctx.restore();

          if (activeShowLabels && barW >= 10 && gemH >= 12) {
            const labelText =
              activeColorMode === 'rainbow'
                ? getKeyStickerColor(ev.pitch).shortLabel
                : barW >= 20 && gemH >= 14
                  ? ev.pitchName
                  : ev.pitchName.replace(/-?\d+$/, '');
            const fontSize = barW >= 28 ? 13 : barW >= 20 ? 11 : 9.5;
            const centerY = Math.min(gemTop + gemH / 2, strikeY - 9);
            ctx.font = `600 ${fontSize}px Nunito, ui-rounded, system-ui, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = palette.stickerText;
            ctx.fillText(labelText, barX + barW / 2, centerY, barW - 4);
          }
        };

        for (let i = 0; i < whiteBars.length; i += 1) {
          drawNoteBar(whiteBars[i]);
        }
        for (let i = 0; i < blackBars.length; i += 1) {
          drawNoteBar(blackBars[i]);
        }

        activeHoldTrails?.forEach(({ note, startedMs, durationMs, releasingAtMs }) => {
          const key = activeLayout.byMidi.get(note.pitch);
          if (!key) return;
          const colW = key.width * width;
          const center = (key.x + key.width / 2) * width;
          const palette = resolvePalette(note.pitch, note.hand, activeGrades[note.id]);
          const remaining = Math.max(0, 1 - (nowMs - startedMs) / Math.max(1, durationMs));
          const dissolveAlpha =
            releasingAtMs !== undefined
              ? Math.max(0, 1 - (nowMs - releasingAtMs) / RIBBON_DISSOLVE_MS)
              : 1;

          if (remaining <= 0) {
            if (releasingAtMs === undefined && !completedHoldIds.has(note.id)) {
              completedHoldIds.add(note.id);
              shockwaves.push({
                x: center,
                y: strikeY,
                age: 0,
                duration: 0.28,
                color: palette.stickerBg,
                echo: false,
              });
              spawnStarSparks(center, strikeY, palette.stickerBg, 4);
            }
            return;
          }
          if (dissolveAlpha <= 0) return;

          const ribW = key.isBlack ? Math.max(5, colW * 0.44) : Math.max(7, colW * 0.34);
          const trailH = Math.min(strikeY, Math.max(16, note.duration * pxPerBeat) * remaining);
          const ribTop = strikeY - trailH;
          const ribRadius = Math.min(ribW / 2, trailH / 2);

          const ribGrad = ctx.createLinearGradient(0, ribTop, 0, strikeY);
          ribGrad.addColorStop(0, hexToRgba(palette.stickerBg, 0.34 * dissolveAlpha));
          ribGrad.addColorStop(0.65, hexToRgba(palette.stickerBg, 0.85 * dissolveAlpha));
          ribGrad.addColorStop(1, hexToRgba(palette.stickerBg, 0.96 * dissolveAlpha));
          traceRoundedRect(ctx, center - ribW / 2, ribTop, ribW, trailH, ribRadius);
          ctx.fillStyle = ribGrad;
          ctx.fill();

          if (releasingAtMs === undefined) {
            const spineW = Math.min(3, Math.max(1.5, ribW * 0.4));
            const spineH = Math.max(2, trailH - 4);
            if (spineH > 4) {
              const spineGrad = ctx.createLinearGradient(0, ribTop + 2, 0, strikeY);
              spineGrad.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
              spineGrad.addColorStop(0.6, 'rgba(255, 255, 255, 0.65)');
              spineGrad.addColorStop(1, 'rgba(255, 255, 255, 0.95)');
              traceRoundedRect(ctx, center - spineW / 2, ribTop + 2, spineW, spineH, spineW / 2);
              ctx.fillStyle = spineGrad;
              ctx.fill();
            }

            if (Math.random() < dt * 12) {
              spawnStarSparks(
                center + (Math.random() - 0.5) * ribW * 0.8,
                strikeY - 2,
                palette.stickerBg,
                1,
              );
            }

            ctx.save();
            ctx.beginPath();
            ctx.arc(center, strikeY, 7.5, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.lineWidth = 2.8;
            ctx.strokeStyle = palette.stickerBg;
            ctx.stroke();
            ctx.restore();
          }
        });

        if (activeExpectedPitches.length > 0) {
          const seenPointer = new Set<number>();
          for (let i = 0; i < activeExpectedPitches.length; i += 1) {
            const pitch = activeExpectedPitches[i];
            if (seenPointer.has(pitch)) continue;
            seenPointer.add(pitch);
            const geom = activeLayout.byMidi.get(pitch);
            if (!geom) continue;

            const palette = resolvePalette(pitch, 'R');
            const cx = (geom.x + geom.width / 2) * width;
            drawFivePetalFlower(ctx, cx, strikeY - 10, 8, palette.stickerBg, 1);
          }
        }

        if (activeLastJudgement && activeLastJudgement.token !== lastJudgementToken) {
          lastJudgementToken = activeLastJudgement.token;
          judgementStamps.push({
            x: lastHitX ?? width * 0.5,
            y: strikeY - 22,
            text: activeLastJudgement.text,
            age: 0,
            duration: 0.52,
          });
          strikeFlashRemaining = 0.16;
          comboPopRemaining = 0.16;
        }
        if (activeMilestoneText && activeMilestoneText.token !== lastMilestoneToken) {
          lastMilestoneToken = activeMilestoneText.token;
          activeMilestone = {
            text: activeMilestoneText.text,
            age: 0,
            duration: 0.95,
          };
        }

        strikeFlashRemaining = Math.max(0, strikeFlashRemaining - dt);
        comboPopRemaining = Math.max(0, comboPopRemaining - dt);
        const flashFactor = strikeFlashRemaining / 0.16;

        traceRoundedRect(ctx, 0, strikeY - 6, width, 12, 5);
        const ribbonAlpha = (isDark ? 0.2 : 0.14) + 0.22 * flashFactor;
        ctx.fillStyle = isDark
          ? `rgba(240, 101, 149, ${ribbonAlpha.toFixed(3)})`
          : `rgba(214, 51, 108, ${ribbonAlpha.toFixed(3)})`;
        ctx.fill();
        traceRoundedRect(ctx, 0, strikeY - 1, width, 2, 1);
        const lineAlpha = (isDark ? 0.46 : 0.4) + 0.36 * flashFactor;
        ctx.fillStyle = isDark
          ? `rgba(240, 101, 149, ${lineAlpha.toFixed(3)})`
          : `rgba(183, 35, 85, ${lineAlpha.toFixed(3)})`;
        ctx.fill();
        if (flashFactor > 0.02) {
          traceRoundedRect(ctx, 0, strikeY - 0.75, width, 1.5, 0.75);
          ctx.fillStyle = `rgba(255, 255, 255, ${(0.34 * flashFactor).toFixed(3)})`;
          ctx.fill();
        }

        const drawOffscreenPill = (pitch: number, side: 'left' | 'right') => {
          const palette = resolvePalette(pitch, 'R');
          const shortLabel = getKeyStickerColor(pitch).shortLabel;
          const label = side === 'left' ? `\u2190 ${shortLabel}` : `${shortLabel} \u2192`;
          ctx.save();
          ctx.font = '600 11px Nunito, ui-rounded, system-ui, sans-serif';
          const textW = ctx.measureText(label).width;
          const pillH = 24;
          const pillW = Math.ceil(textW + 16);
          const pillX = side === 'left' ? 8 : width - pillW - 8;
          const pillY = Math.max(4, strikeY - 10 - pillH);

          traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
          ctx.fillStyle = palette.stickerBg;
          ctx.fill();

          ctx.fillStyle = palette.stickerText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2);
          ctx.restore();
        };

        if (offLeftPitch !== null) {
          drawOffscreenPill(offLeftPitch, 'left');
        }
        if (offRightPitch !== null) {
          drawOffscreenPill(offRightPitch, 'right');
        }

        if (blooms.length > 0) {
          for (let i = blooms.length - 1; i >= 0; i -= 1) {
            const b = blooms[i];
            b.age += dt;
            const t = b.age / b.duration;
            if (t >= 1) {
              blooms.splice(i, 1);
              continue;
            }
            const scaleProgress =
              t < 0.45
                ? 0.3 + (1.15 - 0.3) * (1 - Math.pow(1 - t / 0.45, 3))
                : 1.15 + (1.0 - 1.15) * ((t - 0.45) / 0.55);
            const alpha = t < 0.35 ? 1 : Math.max(0, 1 - (t - 0.35) / 0.65);
            drawFivePetalFlower(ctx, b.x, b.y - 6, 14 * scaleProgress * b.maxScale, b.color, alpha);
          }
        }

        if (petals.length > 0) {
          ctx.save();
          for (let i = petals.length - 1; i >= 0; i -= 1) {
            const p = petals[i];
            p.age += dt;
            if (p.age >= p.duration) {
              petals.splice(i, 1);
              continue;
            }
            p.vy += PETAL_GRAVITY * dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.rot += p.vrot * dt;

            const alpha = Math.max(0, 1 - p.age / p.duration);
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.ellipse(0, 0, 4.5, 2.6, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
          ctx.restore();
        }

        if (starSparks.length > 0) {
          ctx.save();
          for (let i = starSparks.length - 1; i >= 0; i -= 1) {
            const p = starSparks[i];
            p.age += dt;
            if (p.age >= p.duration) {
              starSparks.splice(i, 1);
              continue;
            }
            p.vy += SPARK_GRAVITY * dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;

            const t = p.age / p.duration;
            const alpha = Math.max(0, 1 - t);
            const radius = p.r * (0.45 + 0.55 * (1 - t));
            ctx.globalAlpha = alpha;
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        if (shockwaves.length > 0) {
          ctx.save();
          for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
            const s = shockwaves[i];
            s.age += dt;
            const t = s.age / s.duration;
            if (t >= 1) {
              shockwaves.splice(i, 1);
              continue;
            }
            const eased = 1 - Math.pow(1 - t, 3);
            const radius = 6 + 28 * eased;
            const alpha = Math.max(0, 1 - t) * 0.85;
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = s.color;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
            ctx.stroke();

            if (s.echo && t > 0.12) {
              ctx.globalAlpha = alpha * 0.42;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.arc(s.x, s.y, radius * 1.28, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
          ctx.restore();
        }

        if (judgementStamps.length > 0) {
          ctx.save();
          ctx.font = '600 13px Nunito, ui-rounded, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3;
          ctx.strokeStyle = isDark ? '#17131a' : '#fbf7f2';
          for (let i = judgementStamps.length - 1; i >= 0; i -= 1) {
            const stamp = judgementStamps[i];
            stamp.age += dt;
            const t = stamp.age / stamp.duration;
            if (t >= 1) {
              judgementStamps.splice(i, 1);
              continue;
            }
            const eased = 1 - Math.pow(1 - t, 3);
            const y = stamp.y - 22 * eased;
            const x = Math.max(36, Math.min(width - 36, stamp.x));
            const alpha = t < 0.72 ? 1 : Math.max(0, 1 - (t - 0.72) / 0.28);
            const popT = Math.min(1, stamp.age / 0.11);
            const popEase = 1 - Math.pow(1 - popT, 3);
            const stampScale = 1.18 - 0.18 * popEase;
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate(x, y);
            ctx.scale(stampScale, stampScale);
            ctx.fillStyle =
              stamp.text === 'Perfect'
                ? isDark
                  ? '#4cc38a'
                  : '#16a34a'
                : stamp.text === 'Great'
                  ? isDark
                    ? '#f06595'
                    : '#d6336c'
                  : isDark
                    ? '#b9a9b4'
                    : '#6b5560';
            ctx.strokeText(stamp.text, 0, 0);
            ctx.fillText(stamp.text, 0, 0);
            ctx.restore();
          }
          ctx.restore();
        }

        if (activeStreak >= 2 && width >= 180 && height >= 80) {
          const groove = grooveProgressForStreak(activeStreak);
          const popT = comboPopRemaining / 0.16;
          const popScale = 1 + 0.12 * popT;
          const tierText = groove.multiplier >= 2 ? `${groove.multiplier}x` : '';
          const showCrown = groove.multiplier >= 4;
          const crownW = showCrown ? 15 : 0;
          const comboNumText = `${activeStreak}`;
          const comboWord = 'combo';

          ctx.save();
          ctx.font = '600 13px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
          const numW = ctx.measureText(comboNumText).width;
          ctx.font = '500 11px Nunito, ui-rounded, system-ui, sans-serif';
          const wordW = ctx.measureText(comboWord).width;
          ctx.font = '600 11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
          const tierW = tierText ? ctx.measureText(tierText).width + 8 : 0;

          const padX = 10;
          const pillW = Math.ceil(padX * 2 + crownW + numW + 5 + wordW + tierW);
          const pillH = 30;
          const pillX = width - pillW - 10;
          const pillY = 10;

          ctx.translate(pillX + pillW / 2, pillY + pillH / 2);
          ctx.scale(popScale, popScale);
          ctx.translate(-(pillX + pillW / 2), -(pillY + pillH / 2));

          traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
          ctx.fillStyle = isDark ? 'rgba(31, 26, 34, 0.9)' : 'rgba(255, 253, 251, 0.92)';
          ctx.fill();
          const tierBorderAlpha = 0.1 + Math.max(0, groove.multiplier - 1) * 0.1;
          ctx.lineWidth = 1;
          ctx.strokeStyle =
            groove.multiplier >= 2
              ? isDark
                ? `rgba(240, 101, 149, ${tierBorderAlpha.toFixed(2)})`
                : `rgba(214, 51, 108, ${tierBorderAlpha.toFixed(2)})`
              : isDark
                ? 'rgba(243, 234, 240, 0.12)'
                : 'rgba(42, 29, 34, 0.1)';
          ctx.stroke();

          const textY = pillY + 12.5;
          let cursorX = pillX + padX;
          if (showCrown) {
            const cy = textY - 0.5;
            ctx.fillStyle = isDark ? '#fbbf24' : '#f59e0b';
            ctx.beginPath();
            ctx.moveTo(cursorX, cy + 3.5);
            ctx.lineTo(cursorX, cy - 3);
            ctx.lineTo(cursorX + 2.8, cy + 0.5);
            ctx.lineTo(cursorX + 5.5, cy - 4);
            ctx.lineTo(cursorX + 8.2, cy + 0.5);
            ctx.lineTo(cursorX + 11, cy - 3);
            ctx.lineTo(cursorX + 11, cy + 3.5);
            ctx.closePath();
            ctx.fill();
            cursorX += crownW;
          }

          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.font = '600 13px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = isDark ? '#f3eaf0' : '#2a1d22';
          ctx.fillText(comboNumText, cursorX, textY);
          cursorX += numW + 5;

          ctx.font = '500 11px Nunito, ui-rounded, system-ui, sans-serif';
          ctx.fillStyle = isDark ? '#b9a9b4' : '#6b5560';
          ctx.fillText(comboWord, cursorX, textY + 0.5);
          cursorX += wordW + 8;

          if (tierText) {
            ctx.font = '600 11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillStyle = isDark ? '#f06595' : '#d6336c';
            ctx.fillText(tierText, cursorX, textY);
          }

          const barX = pillX + padX;
          const barW = pillW - padX * 2;
          const barY = pillY + pillH - 6.5;
          const barH = 3.5;
          traceRoundedRect(ctx, barX, barY, barW, barH, 1.75);
          ctx.fillStyle = isDark ? 'rgba(243, 234, 240, 0.12)' : 'rgba(42, 29, 34, 0.08)';
          ctx.fill();

          const fillW = Math.max(barH, barW * groove.progress01);
          if (groove.progress01 > 0) {
            const clampedFillW = Math.min(barW, fillW);
            traceRoundedRect(ctx, barX, barY, clampedFillW, barH, 1.75);
            ctx.fillStyle = isDark ? '#f06595' : '#d6336c';
            ctx.fill();
            const sheenAlpha = 0.18 + Math.max(0, groove.multiplier - 1) * 0.12;
            traceRoundedRect(ctx, barX, barY, clampedFillW, barH * 0.5, 1);
            ctx.fillStyle = `rgba(255, 255, 255, ${sheenAlpha.toFixed(2)})`;
            ctx.fill();
          }
          ctx.restore();
        }

        if (activeMilestone) {
          activeMilestone.age += dt;
          const t = activeMilestone.age / activeMilestone.duration;
          if (t >= 1) {
            activeMilestone = null;
          } else {
            const alpha =
              t < 0.18
                ? t / 0.18
                : t > 0.72
                  ? Math.max(0, 1 - (t - 0.72) / 0.28)
                  : 1;
            const rise = Math.min(1, t / 0.28);
            const easedRise = 1 - Math.pow(1 - rise, 3);
            const pillY = 14 - 4 * easedRise;

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.font = '600 12px Nunito, ui-rounded, system-ui, sans-serif';
            const textW = ctx.measureText(activeMilestone.text).width;
            const pillW = Math.ceil(textW + 22);
            const pillH = 26;
            const pillX = Math.round((width - pillW) / 2);

            traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 13);
            ctx.fillStyle = isDark ? 'rgba(31, 26, 34, 0.9)' : 'rgba(255, 253, 251, 0.92)';
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = isDark ? 'rgba(240, 101, 149, 0.35)' : 'rgba(214, 51, 108, 0.25)';
            ctx.stroke();

            ctx.fillStyle = isDark ? '#f06595' : '#d6336c';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(activeMilestone.text, pillX + pillW / 2, pillY + pillH / 2);
            ctx.restore();
          }
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="flex flex-col w-full h-full overflow-hidden select-none">
      {!hideToolbar && (
        <div
          className={[
            'flex h-9 shrink-0 items-center justify-between gap-2 border-b px-3 text-xs',
            darkMode
              ? 'border-[#f3eaf0]/[0.08] bg-[#1f1a22] text-[#b9a9b4]'
              : 'border-[#2a1d22]/[0.08] bg-[#fffdfb] text-[#6b5560]',
          ].join(' ')}
        >
          <div className="flex items-center gap-2">
            <div
              className={[
                'inline-flex items-center rounded-[8px] p-0.5',
                darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]',
              ].join(' ')}
            >
              {SPEED_OPTIONS.map((opt) => {
                const active = lookaheadBeats === opt.beats;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLookaheadBeats(opt.beats)}
                    className={[
                      'rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors duration-150',
                      active
                        ? darkMode
                          ? 'bg-[#1f1a22] text-[#f3eaf0]'
                          : 'bg-[#fffdfb] text-[#2a1d22]'
                        : darkMode
                          ? 'text-[#b9a9b4] hover:text-[#f3eaf0]'
                          : 'text-[#6b5560] hover:text-[#2a1d22]',
                    ].join(' ')}
                    title={`Show ${opt.beats} beats ahead`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {canShiftOctave && onOctaveShift && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={octaveShift <= -2}
                  onClick={() => onOctaveShift(-1)}
                  className={[
                    'rounded-[6px] border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none',
                    darkMode
                      ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#f3eaf0] hover:bg-[#352d3c]'
                      : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#2a1d22] hover:bg-[#ede0da]',
                  ].join(' ')}
                  title="Shift keyboard down an octave"
                >
                  -8va
                </button>
                <button
                  type="button"
                  disabled={octaveShift >= 3}
                  onClick={() => onOctaveShift(1)}
                  className={[
                    'rounded-[6px] border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors duration-150 disabled:opacity-40 disabled:pointer-events-none',
                    darkMode
                      ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#f3eaf0] hover:bg-[#352d3c]'
                      : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#2a1d22] hover:bg-[#ede0da]',
                  ].join(' ')}
                  title="Shift keyboard up an octave"
                >
                  +8va
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {onColorModeChange && (
              <div
                className={[
                  'inline-flex items-center rounded-[8px] p-0.5',
                  darkMode ? 'bg-[#2a2430]' : 'bg-[#f6ebe6]',
                ].join(' ')}
              >
                {(['rainbow', 'hands'] as const).map((mode) => {
                  const active = colorMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onColorModeChange(mode)}
                      className={[
                        'rounded-[6px] px-2 py-0.5 text-[11px] font-medium transition-colors duration-150',
                        active
                          ? darkMode
                            ? 'bg-[#1f1a22] text-[#f3eaf0]'
                            : 'bg-[#fffdfb] text-[#2a1d22]'
                          : darkMode
                            ? 'text-[#b9a9b4] hover:text-[#f3eaf0]'
                            : 'text-[#6b5560] hover:text-[#2a1d22]',
                      ].join(' ')}
                    >
                      {mode === 'rainbow' ? 'Rainbow' : 'Hands'}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowLabels((prev) => !prev)}
              className={[
                'rounded-[6px] border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors duration-150',
                showLabels
                  ? darkMode
                    ? 'border-[#f06595]/60 bg-[#f06595]/15 text-[#f06595]'
                    : 'border-[#d6336c]/50 bg-[#d6336c]/10 text-[#d6336c]'
                  : darkMode
                    ? 'border-[#f3eaf0]/[0.08] bg-[#2a2430] text-[#b9a9b4] hover:text-[#f3eaf0]'
                    : 'border-[#2a1d22]/[0.08] bg-[#f6ebe6] text-[#6b5560] hover:text-[#2a1d22]',
              ].join(' ')}
              title="Toggle note pitch labels"
            >
              ABC
            </button>
          </div>
        </div>
      )}

      <div ref={containerRef} className="relative flex-1 min-h-0 w-full overflow-hidden">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
}

export default FallingNotesCanvas;
