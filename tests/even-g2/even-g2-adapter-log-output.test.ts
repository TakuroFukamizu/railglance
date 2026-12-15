import { afterEach, describe, expect, it, vi } from 'vitest';
import { HudViewModel } from '../../src/domain/models/hud';

vi.mock('@evenrealities/even_hub_sdk', () => {
  class Model {
    constructor(data: Record<string, unknown>) { Object.assign(this, data); }
  }
  return {
    waitForEvenAppBridge: vi.fn(),
    ImageContainerProperty: Model,
    ImageRawDataUpdate: Model,
    TextContainerProperty: Model,
    TextContainerUpgrade: Model,
    CreateStartUpPageContainer: Model,
    RebuildPageContainer: Model,
    StartUpPageCreateResult: { success: 'success' },
    ImageRawDataUpdateResult: { isSuccess: (value: string) => value === 'success' },
    OsEventTypeList: {},
  };
});

import { HybridEvenG2Adapter } from '../../src/infrastructure/even-g2/even-g2-adapter';

const model: HudViewModel = {
  header: { lineName: '路線', serviceOrDirection: '上り' },
  speed: { displaySpeedKmhText: '50', unitText: 'km/h', isEstimated: false },
  segment: { previousStationName: 'A', nextStationName: 'B', progressRatio: 0.5, distanceToNextText: '次まで 1km' },
  footer: { leftInfo: '上り', statusRight: 'GPS' },
  statusMode: 'GPS',
  rawFormattedText: 'HUD TEXT',
  timestampMs: 1000,
};

const hudLogCalls = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.filter((args) => typeof args[0] === 'string' && args[0].startsWith('[EvenG2 HUD Output]'));

describe('HybridEvenG2Adapter.render logOutput option', () => {
  afterEach(() => vi.restoreAllMocks());

  it('omits the HUD console.log when logOutput is false but still calls the render callback', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const onRender = vi.fn();
    const adapter = new HybridEvenG2Adapter(onRender);
    await adapter.render(model, { logOutput: false });
    expect(hudLogCalls(log)).toHaveLength(0);
    expect(onRender).toHaveBeenCalledWith('HUD TEXT', model);
  });

  it('keeps logging when the option is omitted or true', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const adapter = new HybridEvenG2Adapter();
    await adapter.render(model);
    await adapter.render(model, { logOutput: true });
    expect(hudLogCalls(log)).toHaveLength(2);
  });
});
