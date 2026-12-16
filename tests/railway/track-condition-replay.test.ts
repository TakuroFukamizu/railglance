import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { calculateBearing, calculateHeadingDifference } from '../../src/domain/geo/heading';
import { findClosestPointOnPolyline } from '../../src/domain/geo/polyline';
import { haversineDistance } from '../../src/domain/geo/distance';
import { FullSpeedState } from '../../src/domain/models/location';
import { Station, TrackSegment } from '../../src/domain/models/railway';
import { JourneyStateEstimator } from '../../src/domain/railway/journey-state-estimator';
import { MapMatcher } from '../../src/domain/railway/map-matcher';
import { TrackConditionEstimator } from '../../src/domain/railway/track-condition-estimator';
import { NavigationStateEstimator } from '../../src/domain/speed/navigation-state-estimator';
import { FixtureRailwayDb, loadTokyoCoreFixture } from './route-edge-cases/fixture-db';
import { EDGE_SCENARIOS } from './route-edge-cases/scenarios';
import { generateTrace, TRACE_START_TIMESTAMP_MS } from './route-edge-cases/trace';

/**
 * Replays the route edge-case traces through the real matcher, navigation, journey and
 * track-condition estimators, with synthetic sections on every fixture segment, and checks
 * what a rider would see against where the simulated train really is. Hand-built states
 * missed three rounds of logic errors that only real fix sequences expose.
 *
 * Every segment gets curve 'a' on its first half (R300), curve 'b' on its second (R350), and
 * one +25‰ gradient from -> to over its whole length, so 登 means travelling from -> to.
 */

const CURVE_A_RADIUS = 300;
const CURVE_B_RADIUS = 350;
/** Slack for "the train is on this segment": GPS-free truth vs an N02 polyline. */
const ON_SEGMENT_METERS = 50;
/** Slack for "the train is in this half": the exit margin plus prediction error. */
const HALF_TOLERANCE_METERS = 80;

function polylineLength(coordinates: Array<[number, number]>): number {
  let meters = 0;
  for (let i = 1; i < coordinates.length; i++) {
    meters += haversineDistance(coordinates[i - 1][0], coordinates[i - 1][1], coordinates[i][0], coordinates[i][1]);
  }
  return meters;
}

function withSections(segment: TrackSegment): TrackSegment {
  const length = Math.floor(polylineLength(segment.coordinates));
  const half = Math.floor(length / 2);
  if (half < 1) return segment;
  return {
    ...segment,
    curveSections: [
      { id: `${segment.id}-a`, startOffsetMeters: 0, endOffsetMeters: half, minRadiusMeters: CURVE_A_RADIUS, valueKind: 'curated', confidence: 0.95 },
      { id: `${segment.id}-b`, startOffsetMeters: half, endOffsetMeters: length, minRadiusMeters: CURVE_B_RADIUS, valueKind: 'curated', confidence: 0.95 },
    ],
    gradientSections: [
      { id: `${segment.id}-g`, startOffsetMeters: 0, endOffsetMeters: length, gradientPermilleForward: 25, valueKind: 'curated', confidence: 0.95 },
    ],
  };
}

/** UP when `bearing` runs from -> to along the leg of `segment` closest to `point`. */
function travelDirection(segment: TrackSegment, point: [number, number], bearing: number): 'UP' | 'DOWN' {
  const coords = segment.coordinates;
  const closest = findClosestPointOnPolyline(point[0], point[1], coords);
  const leg = Math.min(closest.segmentIndex, coords.length - 2);
  const legBearing = calculateBearing(coords[leg][0], coords[leg][1], coords[leg + 1][0], coords[leg + 1][1]);
  return calculateHeadingDifference(bearing, legBearing) < 90 ? 'UP' : 'DOWN';
}

type Violation = { scenario: string; t: number; rule: string; detail: string };

