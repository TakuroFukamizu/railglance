import { describe, it, expect } from 'vitest';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { NavigationStateEstimator } from '../../src/domain/speed/navigation-state-estimator';
import { LocationSample } from '../../src/domain/models/location';

describe('NavigationStateEstimator (Track-Constrained Dead Reckoning)', () => {
  it('updates state with valid GPS observation and sets mode to gps-locked', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    const sample: LocationSample = {
      latitude: 35.4526,
      longitude: 139.3900,
      accuracyMeters: 10,
      speedMps: 25.0, // 90 km/h
      headingDegrees: 45,
      timestampMs: 10000,
    };

    const state = estimator.updateWithGps({ sample, match: null });
    expect(state.mode).toBe('gps-locked');
    expect(state.velocityMps).toBe(25.0);
    expect(state.confidence).toBeGreaterThan(0.9);
  });

  it('predicts velocity and track position over time with acceleration decay during dead reckoning', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    const sample: LocationSample = {
      latitude: 35.4526,
      longitude: 139.3900,
      accuracyMeters: 10,
      speedMps: 20.0, // 72 km/h
      headingDegrees: 45,
      timestampMs: 10000,
    };

    estimator.updateWithGps({ sample, match: null });

    // Predict 10 seconds later without new GPS observation (5s to 20s = dead-reckoning mode)
    const statePred = estimator.predict(18000);
    expect(statePred.mode).toBe('dead-reckoning');
    expect(statePred.velocityMps).toBe(20.0);
    expect(statePred.confidence).toBeLessThan(0.8);
  });

  it('transitions mode from dead-reckoning to dead-reckoning-low-confidence after 20 seconds of GPS pause', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    const sample: LocationSample = {
      latitude: 35.4526,
      longitude: 139.3900,
      accuracyMeters: 10,
      speedMps: 20.0,
      headingDegrees: 45,
      timestampMs: 10000,
    };

    estimator.updateWithGps({ sample, match: null });

    // 25 seconds later (timestamp 35000ms)
    const statePred = estimator.predict(35000);
    expect(statePred.mode).toBe('dead-reckoning-low-confidence');
    expect(statePred.confidence).toBeLessThan(0.4);
  });

  it('enters reacquiring mode and smoothly resynchronizes when GPS returns after dead reckoning', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    const sample1: LocationSample = {
      latitude: 35.4526,
      longitude: 139.3900,
      accuracyMeters: 10,
      speedMps: 20.0,
      headingDegrees: 45,
      timestampMs: 10000,
    };

    estimator.updateWithGps({ sample: sample1, match: null });

    // Simulate 10 seconds of GPS pause (dead-reckoning)
    estimator.predict(20000);

    // New GPS observation arrives at 21000ms with speed 25.0 m/s
    const sample2: LocationSample = {
      latitude: 35.4550,
      longitude: 139.3920,
      accuracyMeters: 10,
      speedMps: 25.0,
      headingDegrees: 45,
      timestampMs: 21000,
    };

    const reacquiredState = estimator.updateWithGps({ sample: sample2, match: null });
    expect(reacquiredState.mode).toBe('reacquiring');
    // Smooth weighted blend: 20 * 0.65 + 25 * 0.35 = 21.75 m/s
    expect(reacquiredState.velocityMps).toBeCloseTo(21.75, 1);
  });

  it('holds a non-zero coasting speed during a short tunnel and becomes lost after 60 seconds', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    estimator.updateWithGps({
      sample: {
        latitude: 35.4526,
        longitude: 139.39,
        accuracyMeters: 5,
        speedMps: 20,
        headingDegrees: 45,
        timestampMs: 10_000,
      },
      match: null,
    });

    const tunnel = estimator.predict(25_000);
    expect(tunnel.mode).toBe('dead-reckoning');
    expect(tunnel.velocityMps).toBe(20);

    const lost = estimator.predict(71_000);
    expect(lost.mode).toBe('lost');
    expect(lost.confidence).toBe(0);
  });
});

