import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppController } from '../../src/app/app-controller';
import { DEFAULT_TRACKING_CONFIG } from '../../src/config/tracking-config';
import { JourneyStateEstimator } from '../../src/domain/railway/journey-state-estimator';
import { RailwayDataRepository } from '../../src/domain/railway/repository';
import { LocationSample } from '../../src/domain/models/location';
import { HudViewModel } from '../../src/domain/models/hud';
import { AdministrativeAreaLookup, AreaLookupResult } from '../../src/domain/area/types';
import { formatAreaText } from '../../src/domain/area/format-area-text';
import { EstimationLogger } from '../../src/infrastructure/logging/logger';
import { LocationProvider } from '../../src/infrastructure/geolocation/browser-location-provider';

const captureRuntimeError = vi.hoisted(() => vi.fn());
vi.mock('../../src/infrastructure/observability/sentry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/infrastructure/observability/sentry')>()),
  captureRuntimeError,
}));

const repository: RailwayDataRepository = {
  ensureCoverageAround: async () => ({ state: 'bundled', loadedTileCount: 0 }),
  findSegmentsNear: async () => [],
  getLine: async () => undefined,
  getRoute: async () => undefined,
  getStation: async () => undefined,
  getStationsByLine: async () => [],
  getSegmentsByRoute: async () => [],
  getDataState: () => 'bundled',
};

const A: AreaLookupResult = { kind: 'prefecture', code: '11', name: '埼玉県' };
const B: AreaLookupResult = { kind: 'prefecture', code: '13', name: '東京都' };
const OUT: AreaLookupResult = { kind: 'outside' };

// Latitude selects the area so samples are distinct and deterministic.
const lookupTable: Record<number, AreaLookupResult> = { 1: A, 2: B, 3: OUT };

let ts = 0;
function sample(kind: 1 | 2 | 3): LocationSample {
  ts += 1000;
  return { latitude: kind, longitude: 139, accuracyMeters: 5, speedMps: 0, headingDegrees: 0, timestampMs: ts };
}

