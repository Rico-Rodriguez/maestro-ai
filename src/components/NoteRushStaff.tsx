import { getDiatonicSpelling, getStaffYOffset } from '../music/pitch';
import type {
  NoteRushCard,
  NoteRushClef,
  NoteRushLandmark,
  NoteRushState,
} from '../practice/note-rush';
import { getKeyStickerColor } from './note-colors';

export interface NoteRushStaffProps {
  clef: NoteRushClef;
  activeCard: NoteRushCard;
  upcomingCards: readonly NoteRushCard[];
  landmarks: readonly NoteRushLandmark[];
  showLandmarks: boolean;
  colorNotes: boolean;
  darkMode: boolean;
  feedback: NoteRushState['lastFeedback'];
}

const STAFF_LINE_INDICES = [0, 1, 2, 3, 4] as const;
const SVG_WIDTH = 440;
const SINGLE_HEIGHT = 180;
const GRAND_HEIGHT = 226;
const SINGLE_BOTTOM_Y = 124;
const GRAND_TREBLE_BOTTOM_Y = 92;
const GRAND_BASS_BOTTOM_Y = 176;
const SINGLE_STEP_PX = 9;
const GRAND_STEP_PX = 7;

const LANDMARK_X = 116;
const ACTIVE_X = 228;
const UPCOMING_XS = [318, 384] as const;
const UPCOMING_OPACITIES = [0.34, 0.16] as const;

function ledgerStepsForOffset(stepOffset: number): number[] {
  const steps: number[] = [];
  if (stepOffset <= -2) {
    for (let s = -2; s >= stepOffset; s -= 2) {
      steps.push(s);
    }
  } else if (stepOffset >= 10) {
    for (let s = 10; s <= stepOffset; s += 2) {
      steps.push(s);
    }
  }
  return steps;
}

function bottomYForClef(displayClef: NoteRushClef, cardClef: 'treble' | 'bass'): number {
  if (displayClef === 'grand') {
    return cardClef === 'treble' ? GRAND_TREBLE_BOTTOM_Y : GRAND_BASS_BOTTOM_Y;
  }
  return SINGLE_BOTTOM_Y;
}

