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
  startOffsetMeters: number;
  endOffsetMeters: number;
};

type PositionQuality = { routeConfidence: number; errorMeters: number };

/**
 * Keyed by line, not segment: a section id follows one curve or gradient across segment
 * boundaries (design doc 5), and the values are always re-read from the current segment.
 */
type HeldSection = { lineId: string; sectionId: string; sinceMs: number };

/** The radius as the HUD shows it; thresholds compare this, not the raw value. */
function roundRadius(meters: number): number {
  return Math.round(meters / 10) * 10;
}

/** Phase A shows exact or verified hand-entered values only; estimates stay off the HUD. */
const DISPLAYABLE_KINDS: ReadonlySet<AlignmentValueKind> = new Set(['authoritative', 'curated']);

/**
 * Picks the curve and gradient section under the current track position and decides
 * whether to show them (docs/CURVE_RADIUS_AND_GRADIENT_DESIGN.md 7, 7.2).
 *
 * A section starts showing when the route and the section are trusted (enterConfidence) and
 * the predicted position error is small against the section's length, and stays while they
 * remain at the looser keep limits - also through a GPS gap, as long as the error stays small.
 * It is shown for at least minimumDisplayMs, and up to sectionExitMarginMeters past its ends
 * when no other section lies under the position, so GPS jitter does not make it blink.
 * Leaving it by more, moving to a segment without it, losing or switching the route, a fix
 * off the polyline, being away from a manual lock or going 'lost' clears it at once.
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

    const offTrack = navState.lastPositionFixOffTrackMeters;
    const accuracy = navState.lastPositionFixAccuracyMeters;
    const offTrackMin = this.config.offTrackMinMeters;
    if (
      offTrack === null || offTrack === undefined || accuracy === null || accuracy === undefined ||
      offTrack > Math.max(accuracy, offTrackMin) ||
      // Pinned to an end vertex and clear of the track: past the end, whatever the accuracy
      // allows - every such fix projects to the same position, so it is not observed at all.
      (navState.lastPositionFixAtSegmentEnd === true && offTrack > offTrackMin) ||
      // Prediction crossed into a segment that does not start where the last one ended.
      (navState.predictedGapMeters ?? 0) > offTrackMin
    ) {
      this.reset();
      return EMPTY_TRACK_CONDITION;
    }

    const lineId = segment.lineId;
    const localOffsetMeters = trackPositionMeters - (segment.startOffsetMeters ?? 0);
    const quality: PositionQuality = {
      routeConfidence: journey.confidence,
      errorMeters: this.positionErrorMeters(navState, nowMs),
    };

    const curveCandidate = this.sectionAt(segment.curveSections, this.heldCurve, lineId, localOffsetMeters);
    const curve = curveCandidate &&
      roundRadius(curveCandidate.minRadiusMeters) <= this.curveMaxRadiusMeters(lineId)
      ? curveCandidate
      : null;
    const shownCurve = this.hold('curve', curve, lineId, quality, nowMs);

    const gradientCandidate = this.sectionAt(segment.gradientSections, this.heldGradient, lineId, localOffsetMeters);
    const gradient = gradientCandidate &&
      Math.round(Math.abs(gradientCandidate.gradientPermilleForward)) >= this.gradientMinAbsPermille(lineId)
      ? gradientCandidate
      : null;
    const shownGradient = this.hold('gradient', gradient, lineId, quality, nowMs);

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
      curveRadiusMeters: shownCurve ? roundRadius(shownCurve.minRadiusMeters) : null,
      curveSectionId: shownCurve?.id ?? null,
      gradientPermille,
      gradientDirectionKnown: shownGradient !== null && directionKnown,
      gradientSectionId: shownGradient?.id ?? null,
      curveValueKind: shownCurve?.valueKind ?? null,
      gradientValueKind: shownGradient?.valueKind ?? null,
      confidence: quality.routeConfidence,
    };
  }

  public reset(): void {
    this.heldCurve = null;
    this.heldGradient = null;
  }

  /**
   * The section under the position. When none lies there and one is shown, that same section
   * while the position is within sectionExitMarginMeters of it, so jitter at its ends is
   * ignored - but never over a different section the train has actually entered.
   */
  private sectionAt<T extends DisplayableSection>(
    sections: readonly T[] | undefined,
    held: HeldSection | null,
    lineId: string,
    offsetMeters: number
  ): T | null {
    const under = findSectionAt(sections, offsetMeters);
    if (under || !held || held.lineId !== lineId) return under;
    const margin = this.config.sectionExitMarginMeters;
    return sections?.find((section) =>
      section.id === held.sectionId &&
      offsetMeters >= section.startOffsetMeters - margin &&
      offsetMeters < section.endOffsetMeters + margin
    ) ?? null;
  }

  /** Accuracy of the last fix that placed the train, grown by how far it may have drifted since. */
  private positionErrorMeters(navState: TrackNavigationState, nowMs: number): number {
    const fixMs = navState.lastPositionFixTimestampMs;
    const accuracy = navState.lastPositionFixAccuracyMeters;
    if (fixMs === null || fixMs === undefined || accuracy === null || accuracy === undefined) return Infinity;
    const ageSec = Math.max(0, nowMs - fixMs) / 1000;
    const speed = Math.max(navState.lastPositionFixSpeedMps ?? 0, navState.velocityMps);
    return accuracy + ageSec * (this.config.positionErrorBaseRateMps + this.config.positionErrorSpeedRatio * speed);
  }

  private hold<T extends DisplayableSection>(
    kind: 'curve' | 'gradient',
    section: T | null,
    lineId: string,
    quality: PositionQuality,
    nowMs: number
  ): T | null {
    const held = kind === 'curve' ? this.heldCurve : this.heldGradient;
    let next: HeldSection | null = null;
    let shown: T | null = null;

    if (section && DISPLAYABLE_KINDS.has(section.valueKind)) {
      const confidence = Math.min(quality.routeConfidence, section.confidence);
      const lengthMeters = section.endOffsetMeters - section.startOffsetMeters;
      const errorFits = (ratio: number) =>
        quality.errorMeters <= Math.min(this.config.maxPositionErrorMeters, ratio * lengthMeters);
      const isHeld = held !== null && held.lineId === lineId && held.sectionId === section.id;
      const positionKept = errorFits(this.config.keepMaxErrorToSectionRatio);
      const enters = confidence >= this.config.enterConfidence && errorFits(this.config.enterMaxErrorToSectionRatio);
      // The minimum display time bridges a dip in confidence, not a position that can no
      // longer place the train in the section (e.g. a 600 m-accuracy fix).
      if (
        isHeld && positionKept &&
        (confidence >= this.config.keepConfidence || nowMs - held.sinceMs < this.config.minimumDisplayMs)
      ) {
        next = held;
        shown = section;
      } else if (!isHeld && enters) {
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
