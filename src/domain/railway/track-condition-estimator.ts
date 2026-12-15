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

/**
 * Keyed by line, not segment: a section id follows one curve or gradient across segment
 * boundaries (design doc 5), and the values are always re-read from the current segment.
 */
type HeldSection = { lineId: string; sectionId: string; sinceMs: number };

/** Phase A shows exact or verified hand-entered values only; estimates stay off the HUD. */
const DISPLAYABLE_KINDS: ReadonlySet<AlignmentValueKind> = new Set(['authoritative', 'curated']);

/**
 * Picks the curve and gradient section under the current track position and decides
 * whether to show them (docs/CURVE_RADIUS_AND_GRADIENT_DESIGN.md 7, 7.2).
 *
 * Hysteresis: a section starts showing at enterConfidence and stays at keepConfidence.
 * While the position stays in the same section it is shown for at least minimumDisplayMs,
 * and it stays shown up to sectionExitMarginMeters past its ends so GPS jitter does not
 * make it blink. Leaving it by more than that, moving to a segment without it, losing or
 * switching the route, being away from a manual lock or going 'lost' clears it at once.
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
      // 補正中: the HUD hides geometry, so a hold kept now would let the first visible frame
      // afterwards show at keepConfidence instead of enterConfidence.
      navState.mode === 'reacquiring' ||
      !journey.line ||
      journey.status !== 'TRACKING' ||
      // Off the manually locked line, the projection onto it is not where the train is.
      journey.manualLockAway === true ||
      // A location update may have moved navState on while the render tick was awaiting;
      // never pair a position with a segment or line it was not measured against.
      navState.segmentId !== segment.id ||
      segment.lineId !== journey.line.id
    ) {
      this.reset();
      return EMPTY_TRACK_CONDITION;
    }

    const lineId = segment.lineId;
    const localOffsetMeters = trackPositionMeters - (segment.startOffsetMeters ?? 0);
    const positionConfidence = Math.min(journey.confidence, navState.confidence);

    const curveCandidate = this.sectionAt(segment.curveSections, this.heldCurve, lineId, localOffsetMeters);
    const curve = curveCandidate && curveCandidate.minRadiusMeters <= this.curveMaxRadiusMeters(lineId)
      ? curveCandidate
      : null;
    const shownCurve = this.hold('curve', curve, lineId, positionConfidence, nowMs);

    const gradientCandidate = this.sectionAt(segment.gradientSections, this.heldGradient, lineId, localOffsetMeters);
    const gradient = gradientCandidate &&
      Math.abs(gradientCandidate.gradientPermilleForward) >= this.gradientMinAbsPermille(lineId)
      ? gradientCandidate
      : null;
    const shownGradient = this.hold('gradient', gradient, lineId, positionConfidence, nowMs);

    const directionKnown = journey.directionConfirmed === true &&
      (isUpDirection(journey.direction) || isDownDirection(journey.direction));
    let gradientPermille: number | null = null;
    if (shownGradient) {
      const forward = shownGradient.gradientPermilleForward;
      // Round the magnitude first so ±x.5 reads the same in both directions.
      const magnitude = Math.round(Math.abs(forward));
      const signed = Math.sign(forward) * (isDownDirection(journey.direction) ? -1 : 1) * magnitude;
      gradientPermille = directionKnown ? signed : magnitude;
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

  /**
   * The section under the position, or - while one is shown - that same section when the
   * position is within sectionExitMarginMeters of it, so jitter at its ends is ignored.
   */
  private sectionAt<T extends DisplayableSection & { startOffsetMeters: number; endOffsetMeters: number }>(
    sections: readonly T[] | undefined,
    held: HeldSection | null,
    lineId: string,
    offsetMeters: number
  ): T | null {
    if (held && held.lineId === lineId) {
      const margin = this.config.sectionExitMarginMeters;
      const kept = sections?.find((section) =>
        section.id === held.sectionId &&
        offsetMeters >= section.startOffsetMeters - margin &&
        offsetMeters < section.endOffsetMeters + margin
      );
      if (kept) return kept;
    }
    return findSectionAt(sections, offsetMeters);
  }

  private hold<T extends DisplayableSection>(
    kind: 'curve' | 'gradient',
    section: T | null,
    lineId: string,
    positionConfidence: number,
    nowMs: number
  ): T | null {
    const held = kind === 'curve' ? this.heldCurve : this.heldGradient;
    let next: HeldSection | null = null;
    let shown: T | null = null;

    if (section && DISPLAYABLE_KINDS.has(section.valueKind)) {
      const confidence = Math.min(positionConfidence, section.confidence);
      const isHeld = held !== null && held.lineId === lineId && held.sectionId === section.id;
      if (isHeld && (confidence >= this.config.keepConfidence || nowMs - held.sinceMs < this.config.minimumDisplayMs)) {
        next = held;
        shown = section;
      } else if (!isHeld && confidence >= this.config.enterConfidence) {
        next = { lineId, sectionId: section.id, sinceMs: nowMs };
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