export default function NoteRushStaff({
  clef,
  activeCard,
  upcomingCards,
  landmarks,
  showLandmarks,
  colorNotes,
  darkMode,
  feedback,
}: NoteRushStaffProps) {
  const isGrand = clef === 'grand';
  const svgHeight = isGrand ? GRAND_HEIGHT : SINGLE_HEIGHT;
  const stepPx = isGrand ? GRAND_STEP_PX : SINGLE_STEP_PX;
  const staffLeft = isGrand ? 32 : 24;
  const staffRight = 418;

  const rx = isGrand ? 7.4 : 9.5;
  const ry = isGrand ? 5.3 : 6.8;
  const stemLen = isGrand ? 34 : 42;
  const ledgerHalf = isGrand ? 13 : 16;
  const accidentalOffset = isGrand ? 15 : 18;
  const accidentalFontSize = isGrand ? 18 : 22;

  const inkHex = darkMode ? '#f3eaf0' : '#2a1d22';
  const staffStroke = darkMode ? '#b9a9b4' : '#6b5560';
  const staffOpacity = darkMode ? 0.42 : 0.34;
  const ledgerStroke = darkMode ? '#d5c7d1' : '#2a1d22';
  const ledgerOpacity = darkMode ? 0.72 : 0.65;
  const landmarkRingStroke = darkMode ? '#f06595' : '#d6336c';
  const landmarkTextFill = darkMode ? '#b9a9b4' : '#6b5560';

  const activeBandFill =
    feedback.status === 'wrong'
      ? darkMode
        ? 'rgba(229, 72, 77, 0.12)'
        : 'rgba(220, 38, 38, 0.08)'
      : darkMode
        ? 'rgba(240, 101, 149, 0.1)'
        : 'rgba(214, 51, 108, 0.075)';

  const renderStaffLines = (bottomY: number, keyPrefix: string) =>
    STAFF_LINE_INDICES.map((lineIdx) => {
      const y = bottomY - lineIdx * stepPx * 2;
      return (
        <line
          key={`${keyPrefix}-${lineIdx}`}
          x1={staffLeft}
          y1={y}
          x2={staffRight}
          y2={y}
          stroke={staffStroke}
          strokeOpacity={staffOpacity}
          strokeWidth={1.2}
        />
      );
    });

  const renderCard = (
    card: NoteRushCard,
    cx: number,
    noteColor: string,
    opacity: number,
  ) => {
    const { alter } = getDiatonicSpelling(card.midi, card.preferFlats);
    const stepOffset = getStaffYOffset(card.midi, card.clef, card.preferFlats);
    const bottomY = bottomYForClef(clef, card.clef);
    const cy = bottomY - stepOffset * stepPx;
    const ledgerSteps = ledgerStepsForOffset(stepOffset);
    const stemUp = stepOffset < 4;
    const stemX = stemUp ? cx + rx - 0.8 : cx - rx + 0.8;
    const stemY2 = stemUp ? cy - stemLen : cy + stemLen;

    return (
      <g opacity={opacity}>
        {ledgerSteps.map((step) => {
          const ly = bottomY - step * stepPx;
          return (
            <line
              key={step}
              x1={cx - ledgerHalf}
              y1={ly}
              x2={cx + ledgerHalf}
              y2={ly}
              stroke={ledgerStroke}
              strokeOpacity={ledgerOpacity}
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          );
        })}

        {alter !== 0 ? (
          <text
            x={cx - accidentalOffset}
            y={cy + accidentalFontSize * 0.34}
            fill={noteColor}
            fontSize={accidentalFontSize}
            fontWeight="700"
            fontFamily="Georgia, serif"
            textAnchor="middle"
          >
            {alter > 0 ? '♯' : '♭'}
          </text>
        ) : null}

        <line
          x1={stemX}
          y1={cy}
          x2={stemX}
          y2={stemY2}
          stroke={noteColor}
          strokeWidth={1.85}
          strokeLinecap="round"
        />

        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          transform={`rotate(-18 ${cx} ${cy})`}
          fill={noteColor}
        />
      </g>
    );
  };

  const activeColor = colorNotes ? getKeyStickerColor(activeCard.midi).bg : inkHex;
  const activeKey =
    feedback.status === 'wrong' ? `active-wrong-${feedback.token}` : 'active-steady';
  const hitRing =
    feedback.status === 'hit' && feedback.playedPitch !== null
      ? (() => {
          const hitClef: 'treble' | 'bass' =
            clef === 'grand' ? (feedback.playedPitch < 60 ? 'bass' : 'treble') : clef;
          const hitStep = getStaffYOffset(feedback.playedPitch, hitClef, false);
          return {
            cy: bottomYForClef(clef, hitClef) - hitStep * stepPx,
            color: colorNotes ? getKeyStickerColor(feedback.playedPitch).bg : inkHex,
          };
        })()
      : null;

  const trebleTopY = GRAND_TREBLE_BOTTOM_Y - 8 * GRAND_STEP_PX;
  const grandMidY = (trebleTopY + GRAND_BASS_BOTTOM_Y) / 2;

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
        role="img"
        aria-label="Note Rush musical staff"
        className="mx-auto block h-auto w-full max-w-[560px] select-none"
      >
        <rect
          x={ACTIVE_X - 30}
          y={12}
          width={60}
          height={svgHeight - 24}
          rx={14}
          fill={activeBandFill}
        />

        {isGrand ? (
          <>
            {renderStaffLines(GRAND_TREBLE_BOTTOM_Y, 'treble')}
            {renderStaffLines(GRAND_BASS_BOTTOM_Y, 'bass')}
            <line
              x1={staffLeft}
              y1={trebleTopY}
              x2={staffLeft}
              y2={GRAND_BASS_BOTTOM_Y}
              stroke={inkHex}
              strokeWidth={2.2}
            />
            <path
              d={`M ${staffLeft - 4} ${trebleTopY} C ${staffLeft - 14} ${trebleTopY + 14}, ${staffLeft - 7} ${grandMidY - 12}, ${staffLeft - 17} ${grandMidY} C ${staffLeft - 7} ${grandMidY + 12}, ${staffLeft - 14} ${GRAND_BASS_BOTTOM_Y - 14}, ${staffLeft - 4} ${GRAND_BASS_BOTTOM_Y}`}
              fill="none"
              stroke={inkHex}
              strokeWidth={2}
              strokeLinecap="round"
            />
            <text
              x={staffLeft + 8}
              y={GRAND_TREBLE_BOTTOM_Y - 11}
              fill={inkHex}
              fontSize="48"
              fontFamily="Georgia, serif"
            >
              𝄞
            </text>
            <text
              x={staffLeft + 8}
              y={GRAND_BASS_BOTTOM_Y - 17}
              fill={inkHex}
              fontSize="39"
              fontFamily="Georgia, serif"
            >
              𝄢
            </text>
          </>
        ) : (
          <>
            {renderStaffLines(SINGLE_BOTTOM_Y, clef)}
            <line
              x1={staffLeft}
              y1={SINGLE_BOTTOM_Y - 8 * SINGLE_STEP_PX}
              x2={staffLeft}
              y2={SINGLE_BOTTOM_Y}
              stroke={inkHex}
              strokeWidth={2.2}
            />
            {clef === 'treble' ? (
              <text
                x={staffLeft + 8}
                y={SINGLE_BOTTOM_Y - 14}
                fill={inkHex}
                fontSize="62"
                fontFamily="Georgia, serif"
              >
                𝄞
              </text>
            ) : (
              <text
                x={staffLeft + 8}
                y={SINGLE_BOTTOM_Y - 22}
                fill={inkHex}
                fontSize="50"
                fontFamily="Georgia, serif"
              >
                𝄢
              </text>
            )}
          </>
        )}

        {showLandmarks ? (
          <g className="pointer-events-none">
            {landmarks.map((lm) => {
              const stepOffset = getStaffYOffset(lm.midi, lm.clef, false);
              const bottomY = bottomYForClef(clef, lm.clef);
              const cy = bottomY - stepOffset * stepPx;
              const ledgerSteps = ledgerStepsForOffset(stepOffset);
              return (
                <g key={`${lm.clef}-${lm.midi}`}>
                  {ledgerSteps.map((step) => {
                    const ly = bottomY - step * stepPx;
                    return (
                      <line
                        key={step}
                        x1={LANDMARK_X - ledgerHalf + 2}
                        y1={ly}
                        x2={LANDMARK_X + ledgerHalf - 2}
                        y2={ly}
                        stroke={landmarkRingStroke}
                        strokeOpacity={0.28}
                        strokeWidth={1.2}
                      />
                    );
                  })}
                  <ellipse
                    cx={LANDMARK_X}
                    cy={cy}
                    rx={rx * 0.88}
                    ry={ry * 0.88}
                    transform={`rotate(-18 ${LANDMARK_X} ${cy})`}
                    fill="none"
                    stroke={landmarkRingStroke}
                    strokeOpacity={0.35}
                    strokeWidth={1.3}
                    strokeDasharray="2.5 2"
                  />
                  <text
                    x={LANDMARK_X + rx + 6}
                    y={cy + 3.5}
                    fill={landmarkTextFill}
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-mono)"
                  >
                    {lm.label}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}

        {upcomingCards.slice(0, 2).map((card, idx) => {
          const cx = UPCOMING_XS[idx];
          const opacity = UPCOMING_OPACITIES[idx];
          const previewColor = colorNotes ? getKeyStickerColor(card.midi).bg : inkHex;
          return (
            <g key={`upcoming-${idx}-${card.clef}-${card.midi}`}>
              {renderCard(card, cx, previewColor, opacity)}
            </g>
          );
        })}

        <g
          key={activeKey}
          className={feedback.status === 'wrong' ? 'key-wiggle' : undefined}
        >
          {renderCard(activeCard, ACTIVE_X, activeColor, 1)}
        </g>

        {hitRing ? (
          <circle
            key={`hit-ring-${feedback.token}`}
            cx={ACTIVE_X}
            cy={hitRing.cy}
            r={14}
            fill="none"
            stroke={hitRing.color}
            strokeWidth={2}
            className="hit-ring-pop pointer-events-none"
          />
        ) : null}
      </svg>
    </div>
  );
}
