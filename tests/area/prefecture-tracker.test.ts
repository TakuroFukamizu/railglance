import { describe, it, expect } from 'vitest';
import { PrefectureTracker } from '../../src/domain/area/prefecture-tracker';
import type { AdministrativeAreaLookup, AreaLookupResult } from '../../src/domain/area/types';
import type { LocationSample } from '../../src/domain/models/location';

// Fake lookup: latitude selects the result.
const RESULTS: Record<number, AreaLookupResult> = {
  1: { kind: 'prefecture', code: '01', name: 'A県' },
  2: { kind: 'prefecture', code: '02', name: 'B県' },
  3: { kind: 'prefecture', code: '03', name: 'C県' },
  8: { kind: 'outside' },
  9: { kind: 'unmatched' },
};
const lookup: AdministrativeAreaLookup = {
  lookup: (lat) => RESULTS[Math.round(lat)] ?? { kind: 'unmatched' },
};

let ts = 0;
function sample(kind: number, overrides: Partial<LocationSample> = {}): LocationSample {
  ts += 1;
  return {
    latitude: kind,
    longitude: 139 + ts * 1e-6,
    accuracyMeters: 10,
    speedMps: null,
    headingDegrees: null,
    timestampMs: ts,
    ...overrides,
  };
}

function feed(tracker: PrefectureTracker, kinds: number[], now = 0): boolean[] {
  return kinds.map((k) => tracker.observe(sample(k), now).changed);
}

function confirmed(tracker: PrefectureTracker, kind: number, now = 0) {
  feed(tracker, [kind, kind, kind], now);
}

