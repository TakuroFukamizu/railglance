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

  it('keeps 降 on the render tick that reuses a southbound fix without a heading', async () => {
    // +25‰ from -> to (northwards); the train runs south, so 降25‰. The render tick passes the
    // last fix in again: its missing heading must not be read as a 0° (northbound, UP) bearing.
    const gradientSegment: TrackSegment = {
      ...segment,
      curveSections: undefined,
      gradientSections: [
        { id: 'grade-ab', startOffsetMeters: 0, endOffsetMeters: 1112, gradientPermilleForward: 25, valueKind: 'curated', confidence: 0.95 },
      ],
    };
    const gradientRepository: RailwayDataRepository = {
      ...repository,
      findSegmentsNear: async () => [gradientSegment],
      getSegmentsByRoute: async () => [gradientSegment],
    };
    const gradientMatch: RouteMatch = { ...match, selectedSegment: gradientSegment };
    const render = vi.fn<(model: HudViewModel) => Promise<void>>().mockResolvedValue(undefined);
    const controller = new AppController(
      { start: vi.fn(), stop: vi.fn() },
      { match: vi.fn().mockResolvedValue(gradientMatch), reset: vi.fn() } as any,
      new JourneyStateEstimator(gradientRepository, DEFAULT_TRACKING_CONFIG),
      gradientRepository,
      { connect: async () => true, render, clear: vi.fn(), getLastImageResult: () => 'none' },
      new EstimationLogger(),
      DEFAULT_TRACKING_CONFIG
    );
    const fix = (timestampMs: number, latitude: number): LocationSample => ({
      latitude, longitude: 139, accuracyMeters: 5, speedMps: 10, headingDegrees: null, timestampMs,
    });

    await controller.onLocationUpdate(fix(1_000, 35.0046));
    await controller.onLocationUpdate(fix(2_000, 35.00435)); // 28 m south: confirms DOWN
    vi.spyOn(Date, 'now').mockReturnValue(2_100);
    await (controller as any).onRenderTick();

    expect(render.mock.calls.at(-1)?.[0].segment.trackGeometryText).toBe('降25‰');
  });

  it('keeps the track geometry while only the speed is unknown, at the default config', async () => {
    // Design doc 7.2: SPEED_UNKNOWN (no fix for coastingMaxMs = 45 s) must not hide geometry
    // while the predicted position error is still small against the 1112 m section.
    const render = vi.fn<(model: HudViewModel) => Promise<void>>().mockResolvedValue(undefined);
    const controller = new AppController(
      { start: vi.fn(), stop: vi.fn() },
      { match: vi.fn().mockResolvedValue(match), reset: vi.fn() } as any,
      new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
      repository,
      { connect: async () => true, render, clear: vi.fn(), getLastImageResult: () => 'none' },
      new EstimationLogger(),
      DEFAULT_TRACKING_CONFIG
    );

    await controller.onLocationUpdate(sample(1_000));
    await controller.onLocationUpdate(sample(2_000));
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_200);
    await (controller as any).onRenderTick();
    now.mockReturnValue(2_000 + DEFAULT_TRACKING_CONFIG.coastingMaxMs + 1_000);
    await (controller as any).onRenderTick();

    const model = render.mock.calls.at(-1)?.[0];
    expect(model?.statusMode).toBe('SPEED_UNKNOWN');
    expect(model?.segment.trackGeometryText).toContain('R400m');
  });

  it('still clears the track geometry on a fix too inaccurate to use', async () => {
    // isValid is also false for a fix beyond maxGpsAccuracyMeters; unlike an unknown speed,
    // that position cannot carry a section that was already showing.
    const render = vi.fn<(model: HudViewModel) => Promise<void>>().mockResolvedValue(undefined);
    const controller = new AppController(
      { start: vi.fn(), stop: vi.fn() },
      { match: vi.fn().mockResolvedValue(match), reset: vi.fn() } as any,
      new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
      repository,
      { connect: async () => true, render, clear: vi.fn(), getLastImageResult: () => 'none' },
      new EstimationLogger(),
      DEFAULT_TRACKING_CONFIG
    );

    await controller.onLocationUpdate(sample(1_000));
    await controller.onLocationUpdate(sample(2_000));
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_200);
    await (controller as any).onRenderTick();
    expect(render.mock.calls.at(-1)?.[0].segment.trackGeometryText).toContain('R400m');

    await controller.onLocationUpdate({ ...sample(3_000), accuracyMeters: DEFAULT_TRACKING_CONFIG.maxGpsAccuracyMeters + 100 });
    now.mockReturnValue(3_100);
    await (controller as any).onRenderTick();
    expect(render.mock.calls.at(-1)?.[0].segment.trackGeometryText).toBe('');
  });

  describe('a location update landing while a render tick awaits', () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => { resolve = r; });
      return { promise, resolve };
    }

    async function setup(hold: 'getStationsByLine' | 'getSegmentsByRoute') {
      let armed: ReturnType<typeof deferred<any>> | null = null;
      const held: RailwayDataRepository = {
        ...repository,
        getStationsByLine: async (lineId) =>
          hold === 'getStationsByLine' && armed ? armed.promise.then(() => stations) : repository.getStationsByLine(lineId),
        getSegmentsByRoute: async (routeId) =>
          hold === 'getSegmentsByRoute' && armed ? armed.promise.then(() => [segment]) : repository.getSegmentsByRoute(routeId),
      };
      const render = vi.fn<(model: HudViewModel) => Promise<void>>().mockResolvedValue(undefined);
      const controller = new AppController(
        { start: vi.fn(), stop: vi.fn() },
        { match: vi.fn().mockResolvedValue(match), reset: vi.fn() } as any,
        new JourneyStateEstimator(held, DEFAULT_TRACKING_CONFIG),
        held,
        { connect: async () => true, render, clear: vi.fn(), getLastImageResult: () => 'none' },
        new EstimationLogger(),
        DEFAULT_TRACKING_CONFIG
      );
      await controller.onLocationUpdate(sample(1_000));
      await controller.onLocationUpdate(sample(2_000));
      return {
        controller,
        render,
        arm: () => { armed = deferred(); return armed; },
        disarm: () => { armed = null; },
      };
    }

    it('drops the stale frame instead of overwriting the newer journey', async () => {
      const { controller, render, arm, disarm } = await setup('getStationsByLine');
      vi.spyOn(Date, 'now').mockReturnValue(2_100);
      const gate = arm();
      const tick = (controller as any).onRenderTick();
      await new Promise((r) => setTimeout(r, 0));
      disarm();
      await controller.onLocationUpdate(sample(2_500));
      const fresh = (controller as any).currentJourney;
      const rendersBefore = render.mock.calls.length;

      gate.resolve(undefined);
      await tick;

      expect((controller as any).currentJourney).toBe(fresh);
      expect(render.mock.calls.length).toBe(rendersBefore);
    });

    it('does not rewind the prediction clock with the stale tick\'s time', async () => {
      const { controller, arm, disarm } = await setup('getSegmentsByRoute');
      vi.spyOn(Date, 'now').mockReturnValue(2_100);
      const gate = arm();
      const tick = (controller as any).onRenderTick();
      await new Promise((r) => setTimeout(r, 0));
      disarm();
      await controller.onLocationUpdate(sample(2_800));

      gate.resolve(undefined);
      await tick;

      const navState = (controller as any).speedEstimator.getNavStateEstimator().getState();
      expect(navState.lastPredictionTimestampMs).toBe(2_800);
    });
  });
});
