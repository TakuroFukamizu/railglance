import { DEFAULT_TRACK_CONDITION_CONFIG, TrackConditionConfig } from '../../config/track-condition-config';
import { TrackNavigationState } from '../models/location';
import { AlignmentValueKind, JourneyState, TrackSegment } from '../models/railway';
import { EMPTY_TRACK_CONDITION, TrackConditionState } from '../models/track-condition';
import { findSectionAt } from './track-alignment';
import { isDownDirection, isUpDirection } from './journey-state-estimator';

export type TrackConditionInput = {
  segment: TrackSegment | null;
  navState: TrackNavigationState;
  journey: JourneyState;
  nowMs: number;
};

type DisplayableSection = {
  id: string;
  valueKind: AlignmentValueKind;
  confidence: number;
};

type HeldSection = { segmentId: string; sectionId: string; sinceMs: number };

/** Phase A shows exact or verified hand-entered values only; estimates stay off the HUD. */
const DISPLAYABLE_KINDS: ReadonlySet<AlignmentValueKind> = new Set(['authoritative', 'curated']);

/**
 * Picks the curve and gradient section under the current track position and decides
 * whether to show them (docs/CURVE_RADIUS_AND_GRADIENT_DESIGN.md 7, 7.2).
 *
 * Hysteresis: a section starts showing at enterConfidence and stays at keepConfidence.
 * While the position stays in the same section it is shown for at least minimumDisplayMs,
 * but leaving the section, changing segment, losing the route or going 'lost' clears it at once.
 */
export class TrackConditionEstimator {
  private heldCurve: HeldSection | null = null;
  private heldGradient: HeldSection | null = null;

  constructor(private readonly config: TrackConditionConfig = DEFAULT_TRACK_CONDITION_CONFIG) {}

  public update({ segment, navState, journey, nowMs }: TrackConditionInput): TrackConditionState {
    const trackPositionMeters = navState.trackPositionMeters;
    if (
      !segment ||
      trackPositionMeters === null ||
      navState.mode === 'lost' ||
      !journey.line ||
      journey.status !== 'TRACKING'
    ) {
      this.reset();
      return EMPTY_TRACK_CONDITION;
    }

    const lineId = journey.line.id;
    const localOffsetMeters = trackPositionMeters - (segment.startOffsetMeters ?? 0);
    const positionConfidence = Math.min(journey.confidence, navState.confidence);

    const curveCandidate = findSectionAt(segment.curveSections, localOffsetMeters);
    const curve = curveCandidate && curveCandidate.minRadiusMeters <= this.curveMaxRadiusMeters(lineId)
      ? curveCandidate
      : null;
    const shownCurve = this.hold('curve', curve, segment.id, positionConfidence, nowMs);

    const gradientCandidate = findSectionAt(segment.gradientSections, localOffsetMeters);
    const gradient = gradientCandidate &&
      Math.abs(gradientCandidate.gradientPermilleForward) >= this.gradientMinAbsPermille(lineId)
      ? gradientCandidate
      : null;
    const shownGradient = this.hold('gradient', gradient, segment.id, positionConfidence, nowMs);

    const directionKnown = journey.directionConfirmed === true &&
      (isUpDirection(journey.direction) || isDownDirection(journey.direction));
    let gradientPermille: number | null = null;
    if (shownGradient) {
      const forward = shownGradient.gradientPermilleForward;
      const signed = isDownDirection(journey.direction) ? -forward : forward;
      gradientPermille = Math.round(directionKnown ? signed : Math.abs(forward));
    }

    return {
      curveRadiusMeters: shownCurve ? Math.round(shownCurve.minRadiusMeters / 10) * 10 : null,
      curveSectionId: shownCurve?.id ?? null,
      gradientPermille,
      gradientDirectionKnown: shownGradient !== null && directionKnown,
      gradientSectionId: shownGradient?.id ?? null,
      curveValueKind: shownCurve?.valueKind ?? null,
      gradientValueKind: shownGradient?.valueKind ?? null,
      confidence: positionConfidence,
    };
  }

  public reset(): void {
    this.heldCurve = null;
    this.heldGradient = null;
  }

  private hold<T extends DisplayableSection>(
    kind: 'curve' | 'gradient',
    section: T | null,
    segmentId: string,
    positionConfidence: number,
    nowMs: number
  ): T | null {
    const held = kind === 'curve' ? this.heldCurve : this.heldGradient;
    let next: HeldSection | null = null;
    let shown: T | null = null;

    if (section && DISPLAYABLE_KINDS.has(section.valueKind)) {
      const confidence = Math.min(positionConfidence, section.confidence);
      const isHeld = held !== null && held.segmentId === segmentId && held.sectionId === section.id;
      if (isHeld && (confidence >= this.config.keepConfidence || nowMs - held.sinceMs < this.config.minimumDisplayMs)) {
        next = held;
        shown = section;
      } else if (!isHeld && confidence >= this.config.enterConfidence) {
        next = { segmentId, sectionId: section.id, sinceMs: nowMs };
        shown = section;
      }
    }

    if (kind === 'curve') this.heldCurve = next;
    else this.heldGradient = next;
    return shown;
  }

  private curveMaxRadiusMeters(lineId: string): number {
    const override = this.config.lineOverrides[lineId]?.curveMaxRadiusMeters;
    if (override !== undefined) return override;
    return this.config.highSpeedLineIds.includes(lineId)
      ? this.config.highSpeedCurveMaxRadiusMeters
      : this.config.conventionalCurveMaxRadiusMeters;
  }

  private gradientMinAbsPermille(lineId: string): number {
    return this.config.lineOverrides[lineId]?.gradientMinAbsPermille ?? this.config.gradientMinAbsPermille;
  }
}