describe('PrefectureTracker', () => {
  it('confirms the first prefecture after 3 samples without crossing', () => {
    const t = new PrefectureTracker(lookup);
    expect(feed(t, [1, 1, 1], 100)).toEqual([false, false, true]);
    expect(t.snapshot(100)).toEqual({ prefectureName: 'A県', isCrossing: false });
    expect(t.crossingUntilMs()).toBeNull();
  });

  it('shows crossing for 10 seconds on A to B', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1, 0);
    feed(t, [2, 2, 2], 1000);
    expect(t.crossingUntilMs()).toBe(11000);
    expect(t.snapshot(1000)).toEqual({ prefectureName: 'B県', isCrossing: true });
    expect(t.snapshot(1000 + 9999).isCrossing).toBe(true);
    expect(t.snapshot(1000 + 10000).isCrossing).toBe(false);
    // clock going backwards must not revive it
    expect(t.snapshot(1000 + 5000).isCrossing).toBe(false);
  });

  it('does not flip on alternating samples', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    expect(feed(t, [2, 1, 2, 1, 2, 1, 2]).some(Boolean)).toBe(false);
    expect(t.snapshot(0).prefectureName).toBe('A県');
  });

  it('confirms C after B, B, C, C, C', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    expect(feed(t, [2, 2, 3, 3, 3])).toEqual([false, false, false, false, true]);
    expect(t.snapshot(0).prefectureName).toBe('C県');
  });

  it('resets the count when the confirmed prefecture reappears', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    expect(feed(t, [2, 2, 1, 2, 2])).toEqual([false, false, false, false, false]);
    expect(t.snapshot(0).prefectureName).toBe('A県');
    expect(feed(t, [2])).toEqual([true]);
  });

  it('confirms outside after 3 samples and then stays quiet', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    expect(feed(t, [8, 8, 8])).toEqual([false, false, true]);
    expect(t.snapshot(0)).toEqual({ prefectureName: null, isCrossing: false });
    expect(feed(t, [8, 8])).toEqual([false, false]);
  });

  it('does not show crossing when coming back from outside', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    feed(t, [8, 8, 8]);
    feed(t, [1, 1, 1], 500);
    expect(t.snapshot(500)).toEqual({ prefectureName: 'A県', isCrossing: false });
    expect(t.crossingUntilMs()).toBeNull();
  });

  it('extends the deadline when C is confirmed during crossing', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1, 0);
    feed(t, [2, 2, 2], 1000);
    feed(t, [3, 3, 3], 4000);
    expect(t.crossingUntilMs()).toBe(14000);
    expect(t.snapshot(12000)).toEqual({ prefectureName: 'C県', isCrossing: true });
  });

  it('expireCrossing ends the crossing even if the clock went backwards', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1, 0);
    feed(t, [2, 2, 2], 1000);
    t.expireCrossing();
    expect(t.crossingUntilMs()).toBeNull();
    expect(t.snapshot(500).isCrossing).toBe(false);
    expect(t.snapshot(500).prefectureName).toBe('B県');
  });

  it('ignores NaN, Infinity and 201 m accuracy but uses 200 m', () => {
    const t = new PrefectureTracker(lookup);
    for (const accuracyMeters of [NaN, Infinity, 201]) {
      for (let i = 0; i < 5; i++) t.observe(sample(1, { accuracyMeters }), 0);
    }
    expect(t.snapshot(0).prefectureName).toBeNull();
    const results = [0, 1, 2].map(() => t.observe(sample(1, { accuracyMeters: 200 }), 0).changed);
    expect(results).toEqual([false, false, true]);
  });

  it('unmatched does not move the count', () => {
    const t = new PrefectureTracker(lookup);
    expect(feed(t, [2, 9, 2, 2])).toEqual([false, false, false, true]);
  });

  it('keeps the confirmed prefecture under only bad accuracy or unmatched samples', () => {
    const t = new PrefectureTracker(lookup);
    confirmed(t, 1);
    for (let i = 0; i < 10; i++) t.observe(sample(2, { accuracyMeters: 500 }), 0);
    for (let i = 0; i < 10; i++) t.observe(sample(9), 0);
    expect(t.snapshot(0).prefectureName).toBe('A県');
  });

  describe('duplicates', () => {
    const base: LocationSample = {
      latitude: 2,
      longitude: 139.5,
      accuracyMeters: 10,
      speedMps: null,
      headingDegrees: null,
      timestampMs: 1000,
    };

    it('ignores a sample identical to the previous one', () => {
      const t = new PrefectureTracker(lookup);
      expect(t.observe(base, 0).changed).toBe(false);
      expect(t.observe({ ...base }, 0).changed).toBe(false);
      expect(t.observe({ ...base, timestampMs: 1001 }, 0).changed).toBe(false);
      // count so far: 2 (first + changed timestamp); third distinct confirms
      expect(t.observe({ ...base, timestampMs: 1002 }, 0).changed).toBe(true);
    });

    it('ignores a duplicate of a previously ignored (inaccurate) sample', () => {
      const t = new PrefectureTracker(lookup);
      const bad = { ...base, accuracyMeters: 999 };
      t.observe(bad, 0);
      // same time/lat/lon, now accurate: still a duplicate of the previous sample
      expect(t.observe({ ...base }, 0).changed).toBe(false);
      t.observe({ ...base, timestampMs: 1 }, 0);
      t.observe({ ...base, timestampMs: 2 }, 0);
      expect(t.observe({ ...base, timestampMs: 3 }, 0).changed).toBe(true);
    });

    it('counts same time with different coordinates and backwards time', () => {
      const t = new PrefectureTracker(lookup);
      expect(t.observe(base, 0).changed).toBe(false);
      expect(t.observe({ ...base, longitude: 139.6 }, 0).changed).toBe(false);
      expect(t.observe({ ...base, longitude: 139.6, timestampMs: 500 }, 0).changed).toBe(true);
    });

    it('accepts the same sample again after reset', () => {
      const t = new PrefectureTracker(lookup);
      t.observe(base, 0);
      t.reset();
      expect(t.snapshot(0)).toEqual({ prefectureName: null, isCrossing: false });
      t.observe(base, 0);
      t.observe({ ...base, timestampMs: 1 }, 0);
      expect(t.observe({ ...base, timestampMs: 2 }, 0).changed).toBe(true);
    });
  });

  it('reports changed only on confirmation', () => {
    const t = new PrefectureTracker(lookup);
    expect(feed(t, [1, 1, 1, 1, 1])).toEqual([false, false, true, false, false]);
  });

  it('respects overridden options', () => {
    const t = new PrefectureTracker(lookup, { requiredConsecutive: 1, crossingDisplayMs: 500, maxAccuracyMeters: 50 });
    expect(t.observe(sample(1, { accuracyMeters: 60 }), 0).changed).toBe(false);
    expect(t.observe(sample(1), 0).changed).toBe(true);
    t.observe(sample(2), 100);
    expect(t.crossingUntilMs()).toBe(600);
  });
});