describe('NavigationStateEstimator - route position observation age', () => {
  const segment = {
    id: 'seg-n', lineId: 'line-n', routeId: 'route-n', fromStationId: 'a', toStationId: 'b',
    coordinates: [[35.0, 139.0], [35.01, 139.0]] as Array<[number, number]>, lengthMeters: 1112, startOffsetMeters: 0,
  };
  const match = {
    selectedLine: { id: 'line-n', operatorId: 'op', name: 'N' }, selectedSegment: segment,
    confidence: 0.9, candidates: [], timestampMs: 0, lockState: 'LOCKED' as const,
  };
  const fix = (timestampMs: number, latitude: number, longitude = 139.0, accuracyMeters = 8): LocationSample => ({
    latitude, longitude, accuracyMeters, speedMps: 10, headingDegrees: 0, timestampMs,
  });

  it('records where and how well the route position was last observed', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    // ~27 m east of the track.
    const state = estimator.updateWithGps({ sample: fix(1000, 35.005, 139.0003), match });

    expect(state.lastPositionFixTimestampMs).toBe(1000);
    expect(state.lastPositionFixAccuracyMeters).toBe(8);
    expect(state.lastPositionFixOffTrackMeters).toBeGreaterThan(20);
    expect(state.lastPositionFixOffTrackMeters).toBeLessThan(35);
    expect(state.lastPositionFixSpeedMps).toBe(10);
  });

  it('does not claim gps-locked while fixes arrive but none places the train on the route', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    estimator.updateWithGps({ sample: fix(1000, 35.005), match });

    let state = estimator.updateWithGps({ sample: fix(2000, 35.0051), match: null });
    expect(state.mode).toBe('gps-locked');
    for (const t of [3000, 4000, 5000]) state = estimator.updateWithGps({ sample: fix(t, 35.0052), match: null });

    // The route position is 4 s old: only predicted since, so not 'GPS 良好' at 0.95.
    expect(state.lastPositionFixTimestampMs).toBe(1000);
    expect(state.mode).toBe('gps-degraded');
    expect(state.confidence).toBeLessThanOrEqual(0.75);
    // The render tick's prediction must not put it back to gps-locked.
    expect(estimator.predict(5100).mode).toBe('gps-degraded');
  });

  it('flags a fix whose projection is pinned to a segment end vertex', () => {
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    // 100 m north of the segment's north end: the projection pins to that end vertex.
    const beyond = estimator.updateWithGps({ sample: fix(1000, 35.0109), match });
    expect(beyond.lastPositionFixAtSegmentEnd).toBe(true);

    const inside = estimator.updateWithGps({ sample: fix(2000, 35.005), match });
    expect(inside.lastPositionFixAtSegmentEnd).toBe(false);
  });

  it('records the gap it predicted across when the next segment does not start where this one ends', () => {
    const gapped = {
      ...segment, id: 'seg-gapped', startOffsetMeters: 1112, previousSegmentIds: ['seg-n'], nextSegmentIds: [],
      // Starts ~200 m east of seg-n's north end (a hole in the track data).
      coordinates: [[35.01, 139.0022], [35.02, 139.0022]] as Array<[number, number]>,
    };
    const first = { ...segment, nextSegmentIds: ['seg-gapped'], previousSegmentIds: [] };
    const estimator = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
    estimator.updateWithGps({ sample: fix(1000, 35.0098), match: { ...match, selectedSegment: first } });
    estimator.setDirection('UP');

    const state = estimator.predict(4000, [first, gapped]);
    expect(state.segmentId).toBe('seg-gapped');
    expect(state.predictedGapMeters).toBeGreaterThan(150);

    const refixed = estimator.updateWithGps({ sample: fix(5000, 35.011, 139.0022), match: { ...match, selectedSegment: gapped } });
    expect(refixed.predictedGapMeters).toBe(0);
  });
});
