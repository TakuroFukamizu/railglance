import { describe, it, expect } from 'vitest';
import { TrackConditionEstimator } from '../../src/domain/railway/track-condition-estimator';
import { DEFAULT_TRACK_CONDITION_CONFIG } from '../../src/config/track-condition-config';
import { CurveSection, GradientSection, JourneyState, TrackSegment } from '../../src/domain/models/railway';
import { NavigationMode, TrackNavigationState } from '../../src/domain/models/location';

const LINE_ID = 'line-1';

const curve = (overrides: Partial<CurveSection> = {}): CurveSection => ({
  id: 'curve-1',
  startOffsetMeters: 200,
  endOffsetMeters: 800,
  minRadiusMeters: 403,
  valueKind: 'curated',
  confidence: 0.95,
  ...overrides,
});

const gradient = (overrides: Partial<GradientSection> = {}): GradientSection => ({
  id: 'grade-1',
  startOffsetMeters: 500,
  endOffsetMeters: 1500,
  gradientPermilleForward: 24.6,
  valueKind: 'curated',
  confidence: 0.95,
  ...overrides,
});

const segment = (overrides: Partial<TrackSegment> = {}): TrackSegment => ({
  id: 'seg-a',
  lineId: LINE_ID,
  fromStationId: 'st-1',
  toStationId: 'st-2',
  coordinates: [
    [35.0, 139.0],
    [35.018, 139.0],
  ],
  lengthMeters: 2000,
  startOffsetMeters: 1000,
  curveSections: [curve()],
  gradientSections: [gradient()],
  ...overrides,
});

const SEG_B: TrackSegment = {
  id: 'seg-b',
  lineId: LINE_ID,
  fromStationId: 'st-2',
  toStationId: 'st-3',
  coordinates: [
    [35.018, 139.0],
    [35.036, 139.0],
  ],
  lengthMeters: 2000,
  startOffsetMeters: 3000,
};

type Options = {
  trackPositionMeters?: number | null;
  direction?: 'UP' | 'DOWN';
  directionConfirmed?: boolean;
  journeyConfidence?: number;
  mode?: NavigationMode;
  status?: JourneyState['status'];
  /** Segment the navigation state is on; defaults to the segment passed to run(). */
  navSegmentId?: string | null;
  journeyLineId?: string;
  manualLockAway?: boolean;
  navConfidence?: number;
  /** Age of the last fix that placed the train on the route; defaults to a fresh fix. */
  fixAgeMs?: number;
  fixAccuracyMeters?: number;
  fixOffTrackMeters?: number;
  fixAtSegmentEnd?: boolean;
  predictedGapMeters?: number;
  velocityMps?: number;
};

const navState = (options: Options): TrackNavigationState => ({
  lineId: LINE_ID,
  routeId: 'route-line-1-main',
  segmentId: options.navSegmentId === undefined ? 'seg-a' : options.navSegmentId,
  direction: options.direction ?? 'UP',
  trackPositionMeters: options.trackPositionMeters === undefined ? 1600 : options.trackPositionMeters,
  velocityMps: options.velocityMps ?? 20,
  accelerationMps2: 0,
  accelerationBiasMps2: 0,
  lastObservationTimestampMs: 0,
  lastPredictionTimestampMs: 0,
  mode: options.mode ?? 'gps-locked',
  confidence: options.navConfidence ?? 0.95,
  lastPositionFixTimestampMs: options.fixAgeMs === undefined ? 0 : -options.fixAgeMs,
  lastPositionFixAccuracyMeters: options.fixAccuracyMeters ?? 8,
  lastPositionFixOffTrackMeters: options.fixOffTrackMeters ?? 3,
  lastPositionFixSpeedMps: options.velocityMps ?? 20,
  lastPositionFixAtSegmentEnd: options.fixAtSegmentEnd ?? false,
  predictedGapMeters: options.predictedGapMeters ?? 0,
});

const journey = (options: Options): JourneyState => ({
  line: { id: options.journeyLineId ?? LINE_ID, operatorId: 'op', name: 'テスト線' },
  direction: options.direction ?? 'UP',
  directionConfirmed: options.directionConfirmed ?? true,
  directionName: null,
  previousStation: null,
  nextStation: null,
  distanceToNextStationMeters: null,
  progressRatio: null,
  stationDataComplete: true,
  confidence: options.journeyConfidence ?? 0.95,
  status: options.status ?? 'TRACKING',
  manualLockAway: options.manualLockAway,
});