function createHarness(opts: { areaLookup?: AdministrativeAreaLookup } = {}) {
  let push: (s: LocationSample) => void = () => {};
  const provider: LocationProvider = {
    start: (cb) => {
      push = cb;
    },
    stop: vi.fn(),
  };
  const calls: Array<{ op: 'render' | 'clear'; model?: HudViewModel; options?: unknown }> = [];
  const adapter = {
    connect: async () => false,
    render: vi.fn(async (model: HudViewModel, options?: unknown) => {
      calls.push({ op: 'render', model, options });
    }),
    clear: vi.fn(async () => {
      calls.push({ op: 'clear' });
    }),
    getLastImageResult: () => 'none',
  };
  let clock = 0;
  const logger = new EstimationLogger();
  const logSpy = vi.spyOn(logger, 'log');
  const lookup: AdministrativeAreaLookup =
    opts.areaLookup ?? { lookup: (lat: number) => lookupTable[lat] ?? { kind: 'unmatched' } };
  const mapMatcher = {
    match: vi.fn().mockResolvedValue(null),
    reset: vi.fn(),
    startManualReacquire: vi.fn(),
    lockSelectedRoute: vi.fn().mockReturnValue(true),
    unlockManualRoute: vi.fn(),
  };
  const controller = new AppController(
    provider,
    mapMatcher as any,
    new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
    repository,
    adapter,
    logger,
    // Keep the periodic render tick out of the way so only area-driven renders are observed.
    { ...DEFAULT_TRACKING_CONFIG, hudRefreshMs: 1_000_000_000 },
    { areaLookup: lookup, areaNow: () => clock }
  );
  return {
    controller,
    adapter,
    calls,
    logSpy,
    provider,
    push: (s: LocationSample) => push(s),
    setClock: (v: number) => {
      clock = v;
    },
    areaRenders: () => calls.filter((c) => c.op === 'render' && (c.options as any)?.logOutput === false),
  };
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('AppController prefecture area', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    captureRuntimeError.mockClear();
    ts = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders immediately after 3 consecutive samples in prefecture A, without log output', async () => {
    const h = createHarness();
    await h.controller.start();
    h.push(sample(1));
    h.push(sample(1));
    expect(h.areaRenders()).toHaveLength(0);
    h.push(sample(1));
    const renders = h.areaRenders();
    expect(renders).toHaveLength(1);
    expect(renders[0].model!.area).toEqual({ prefectureName: '埼玉県', isCrossing: false });
    expect(renders[0].options).toEqual({ logOutput: false });
    await h.controller.stop();
  });

  it('does not count re-runs of onLocationUpdate (reacquire/lock/unlock)', async () => {
    const h = createHarness();
    await h.controller.start();
    h.push(sample(1));
    h.push(sample(1));
    h.push(sample(1));
    h.push(sample(2));
    h.push(sample(2));
    await flush();
    await h.controller.startManualReacquire();
    await h.controller.lockSelectedRoute('seg');
    await h.controller.unlockManualRoute();
    expect(h.areaRenders()).toHaveLength(1);
    expect((h.controller as any).currentViewModel.area).toEqual({ prefectureName: '埼玉県', isCrossing: false });
    await h.controller.stop();
  });

  it('resets on switchLocationProvider and renders a null prefecture', async () => {
    const h = createHarness();
    await h.controller.start();
    h.push(sample(1));
    h.push(sample(1));
    h.push(sample(1));
    h.calls.length = 0;
    await h.controller.switchLocationProvider({ start: vi.fn(), stop: vi.fn() });
    const renders = h.areaRenders();
    expect(renders.length).toBeGreaterThanOrEqual(1);
    expect(renders[0].model!.area).toEqual({ prefectureName: null, isCrossing: false });
    await h.controller.stop();
  });

  it('renders a null-prefecture model before clear() in stop()', async () => {
    const h = createHarness();
    await h.controller.start();
    h.push(sample(1));
    h.push(sample(1));
    h.push(sample(1));
    h.calls.length = 0;
    await h.controller.stop();
    const clearIndex = h.calls.findIndex((c) => c.op === 'clear');
    expect(clearIndex).toBeGreaterThan(0);
    const before = h.calls.slice(0, clearIndex).filter((c) => c.op === 'render');
    expect(before.length).toBeGreaterThanOrEqual(1);
    expect(before[before.length - 1].model!.area).toEqual({ prefectureName: null, isCrossing: false });
  });

  it('does not carry candidate counts or names across stop() -> start()', async () => {
    const h = createHarness();
    await h.controller.start();
    h.push(sample(1));
    h.push(sample(1));
    await h.controller.stop();
    h.calls.length = 0;
    await h.controller.start();
    h.push(sample(1));
    expect(h.areaRenders()).toHaveLength(0);
    expect((h.controller as any).currentViewModel.area).toEqual({ prefectureName: null, isCrossing: false });
    const firstRender = h.calls.find((c) => c.op === 'render');
    if (firstRender) expect(firstRender.model!.area?.prefectureName ?? null).toBeNull();
    await h.controller.stop();
  });

  it('shows A -> crossing B -> B -> empty over time', async () => {
    const h = createHarness();
    await h.controller.start();
    const texts = () => h.areaRenders().map((c) => formatAreaText(c.model!.area));
    for (let i = 0; i < 3; i++) h.push(sample(1));
    h.setClock(1_000);
    for (let i = 0; i < 3; i++) h.push(sample(2));
    // B confirmed at clock 1000, expiry at 11000.
    await vi.advanceTimersByTimeAsync(10_000);
    h.setClock(11_000);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 3; i++) h.push(sample(3));
    expect(texts()).toEqual(['埼玉県', '→東京都', '東京都', '']);
    await h.controller.stop();
  });

  it('re-renders at expiry via timer without logging, even if the clock goes backwards', async () => {
    const h = createHarness();
    await h.controller.start();
    for (let i = 0; i < 3; i++) h.push(sample(1));
    h.setClock(5_000);
    for (let i = 0; i < 3; i++) h.push(sample(2));
    const logCount = h.logSpy.mock.calls.length;
    const before = h.areaRenders().length;
    expect(h.areaRenders()[before - 1].model!.area!.isCrossing).toBe(true);
    // Wall clock goes back one hour; the timer (set for 10s) still ends the display.
    h.setClock(5_000 - 3_600_000);
    await vi.advanceTimersByTimeAsync(10_000);
    const renders = h.areaRenders();
    expect(renders).toHaveLength(before + 1);
    expect(renders[renders.length - 1].model!.area).toEqual({ prefectureName: '東京都', isCrossing: false });
    expect(h.logSpy.mock.calls.length).toBe(logCount);
    await h.controller.stop();
  });

  it('reports an expiry-timer failure with a fixed message and no name or coordinates', async () => {
    const h = createHarness();
    await h.controller.start();
    for (let i = 0; i < 3; i++) h.push(sample(1));
    for (let i = 0; i < 3; i++) h.push(sample(2));
    const tracker = (h.controller as any).prefectureTracker;
    vi.spyOn(tracker, 'expireCrossing').mockImplementation(() => {
      throw new Error('boom 東京都 35.0');
    });
    captureRuntimeError.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(captureRuntimeError).toHaveBeenCalledTimes(1);
    const [passed, context, extra] = captureRuntimeError.mock.calls[0];
    expect(context).toBe('area-expire');
    expect(extra).toBeUndefined();
    expect(passed).toBeInstanceOf(Error);
    expect((passed as Error).message).toBe('area expire failed');
    expect((passed as Error).message).not.toMatch(/東京都|埼玉県|35\.0|boom/);
    await h.controller.stop();
  });

  it('keeps route tracking alive when lookup throws, and reports without sample or name', async () => {
    const h = createHarness({
      areaLookup: {
        lookup: () => {
          throw new Error('boom 埼玉県 35.0');
        },
      },
    });
    await h.controller.start();
    const s = sample(1);
    h.push(s);
    await flush();
    expect((h.controller as any).latestSample).toEqual(s);
    expect(captureRuntimeError).toHaveBeenCalled();
    const [, context, extra] = captureRuntimeError.mock.calls[0];
    expect(context).toBe('area-observe');
    expect(extra).toBeUndefined();
    expect(JSON.stringify([context, extra])).not.toContain('埼玉県');
    const passed = captureRuntimeError.mock.calls[0][0];
    expect(passed).toBeInstanceOf(Error);
    expect((passed as Error).message).toBe('area observe failed');
    expect((passed as Error).message).not.toMatch(/埼玉県|35\.0|boom/);
    await h.controller.stop();
  });

  it('leaves area undefined and behavior unchanged without areaLookup', async () => {
    const adapter = {
      connect: async () => false,
      render: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn(),
      getLastImageResult: () => 'none',
    };
    let push: (s: LocationSample) => void = () => {};
    const controller = new AppController(
      { start: (cb) => { push = cb; }, stop: vi.fn() },
      { match: vi.fn().mockResolvedValue(null), reset: vi.fn() } as any,
      new JourneyStateEstimator(repository, DEFAULT_TRACKING_CONFIG),
      repository,
      adapter,
      new EstimationLogger(),
      DEFAULT_TRACKING_CONFIG
    );
    await controller.start();
    for (let i = 0; i < 3; i++) push(sample(1));
    await controller.stop();
    expect((controller as any).currentViewModel.area).toBeUndefined();
    expect(adapter.render).not.toHaveBeenCalled();
  });
});