describe('track condition replay over the route edge-case traces', () => {
  it('never shows geometry the simulated train is not on, or a 登/降 against its travel', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fixture = loadTokyoCoreFixture();
    const augmented = { ...fixture, segments: fixture.segments.map(withSections) };
    const db = new FixtureRailwayDb(augmented);
    const stationsByLine = new Map<string, Station[]>();
    for (const station of augmented.stations) {
      stationsByLine.set(station.lineId, [...(stationsByLine.get(station.lineId) ?? []), station]);
    }
    const repository = {
      getLine: (id: string) => db.getLine(id),
      getStation: (id: string) => db.getStation(id),
      getStationsByLine: async (lineId: string) => (stationsByLine.get(lineId) ?? []).sort((a, b) => a.sequence - b.sequence),
    };

    const segmentsByRoute = new Map<string, TrackSegment[]>();
    for (const segment of augmented.segments) {
      if (!segment.routeId) continue;
      segmentsByRoute.set(segment.routeId, [...(segmentsByRoute.get(segment.routeId) ?? []), segment]);
    }

    const violations: Violation[] = [];
    let trackingTicks = 0;
    let shownTicks = 0;
    let signedTicks = 0;

    for (const scenario of EDGE_SCENARIOS) {
      const matcher = new MapMatcher(db, DEFAULT_TRACKING_CONFIG);
      const nav = new NavigationStateEstimator(DEFAULT_TRACKING_CONFIG);
      const journeyEstimator = new JourneyStateEstimator(repository as any, DEFAULT_TRACKING_CONFIG);
      const conditions = new TrackConditionEstimator();
      const trace = generateTrace(db, scenario.id, scenario.runs, {
        initialDwellS: scenario.initialDwellS,
        startTimestampMs: TRACE_START_TIMESTAMP_MS,
      });

      for (const point of trace) {
        const { sample, truth } = point;
        const match = await matcher.match(sample);
        const isStopped = (sample.speedMps ?? 1) < 0.3;
        // The fix, then a render tick half a second later re-using it, as on the device.
        for (const nowMs of [sample.timestampMs, sample.timestampMs + 500]) {
          const routeSegments = segmentsByRoute.get(nav.getState().routeId ?? '') ?? [];
          const navState = nowMs === sample.timestampMs ? nav.updateWithGps({ sample, match }) : nav.predict(nowMs, routeSegments);
          const speedState = { navState, isStopped, isValid: true } as unknown as FullSpeedState;
          const journey = await journeyEstimator.update(sample, match, speedState, navState, nav.getCurrentSegment());
          nav.setDirection(journey.direction === 'UP' || journey.direction === 'DOWN' ? journey.direction : 'UNKNOWN');
          const segment = nav.getCurrentSegment();
          const condition = conditions.update({ segment, navState, journey, nowMs });
          if (journey.status === 'TRACKING') trackingTicks++;

          const shown = condition.curveRadiusMeters !== null || condition.gradientPermille !== null;
          if (!shown || !segment || !truth) continue;
          shownTicks++;

          const onSegment = findClosestPointOnPolyline(truth.point[0], truth.point[1], segment.coordinates);
          if (onSegment.distanceMeters > ON_SEGMENT_METERS) {
            violations.push({
              scenario: scenario.id, t: nowMs, rule: 'shown off the segment',
              detail: `${Math.round(onSegment.distanceMeters)} m from ${segment.id} mode=${navState.mode} fixOff=${navState.lastPositionFixOffTrackMeters} acc=${sample.accuracyMeters} age=${nowMs - (navState.lastPositionFixTimestampMs ?? 0)} along=${Math.round(onSegment.distanceAlongPolylineMeters)}/${Math.round(onSegment.totalPolylineLengthMeters)} pos=${navState.trackPositionMeters} start=${segment.startOffsetMeters} curve=${condition.curveSectionId} grad=${condition.gradientPermille}`,
            });
            continue;
          }

          if (condition.curveSectionId) {
            const half = Math.floor(polylineLength(segment.coordinates) / 2);
            const along = onSegment.distanceAlongPolylineMeters;
            const inA = along < half + HALF_TOLERANCE_METERS;
            const inB = along > half - HALF_TOLERANCE_METERS;
            const ok = condition.curveSectionId.endsWith('-a') ? inA : inB;
            if (!ok) {
              violations.push({
                scenario: scenario.id, t: nowMs, rule: 'wrong curve half',
                detail: `${condition.curveSectionId} at ${Math.round(along)} m of ${half * 2} m`,
              });
            }
          }

          if (condition.gradientDirectionKnown && condition.gradientPermille !== null && truth.bearing !== null && truth.speedMps > 3) {
            signedTicks++;
            const expected = travelDirection(segment, truth.point, truth.bearing) === 'UP' ? 25 : -25;
            if (condition.gradientPermille !== expected) {
              violations.push({
                scenario: scenario.id, t: nowMs, rule: 'wrong 登/降',
                detail: `showed ${condition.gradientPermille}, travelling ${expected > 0 ? 'UP' : 'DOWN'} on ${segment.id}`,
              });
            }
          }
        }
      }
    }

    // Not vacuous: geometry and a signed gradient actually show on a good share of the ride.
    expect(shownTicks / trackingTicks).toBeGreaterThan(0.5);
    expect(signedTicks / shownTicks).toBeGreaterThan(0.5);
    expect(violations.slice(0, 10)).toEqual([]);
  }, 120_000);
});
