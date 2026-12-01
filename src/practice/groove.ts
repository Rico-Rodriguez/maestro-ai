import type { PracticeMode } from './engine';

export type HitJudgement = 'Perfect' | 'Great' | 'Good';
export type SongRank = 'S' | 'A' | 'B' | 'C';

export const RIBBON_HOLD_MIN_BEATS = 0.75;
export const RIBBON_HOLD_COMPLETION_RATIO = 0.65;
export const RIBBON_MIN_VISUAL_HOLD_MS = 240;
export const RIBBON_MAX_VISUAL_HOLD_MS = 1400;
export const RIBBON_DISSOLVE_MS = 140;

export function computeVisualHoldDurationMs(durationSec: number, tempoScale: number): number {
  const scaled = (Math.max(0, durationSec) * 1000) / Math.max(0.4, tempoScale || 1);
  return Math.round(
    Math.min(
      RIBBON_MAX_VISUAL_HOLD_MS,
      Math.max(RIBBON_MIN_VISUAL_HOLD_MS, scaled * RIBBON_HOLD_COMPLETION_RATIO),
    ),
  );
}

export type GrooveProgress = {
  multiplier: number;
  progress01: number;
  nextTierAt: number | null;
};

const MILESTONES = new Set([5, 10, 15, 20, 30, 50, 75, 100]);

export function multiplierForStreak(streak: number): number {
  if (streak >= 20) return 4;
  if (streak >= 10) return 3;
  if (streak >= 5) return 2;
  return 1;
}

export function grooveProgressForStreak(streak: number): GrooveProgress {
  const safe = Math.max(0, Math.floor(streak));
  if (safe >= 20) {
    return { multiplier: 4, progress01: 1, nextTierAt: null };
  }
  if (safe >= 10) {
    return { multiplier: 3, progress01: (safe - 10) / 10, nextTierAt: 20 };
  }
  if (safe >= 5) {
    return { multiplier: 2, progress01: (safe - 5) / 5, nextTierAt: 10 };
  }
  return { multiplier: 1, progress01: safe / 5, nextTierAt: 5 };
}

export function milestoneForStreak(streak: number): string | null {
  if (!Number.isInteger(streak) || !MILESTONES.has(streak)) return null;
  return `${streak} in a row`;
}

export function judgeHit({
  mode,
  deltaMs,
  streak,
  hadPriorMiss = false,
}: {
  mode: PracticeMode;
  deltaMs: number | null;
  streak: number;
  hadPriorMiss?: boolean;
}): HitJudgement {
  if (mode === 'tempo') {
    if (deltaMs === null || !Number.isFinite(deltaMs)) return 'Good';
    const absDelta = Math.abs(deltaMs);
    if (absDelta <= 55) return 'Perfect';
    if (absDelta <= 125) return 'Great';
    return 'Good';
  }
  if (mode === 'wait') {
    if (hadPriorMiss) return 'Good';
    return streak >= 3 ? 'Perfect' : 'Great';
  }
  return 'Good';
}

export function pointsForHit(judgement: HitJudgement, multiplier: number): number {
  const base = judgement === 'Perfect' ? 100 : judgement === 'Great' ? 75 : 50;
  return base * Math.max(1, multiplier);
}

export function computeSongRank(accuracyPct: number): SongRank {
  if (accuracyPct >= 96) return 'S';
  if (accuracyPct >= 88) return 'A';
  if (accuracyPct >= 75) return 'B';
  return 'C';
}

export type CompanionMood = 'idle' | 'happy' | 'cheering' | 'encore' | 'calm' | 'celebrating';

export type CompanionState = {
  mood: CompanionMood;
  whisper: string;
  hasCrest: boolean;
  stageLabel: string;
};

export function stageIntensityForStreak(streak: number): number {
  if (streak >= 20) return 1;
  if (streak >= 10) return 0.67;
  if (streak >= 5) return 0.34;
  return 0;
}

export function stageTierLabel(streak: number): string {
  if (streak >= 20) return 'Encore · 4x';
  if (streak >= 10) return 'Aurora · 3x';
  if (streak >= 5) return 'Starlight · 2x';
  return 'Warm-Up';
}

export function deriveCompanionState({
  streak,
  lastFeedbackStatus,
  finished,
  mode,
  running,
}: {
  streak: number;
  lastFeedbackStatus: 'idle' | 'hit' | 'miss';
  finished: boolean;
  mode: PracticeMode;
  running: boolean;
}): CompanionState {
  const stageLabel = stageTierLabel(streak);
  if (finished) {
    return { mood: 'celebrating', whisper: 'Proud recital', hasCrest: true, stageLabel };
  }
  if (mode === 'listen') {
    return {
      mood: running ? 'happy' : 'idle',
      whisper: running ? 'Listening along' : 'Ready when you are',
      hasCrest: false,
      stageLabel,
    };
  }
  if (lastFeedbackStatus === 'miss') {
    return { mood: 'calm', whisper: 'Take your time', hasCrest: streak >= 5, stageLabel };
  }
  if (streak >= 20) {
    return { mood: 'encore', whisper: 'Concert magic', hasCrest: true, stageLabel };
  }
  if (streak >= 10) {
    return { mood: 'encore', whisper: 'Shining music', hasCrest: true, stageLabel };
  }
  if (streak >= 5) {
    return { mood: 'cheering', whisper: 'Lovely phrasing', hasCrest: true, stageLabel };
  }
  if (lastFeedbackStatus === 'hit') {
    return { mood: 'happy', whisper: 'Clean note', hasCrest: false, stageLabel };
  }
  return { mood: 'idle', whisper: 'Play when ready', hasCrest: false, stageLabel };
}
