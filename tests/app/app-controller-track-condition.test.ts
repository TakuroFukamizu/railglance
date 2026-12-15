import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../src/app/app-controller';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { JourneyStateEstimator } from '../../src/domain/railway/journey-state-estimator';
import { RailwayDataRepository } from '../../src/domain/railway/repository';
import { RailwayLine, RouteMatch, Station, TrackSegment } from '../../src/domain/models/railway';
import { LocationSample } from '../../src/domain/models/location';
import { HudViewModel } from '../../src/domain/models/hud';
import { EstimationLogEntry, EstimationLogger } from '../../src/infrastructure/logging/logger';

const line: RailwayLine = { id: 'line', operatorId: 'op', name: 'Test Line' };
const stations: Station[] = [
  { id: 'a', lineId: 'line', name: 'A', sequence: 1, latitude: 35, longitude: 139 },
  { id: 'b', lineId: 'line', name: 'B', sequence: 2, latitude: 35.01, longitude: 139 },
];
// Runs due north, so a 0° heading travels UP (from -> to).
const segment: TrackSegment = {
  id: 'ab', lineId: 'line', routeId: 'route-line-main', fromStationId: 'a', toStationId: 'b',
  coordinates: [[35, 139], [35.01, 139]], lengthMeters: 1112, startOffsetMeters: 0,
  curveSections: [
    { id: 'curve-ab', startOffsetMeters: 0, endOffsetMeters: 1112, minRadiusMeters: 400, valueKind: 'curated', confidence: 0.95 },
  ],
};
const match: RouteMatch = {
  selectedLine: line, selectedSegment: segment, confidence: 0.9, candidates: [], timestampMs: 0,
};

const repository: RailwayDataRepository = {
  ensureCoverageAround: async () => ({ state: 'bundled', loadedTileCount: 0 }),
  findSegmentsNear: async () => [segment],
  getLine: async () => line,
  getRoute: async () => undefined,
  getStation: async (id) => stations.find((station) => station.id === id),
  getStationsByLine: async () => stations,
  getSegmentsByRoute: async () => [segment],
  getDataState: () => 'bundled',
};

function sample(timestampMs: number): LocationSample {
  return {
    latitude: 35.005,
    longitude: 139,
    accuracyMeters: 5,
    speedMps: 10,
    headingDegrees: 0,
    timestampMs,
  };
}

describe('AppController track condition', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('passes the current track condition to the HUD', async () => {
    const render = vi.fn<(model: HudViewModel) => Promise<void>>().mockResolvedValue(undefined);
    const logger = new EstimationLogger();
    const entries: EstimationLogEntry[] = [];
    logger.subscribe((entry) => entries.push(entry));
    const controller = new AppController(
      { start: vi.fn(), stop: vi.fn() },
      { match: vi.fn().mockResolvedValue(match), reset: vi.fn() } as any,
      new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
      repository,
      { connect: async () => true, render, clear: vi.fn(), getLastImageResult: () => 'none' },
      logger,
      DEFAULT_TRACKING_CONFIG
    );

    await controller.onLocationUpdate(sample(1_000));
    await controller.onLocationUpdate(sample(2_000));
    vi.spyOn(Date, 'now').mockReturnValue(2_200);
    await (controller as any).onRenderTick();

    const model = render.mock.calls.at(-1)?.[0];
    expect(model?.segment.trackGeometryText).toContain('R400m');
    expect(entries.at(-1)?.trackCondition?.curveSectionId).toBe('curve-ab');
  });
});