const run = (
  estimator: TrackConditionEstimator,
  seg: TrackSegment | null,
  nowMs: number,
  options: Options = {}
) => estimator.update({
  segment: seg,
  navState: {
    ...navState({ ...options, navSegmentId: options.navSegmentId === undefined ? seg?.id ?? null : options.navSegmentId }),
    lastPositionFixTimestampMs: nowMs - (options.fixAgeMs ?? 0),
  },
  journey: journey(options),
  nowMs,
});

describe('TrackConditionEstimator', () => {
  it('shows radius and uphill gradient when travelling UP', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0);

    expect(state.curveRadiusMeters).toBe(400);
    expect(state.gradientPermille).toBe(25);
    expect(state.gradientDirectionKnown).toBe(true);
    expect(state.curveSectionId).toBe('curve-1');
    expect(state.gradientSectionId).toBe('grade-1');
    expect(state.curveValueKind).toBe('curated');
  });

  it('flips the gradient sign when travelling DOWN', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { direction: 'DOWN' });

    expect(state.gradientPermille).toBe(-25);
    expect(state.gradientDirectionKnown).toBe(true);
  });

  it('shows the absolute gradient when the direction is not confirmed', () => {
    const downhill = segment({ gradientSections: [gradient({ gradientPermilleForward: -24.6 })] });
    const state = run(new TrackConditionEstimator(), downhill, 0, { directionConfirmed: false });

    expect(state.gradientPermille).toBe(25);
    expect(state.gradientDirectionKnown).toBe(false);
  });

  it('hides sections below the threshold', () => {
    const gentle = segment({
      curveSections: [curve({ minRadiusMeters: 650 })],
      gradientSections: [gradient({ gradientPermilleForward: 15 })],
    });
    const state = run(new TrackConditionEstimator(), gentle, 0);

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('uses the high-speed radius threshold for listed lines', () => {
    const wide = segment({ curveSections: [curve({ minRadiusMeters: 2000 })] });

    const conventional = run(new TrackConditionEstimator(), wide, 0);
    expect(conventional.curveRadiusMeters).toBeNull();

    const highSpeed = run(
      new TrackConditionEstimator({ ...DEFAULT_TRACK_CONDITION_CONFIG, highSpeedLineIds: [LINE_ID] }),
      wide,
      0
    );
    expect(highSpeed.curveRadiusMeters).toBe(2000);
  });

  it('applies per-line threshold overrides', () => {
    const state = run(
      new TrackConditionEstimator({
        ...DEFAULT_TRACK_CONDITION_CONFIG,
        lineOverrides: { [LINE_ID]: { curveMaxRadiusMeters: 300, gradientMinAbsPermille: 30 } },
      }),
      segment(),
      0
    );

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('ignores map-derived and dem-derived sections', () => {
    const derived = segment({
      curveSections: [curve({ valueKind: 'map-derived' })],
      gradientSections: [gradient({ valueKind: 'dem-derived' })],
    });
    const state = run(new TrackConditionEstimator(), derived, 0);

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('requires enterConfidence to start and keepConfidence to stay', () => {
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    expect(run(estimator, seg, 0, { journeyConfidence: 0.7 }).curveRadiusMeters).toBeNull();
    expect(run(estimator, seg, 1000, { journeyConfidence: 0.75 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 4500, { journeyConfidence: 0.55 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 5000, { journeyConfidence: 0.5 }).curveRadiusMeters).toBeNull();
    // Once dropped, it needs enterConfidence again.
    expect(run(estimator, seg, 5500, { journeyConfidence: 0.65 }).curveRadiusMeters).toBeNull();
  });

  it('keeps showing within the minimum display time even below keepConfidence', () => {
    // Route confidence only falls below 0.6 while still TRACKING during dead reckoning.
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    run(estimator, seg, 0);
    expect(run(estimator, seg, 1000, { journeyConfidence: 0.5, mode: 'dead-reckoning' }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 3000, { journeyConfidence: 0.5, mode: 'dead-reckoning' }).curveRadiusMeters).toBeNull();
  });

  it('clears immediately on lost even within the minimum display time', () => {
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    run(estimator, seg, 0);
    const lost = run(estimator, seg, 500, { mode: 'lost' });
    expect(lost.curveRadiusMeters).toBeNull();
    expect(lost.gradientPermille).toBeNull();
    // Coming back from lost starts over and needs enterConfidence again.
    expect(run(estimator, seg, 600, { journeyConfidence: 0.65 }).curveRadiusMeters).toBeNull();
  });

  it('drops its hold while the position is being corrected, which the HUD hides', () => {
    const estimator = new TrackConditionEstimator();

    run(estimator, segment(), 0);
    expect(run(estimator, segment(), 500, { mode: 'reacquiring' }).curveRadiusMeters).toBeNull();
    // The first visible frame after 補正中 needs enterConfidence, not keepConfidence.
    expect(run(estimator, segment(), 1000, { journeyConfidence: 0.7 }).curveRadiusMeters).toBeNull();
  });

  it('clears immediately when the route is no longer tracking', () => {
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    run(estimator, seg, 0);
    expect(run(estimator, seg, 500, { status: 'ROUTE_UNCERTAIN' }).curveRadiusMeters).toBeNull();
  });

  it('clears immediately when the segment changes', () => {
    const estimator = new TrackConditionEstimator();

    run(estimator, segment(), 0);
    const state = run(estimator, SEG_B, 500, { trackPositionMeters: 3100 });
    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('needs enterConfidence again for a different section on the next segment', () => {
    const estimator = new TrackConditionEstimator();
    const next = { ...SEG_B, curveSections: [curve({ id: 'curve-2', startOffsetMeters: 0, endOffsetMeters: 500, minRadiusMeters: 300 })] };

    run(estimator, segment(), 0);
    expect(run(estimator, next, 500, { trackPositionMeters: 3100, journeyConfidence: 0.7 }).curveRadiusMeters).toBeNull();
    expect(run(estimator, next, 1000, { trackPositionMeters: 3100, journeyConfidence: 0.8 }).curveRadiusMeters).toBe(300);
  });

  it('keeps one curve that crosses a segment boundary, with the next segment\'s values', () => {
    const estimator = new TrackConditionEstimator();
    const atEnd = segment({ curveSections: [curve({ startOffsetMeters: 1500, endOffsetMeters: 2000 })] });
    const next = { ...SEG_B, curveSections: [curve({ startOffsetMeters: 0, endOffsetMeters: 300, minRadiusMeters: 380 })] };

    run(estimator, atEnd, 0, { trackPositionMeters: 2900 });
    const state = run(estimator, next, 500, { trackPositionMeters: 3100, journeyConfidence: 0.7 });
    expect(state.curveRadiusMeters).toBe(380);
    expect(state.curveSectionId).toBe('curve-1');
  });

  it('keeps a shown section through GPS jitter just past its end', () => {
    const estimator = new TrackConditionEstimator();

    run(estimator, segment(), 0, { trackPositionMeters: 1790 });
    // Curve ends at local 800 (track 1800): 5 m past is jitter, 25 m past has left it.
    expect(run(estimator, segment(), 1000, { trackPositionMeters: 1805 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, segment(), 2000, { trackPositionMeters: 1795 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, segment(), 3000, { trackPositionMeters: 1825 }).curveRadiusMeters).toBeNull();
  });

  it('does not start showing a section from inside the jitter margin', () => {
    expect(run(new TrackConditionEstimator(), segment(), 0, { trackPositionMeters: 1805 }).curveRadiusMeters).toBeNull();
  });

  it('rounds a half-permille gradient to the same magnitude in both directions', () => {
    const half = segment({ gradientSections: [gradient({ gradientPermilleForward: 22.5 })] });

    expect(run(new TrackConditionEstimator(), half, 0, { direction: 'UP' }).gradientPermille).toBe(23);
    expect(run(new TrackConditionEstimator(), half, 0, { direction: 'DOWN' }).gradientPermille).toBe(-23);
  });

  it('shows nothing while away from a manually locked line', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { manualLockAway: true });

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('shows nothing when the navigation state has moved to another segment', () => {
    // A location update can move navState on while a render tick awaits station data.
    const state = run(new TrackConditionEstimator(), segment(), 0, { navSegmentId: 'seg-b' });

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('shows nothing when the segment belongs to another line than the journey', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { journeyLineId: 'line-2' });

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('applies the thresholds inclusively at their exact values', () => {
    const at = segment({
      curveSections: [curve({ minRadiusMeters: 600 })],
      gradientSections: [gradient({ gradientPermilleForward: 20 })],
    });
    // Past the threshold once rounded as shown: 606 m reads R610m, 19.4‰ reads 19‰.
    const past = segment({
      curveSections: [curve({ minRadiusMeters: 606 })],
      gradientSections: [gradient({ gradientPermilleForward: 19.4 })],
    });

    const shown = run(new TrackConditionEstimator(), at, 0);
    expect(shown.curveRadiusMeters).toBe(600);
    expect(shown.gradientPermille).toBe(20);
    const hidden = run(new TrackConditionEstimator(), past, 0);
    expect(hidden.curveRadiusMeters).toBeNull();
    expect(hidden.gradientPermille).toBeNull();
  });

  it('starts showing at the lowered enter confidence of 0.75', () => {
    expect(run(new TrackConditionEstimator(), segment(), 0, { journeyConfidence: 0.75 }).curveRadiusMeters).toBe(400);
  });

  it('shows nothing when the fix that placed the train was far off the polyline', () => {
    // E.g. 300 m past the segment end: the projection pins to the end vertex.
    const state = run(new TrackConditionEstimator(), segment(), 0, { fixOffTrackMeters: 300 });
    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('drops a shown section once the fix leaves the polyline, margin or not', () => {
    const estimator = new TrackConditionEstimator();
    run(estimator, segment(), 0, { trackPositionMeters: 1790 });
    expect(run(estimator, segment(), 1000, { trackPositionMeters: 1805, fixOffTrackMeters: 120 }).curveRadiusMeters).toBeNull();
  });

  it('shows nothing from an inaccurate fix pinned to a segment end, even within its accuracy', () => {
    // 82 m accuracy, 74 m off, projected onto the end vertex: the train is most likely past the end.
    const state = run(new TrackConditionEstimator(), segment(), 0, {
      fixAccuracyMeters: 82, fixOffTrackMeters: 74, fixAtSegmentEnd: true,
    });
    expect(state.gradientPermille).toBeNull();
    expect(state.curveRadiusMeters).toBeNull();
  });

  it('shows nothing after predicting across a hole in the track data', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { fixAgeMs: 2_000, predictedGapMeters: 228 });
    expect(state.gradientPermille).toBeNull();
    expect(state.curveRadiusMeters).toBeNull();
  });

  it('shows nothing from a fix too inaccurate for the section', () => {
    expect(run(new TrackConditionEstimator(), segment(), 0, { fixAccuracyMeters: 400 }).curveRadiusMeters).toBeNull();
  });

  it('keeps a section through a GPS gap while the predicted error stays small against it', () => {
    // 11.5 s after the last fix at 20 m/s: about 37 m of error in a 600 m curve. The old
    // nav-confidence rule dropped it here (0.598 < 0.6).
    const estimator = new TrackConditionEstimator();
    run(estimator, segment(), 0);
    const state = run(estimator, segment(), 11_500, { mode: 'dead-reckoning', navConfidence: 0.598, fixAgeMs: 11_500 });
    expect(state.curveRadiusMeters).toBe(400);
  });

  it('starts a long section during dead reckoning when the error is small against it', () => {
    // 6 s gap at 20 m/s: ~23 m of error against the 1000 m gradient section.
    const state = run(new TrackConditionEstimator(), segment(), 0, { mode: 'dead-reckoning', navConfidence: 0.7, fixAgeMs: 6_000 });
    expect(state.gradientPermille).toBe(25);
  });

  it('does not start a section shorter than four times the predicted error', () => {
    // 60 s at 25 m/s: ~190 m of error; the 600 m curve needs <= 150 m to start, the 1000 m gradient <= 200 m.
    const state = run(new TrackConditionEstimator(), segment(), 0, {
      mode: 'dead-reckoning-low-confidence', navConfidence: 0.2, fixAgeMs: 60_000, velocityMps: 25,
    });
    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBe(25);
  });

  it('lets the section under the position win over a held neighbour inside the margin', () => {
    const steps = segment({
      gradientSections: [gradient(), gradient({ id: 'grade-2', startOffsetMeters: 1500, endOffsetMeters: 1600, gradientPermilleForward: -30 })],
    });
    const estimator = new TrackConditionEstimator();
    run(estimator, steps, 0, { trackPositionMeters: 2490 });
    expect(run(estimator, steps, 1000, { trackPositionMeters: 2505 }).gradientPermille).toBe(-30);
  });

  it('compares the rounded value with the threshold, as shown', () => {
    const near = segment({
      curveSections: [curve({ minRadiusMeters: 604 })],
      gradientSections: [gradient({ gradientPermilleForward: 19.5 })],
    });
    const state = run(new TrackConditionEstimator(), near, 0);
    expect(state.curveRadiusMeters).toBe(600);
    expect(state.gradientPermille).toBe(20);
  });

  it('treats endOffsetMeters as exclusive', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { trackPositionMeters: 1800 });

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBe(25);
  });

  it('returns empty state when trackPositionMeters is null', () => {
    const state = run(new TrackConditionEstimator(), segment(), 0, { trackPositionMeters: null });

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('returns empty state without a segment', () => {
    const state = run(new TrackConditionEstimator(), null, 0);

    expect(state.curveRadiusMeters).toBeNull();
    expect(state.gradientPermille).toBeNull();
  });

  it('reset drops the displayed sections', () => {
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    run(estimator, seg, 0);
    estimator.reset();
    expect(run(estimator, seg, 100, { journeyConfidence: 0.65 }).curveRadiusMeters).toBeNull();
  });
});
