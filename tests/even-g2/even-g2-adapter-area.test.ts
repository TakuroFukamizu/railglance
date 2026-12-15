import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudViewModel } from '../../src/domain/models/hud';
import type { TelemetrySink } from '../../src/infrastructure/telemetry/sinks';

const sdk = vi.hoisted(() => ({
  bridge: {
    createStartUpPageContainer: vi.fn(),
    rebuildPageContainer: vi.fn(),
    updateImageRawData: vi.fn(),
    textContainerUpgrade: vi.fn(),
    shutDownPageContainer: vi.fn(),
    onEvenHubEvent: vi.fn(),
  },
  waitForEvenAppBridge: vi.fn(),
}));

vi.mock('@evenrealities/even_hub_sdk', () => {
  class Model {
    constructor(data: Record<string, unknown>) { Object.assign(this, data); }
  }
  return {
    waitForEvenAppBridge: sdk.waitForEvenAppBridge,
    ImageContainerProperty: Model,
    ImageRawDataUpdate: Model,
    TextContainerProperty: Model,
    TextContainerUpgrade: Model,
    CreateStartUpPageContainer: Model,
    RebuildPageContainer: Model,
    StartUpPageCreateResult: { success: 'success' },
    ImageRawDataUpdateResult: { isSuccess: (value: string) => value === 'success' },
    OsEventTypeList: {
      FOREGROUND_ENTER_EVENT: 4,
      FOREGROUND_EXIT_EVENT: 5,
      ABNORMAL_EXIT_EVENT: 6,
      SYSTEM_EXIT_EVENT: 7,
    },
  };
});

vi.mock('../../src/infrastructure/even-g2/speed-png-generator', () => ({
  createSpeedPng: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
}));

vi.mock('../../src/infrastructure/observability/sentry', () => ({
  addRuntimeBreadcrumb: vi.fn(),
  captureRuntimeError: vi.fn(),
}));

import { HybridEvenG2Adapter } from '../../src/infrastructure/even-g2/even-g2-adapter';
import { captureRuntimeError } from '../../src/infrastructure/observability/sentry';

const PREF = '埼玉県';

function viewModel(area?: HudViewModel['area'], speed = '80'): HudViewModel {
  return {
    header: { lineName: '小田急線', serviceOrDirection: '上り' },
    speed: { displaySpeedKmhText: speed, unitText: 'km/h', isEstimated: false },
    segment: {
      previousStationName: '海老名',
      nextStationName: '座間',
      progressRatio: 0.5,
      distanceToNextText: '次まで 1km',
    },
    footer: { leftInfo: '上り', statusRight: 'GPS' },
    statusMode: 'GPS',
    rawFormattedText: speed,
    timestampMs: 1000,
    area,
  };
}

