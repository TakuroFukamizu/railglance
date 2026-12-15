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
};

const navState = (options: Options): TrackNavigationState => ({
  lineId: LINE_ID,
  routeId: 'route-line-1-main',
  segmentId: options.navSegmentId === undefined ? 'seg-a' : options.navSegmentId,
  direction: options.direction ?? 'UP',
  trackPositionMeters: options.trackPositionMeters === undefined ? 1600 : options.trackPositionMeters,
  velocityMps: 20,
  accelerationMps2: 0,
  accelerationBiasMps2: 0,
  lastObservationTimestampMs: 0,
  lastPredictionTimestampMs: 0,
  mode: options.mode ?? 'gps-locked',
  confidence: 0.95,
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
  navState: navState({ ...options, navSegmentId: options.navSegmentId === undefined ? seg?.id ?? null : options.navSegmentId }),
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

    expect(run(estimator, seg, 0, { journeyConfidence: 0.75 }).curveRadiusMeters).toBeNull();
    expect(run(estimator, seg, 1000, { journeyConfidence: 0.85 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 4500, { journeyConfidence: 0.65 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 5000, { journeyConfidence: 0.55 }).curveRadiusMeters).toBeNull();
    // Once dropped, it needs enterConfidence again.
    expect(run(estimator, seg, 5500, { journeyConfidence: 0.65 }).curveRadiusMeters).toBeNull();
  });

  it('keeps showing within the minimum display time even below keepConfidence', () => {
    const estimator = new TrackConditionEstimator();
    const seg = segment();

    run(estimator, seg, 0);
    expect(run(estimator, seg, 1000, { journeyConfidence: 0.5 }).curveRadiusMeters).toBe(400);
    expect(run(estimator, seg, 3000, { journeyConfidence: 0.5 }).curveRadiusMeters).toBeNull();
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
    const past = segment({
      curveSections: [curve({ minRadiusMeters: 601 })],
      gradientSections: [gradient({ gradientPermilleForward: 19.9 })],
    });

    const shown = run(new TrackConditionEstimator(), at, 0);
    expect(shown.curveRadiusMeters).toBe(600);
    expect(shown.gradientPermille).toBe(20);
    const hidden = run(new TrackConditionEstimator(), past, 0);
    expect(hidden.curveRadiusMeters).toBeNull();
    expect(hidden.gradientPermille).toBeNull();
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