async function flushBridge(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function areaCalls(): string[] {
  return sdk.bridge.textContainerUpgrade.mock.calls
    .filter(([u]) => u.containerID === 5)
    .map(([u]) => u.content);
}

describe('HybridEvenG2Adapter area container', () => {
  let hubEvent: ((event: any) => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sdk.waitForEvenAppBridge.mockResolvedValue(sdk.bridge);
    sdk.bridge.createStartUpPageContainer.mockResolvedValue('success');
    sdk.bridge.rebuildPageContainer.mockResolvedValue(true);
    sdk.bridge.updateImageRawData.mockResolvedValue('success');
    sdk.bridge.textContainerUpgrade.mockResolvedValue(true);
    sdk.bridge.shutDownPageContainer.mockResolvedValue(true);
    sdk.bridge.onEvenHubEvent.mockImplementation((cb) => {
      hubEvent = cb;
      return vi.fn();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function checkPage(page: any): void {
    const containers = [...page.textObject, ...page.imageObject];
    expect(page.textObject).toHaveLength(4);
    expect(page.imageObject).toHaveLength(1);
    expect(containers.map((c: any) => c.zOrderIndex).sort()).toEqual([1, 2, 3, 4, 5]);
    const capture = containers.filter((c: any) => c.isEventCapture === 1);
    expect(capture).toHaveLength(1);
    expect(capture[0].containerName).toBe('header');
    const area = page.textObject.find((c: any) => c.containerName === 'area');
    expect(area).toMatchObject({
      containerID: 5, xPosition: 392, yPosition: 248, width: 160, height: 40,
      content: '', isEventCapture: 0, zOrderIndex: 5, borderWidth: 0, paddingLength: 0,
    });
    const footer = page.textObject.find((c: any) => c.containerName === 'footer');
    expect(footer.width).toBe(392);
  }

  it('defines the area container on create and on rebuild (total 5)', async () => {
    const adapter = new HybridEvenG2Adapter();
    await adapter.connect();
    const created = sdk.bridge.createStartUpPageContainer.mock.calls[0][0];
    expect(created.containerTotalNum).toBe(5);
    checkPage(created);

    hubEvent!({ sysEvent: { eventType: 5 } });
    hubEvent!({ sysEvent: { eventType: 4 } });
    await flushBridge();
    const rebuilt = sdk.bridge.rebuildPageContainer.mock.calls[0][0];
    expect(rebuilt.containerTotalNum).toBe(5);
    checkPage(rebuilt);
  });

  it('sends the crossing text once, keeps footer format, and clears on null', async () => {
    const adapter = new HybridEvenG2Adapter();
    await adapter.connect();
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: true }));
    await flushBridge();
    expect(areaCalls()).toEqual(['→埼玉県']);
    const footer = sdk.bridge.textContainerUpgrade.mock.calls.find(([u]) => u.containerID === 4)![0];
    expect(footer.content).toBe('次まで 1km               GPS');

    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: true }, '81'));
    await flushBridge();
    expect(areaCalls()).toEqual(['→埼玉県']);

    await adapter.render(viewModel({ prefectureName: null, isCrossing: false }, '82'));
    await flushBridge();
    expect(areaCalls()).toEqual(['→埼玉県', '']);
  });

  it('uses the latest model for area when a newer render arrives during the footer wait', async () => {
    const adapter = new HybridEvenG2Adapter();
    await adapter.connect();
    let release!: () => void;
    sdk.bridge.textContainerUpgrade.mockImplementation((u: any) =>
      u.containerID === 4
        ? new Promise((resolve) => { release = () => resolve(true); })
        : Promise.resolve(true)
    );
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: true }));
    await flushBridge();
    expect(release).toBeTypeOf('function');
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }, '81'));
    release();
    await flushBridge();
    expect(areaCalls()).not.toContain('→埼玉県');
    expect(areaCalls()).toContain('埼玉県');
  });

  it('retries area on the next flush when the upgrade returns false', async () => {
    const adapter = new HybridEvenG2Adapter();
    await adapter.connect();
    sdk.bridge.textContainerUpgrade.mockImplementation(async (u: any) => u.containerID !== 5);
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
    await flushBridge();
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }, '81'));
    await flushBridge();
    expect(areaCalls()).toEqual(['埼玉県', '埼玉県']);
    sdk.bridge.textContainerUpgrade.mockResolvedValue(true);
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }, '82'));
    await flushBridge();
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }, '83'));
    await flushBridge();
    expect(areaCalls()).toHaveLength(3);
  });

  it('resends area after the page is rebuilt', async () => {
    const adapter = new HybridEvenG2Adapter();
    await adapter.connect();
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
    await flushBridge();
    expect(areaCalls()).toEqual(['埼玉県']);
    hubEvent!({ sysEvent: { eventType: 5 } });
    hubEvent!({ sysEvent: { eventType: 4 } });
    await flushBridge();
    expect(sdk.bridge.rebuildPageContainer).toHaveBeenCalled();
    await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }, '81'));
    await flushBridge();
    expect(areaCalls()).toEqual(['埼玉県', '埼玉県']);
  });

  describe('prefecture name never leaks through failures', () => {
    const events: unknown[] = [];
    const sink: TelemetrySink = {
      write: (e) => { events.push(e); },
      flush: async () => {},
      shutdown: async () => {},
    };

    function makeAdapter(): HybridEvenG2Adapter {
      events.length = 0;
      return new HybridEvenG2Adapter(undefined, {
        textOperationTimeoutMs: 30,
        telemetry: { sink, identity: {} as any },
      });
    }

    function expectNoLeak(adapter: HybridEvenG2Adapter): void {
      const sinks = [
        JSON.stringify(events),
        JSON.stringify(adapter.getBridgeDiagnostics().operation),
        JSON.stringify((console.warn as any).mock.calls, (_k, v) =>
          v instanceof Error ? v.message : v
        ),
        JSON.stringify((captureRuntimeError as any).mock.calls, (_k, v) =>
          v instanceof Error ? v.message : v
        ),
      ];
      for (const s of sinks) expect(s).not.toContain(PREF);
    }

    const failing = (impl: () => Promise<unknown>) =>
      sdk.bridge.textContainerUpgrade.mockImplementation((u: any) =>
        u.containerID === 5 ? impl() : Promise.resolve(true)
      );

    it('after a successful text-area update', async () => {
      const adapter = makeAdapter();
      await adapter.connect();
      sdk.bridge.textContainerUpgrade.mockImplementation(() => Promise.resolve(true));
      await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
      await flushBridge();
      expect(
        sdk.bridge.textContainerUpgrade.mock.calls.some((c: any[]) => c[0].containerID === 5 && c[0].content === PREF)
      ).toBe(true);
      expectNoLeak(adapter);
    });

    it('on reject', async () => {
      const adapter = makeAdapter();
      await adapter.connect();
      failing(() => Promise.reject(new Error(`failed: ${PREF}`)));
      await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
      await flushBridge();
      expect(adapter.getBridgeDiagnostics().operation.lastError).toBe('text-area upgrade failed');
      expectNoLeak(adapter);
    });

    it('on synchronous throw', async () => {
      const adapter = makeAdapter();
      await adapter.connect();
      sdk.bridge.textContainerUpgrade.mockImplementation((u: any) => {
        if (u.containerID === 5) throw new Error(`failed: ${PREF}`);
        return Promise.resolve(true);
      });
      await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
      await flushBridge();
      expect(adapter.getBridgeDiagnostics().operation.lastError).toBe('text-area upgrade failed');
      expectNoLeak(adapter);
    });

    it('on a late reject after a stall', async () => {
      const adapter = makeAdapter();
      await adapter.connect();
      let rejectLate!: (e: Error) => void;
      failing(() => new Promise((_r, rej) => { rejectLate = rej; }));
      await adapter.render(viewModel({ prefectureName: PREF, isCrossing: false }));
      await new Promise((r) => setTimeout(r, 80));
      rejectLate(new Error(`failed: ${PREF}`));
      await flushBridge();
      expect((console.warn as any).mock.calls.some((c: unknown[]) => String(c[0]).includes('Late native error'))).toBe(true);
      expectNoLeak(adapter);
    });
  });
});
