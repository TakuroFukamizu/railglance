import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildMotionBannerView,
  createMotionBannerController,
  type MotionBannerView,
} from '../../src/ui/motion-banner';
import type { MotionPermissionState } from '../../src/infrastructure/sensors/device-motion-sensor-fusion-provider';

describe('buildMotionBannerView', () => {
  it('invites the user while unknown', () => {
    const view = buildMotionBannerView('unknown', 'idle');
    expect(view.visible).toBe(true);
    expect(view.message).toContain('トンネル内でも速度を推定');
    expect(view.buttonLabel).toBe('有効化');
    expect(view.buttonDisabled).toBe(false);
  });

  it('disables the button while requesting and keeps the wording', () => {
    expect(buildMotionBannerView('unknown', 'requesting')).toEqual({
      ...buildMotionBannerView('unknown', 'idle'),
      buttonDisabled: true,
    });
    expect(buildMotionBannerView('denied', 'requesting').buttonDisabled).toBe(true);
  });

  it('hides when granted at idle and confirms when just granted', () => {
    expect(buildMotionBannerView('granted', 'idle').visible).toBe(false);
    const view = buildMotionBannerView('granted', 'just-granted');
    expect(view.visible).toBe(true);
    expect(view.message).toBe('有効化しました');
    expect(view.buttonLabel).toBeNull();
  });

  it('offers a retry when denied', () => {
    const view = buildMotionBannerView('denied', 'idle');
    expect(view.visible).toBe(true);
    expect(view.message).toContain('許可されませんでした');
    expect(view.buttonLabel).toBe('再試行');
  });

  it('does not send the user to a motion toggle that iOS Settings never shows for Even App', () => {
    // Issue #84: the Even App WebView decides itself; there is no per-app motion switch.
    const view = buildMotionBannerView('denied', 'idle');
    expect(view.message).not.toContain('端末の設定');
  });

  it('says Even App itself refuses when the WebView resolved denied without a prompt', () => {
    // Confirmed on device (#84): denied without a dialog, unchanged after an Even App restart.
    const view = buildMotionBannerView('denied', 'idle', 'resolved:denied');
    expect(view.message).toContain('Even App がモーションセンサーの利用を許可していない');
    expect(view.message).not.toContain('再起動');
  });

  it('keeps a generic denial for other outcomes', () => {
    const view = buildMotionBannerView('denied', 'idle', 'rejected:NotAllowedError');
    expect(view.message).toContain('許可されませんでした');
    expect(view.message).not.toContain('Even App がモーションセンサーの利用を許可していない');
  });

  it('appends the raw outcome to the denial so testers can report it', () => {
    expect(buildMotionBannerView('denied', 'idle', 'resolved:denied').message).toContain('（詳細: resolved:denied）');
    expect(buildMotionBannerView('denied', 'idle', null).message).not.toContain('詳細');
    expect(buildMotionBannerView('unknown', 'idle', 'resolved:denied').message).not.toContain('詳細');
  });

  it.each<[MotionPermissionState, string]>([
    ['unsupported', 'この端末ではモーションセンサーを利用できません'],
    ['insecure-context', '安全な接続（https）でないためモーションセンサーを利用できません'],
  ])('explains %s without a button', (state, message) => {
    const view = buildMotionBannerView(state, 'idle');
    expect(view.visible).toBe(true);
    expect(view.message).toBe(message);
    expect(view.buttonLabel).toBeNull();
  });
});

describe('createMotionBannerController', () => {
  type FakeProvider = {
    state: MotionPermissionState;
    listeners: Array<(s: MotionPermissionState) => void>;
    getPermissionStatus(): MotionPermissionState;
    onPermissionChange(cb: (s: MotionPermissionState) => void): () => void;
    requestPermission: () => Promise<boolean>;
    getLastPermissionDetail?: () => string | null;
    set(next: MotionPermissionState): void;
  };

  function fakeProvider(initial: MotionPermissionState, result: MotionPermissionState): FakeProvider {
    const provider: FakeProvider = {
      state: initial,
      listeners: [],
      getPermissionStatus: () => provider.state,
      onPermissionChange(cb) {
        provider.listeners.push(cb);
        return () => {
          provider.listeners = provider.listeners.filter((l) => l !== cb);
        };
      },
      requestPermission: async () => {
        // Defer like a real permission prompt so the requesting phase is observable.
        await Promise.resolve();
        provider.set(result);
        return result === 'granted';
      },
      set(next) {
        provider.state = next;
        provider.listeners.forEach((l) => l(next));
      },
    };
    return provider;
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is hidden from the start when already granted', () => {
    const controller = createMotionBannerController({ provider: fakeProvider('granted', 'granted') });
    expect(controller.getView().visible).toBe(false);
  });

  it('shows the confirmation for three seconds after a grant, then hides', async () => {
    const controller = createMotionBannerController({ provider: fakeProvider('unknown', 'granted') });
    const views: MotionBannerView[] = [];
    controller.subscribe((v) => views.push(v));

    const pending = controller.request();
    expect(controller.getView().buttonDisabled).toBe(true);
    await pending;
    expect(controller.getView()).toMatchObject({ visible: true, message: '有効化しました' });

    vi.advanceTimersByTime(2999);
    expect(controller.getView().visible).toBe(true);
    vi.advanceTimersByTime(1);
    expect(controller.getView().visible).toBe(false);
    expect(views.at(-1)?.visible).toBe(false);
  });

  it('keeps the prior wording while requesting even if the provider flips mid-request', async () => {
    // The real provider updates its state before requestPermission() resolves.
    const provider = fakeProvider('unknown', 'granted');
    let release: () => void = () => {};
    provider.requestPermission = async () => {
      provider.set('granted');
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return true;
    };
    const controller = createMotionBannerController({ provider });
    const views: MotionBannerView[] = [];
    controller.subscribe((v) => views.push(v));

    const pending = controller.request();
    await Promise.resolve();
    expect(controller.getView()).toEqual({
      ...buildMotionBannerView('unknown', 'idle'),
      buttonDisabled: true,
    });
    expect(views.every((v) => v.visible)).toBe(true);

    release();
    await pending;
    expect(controller.getView()).toMatchObject({ visible: true, message: '有効化しました' });
  });

  it('keeps the invitation wording while a denial is still in flight', async () => {
    const provider = fakeProvider('unknown', 'denied');
    let release: () => void = () => {};
    provider.requestPermission = async () => {
      provider.set('denied');
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return false;
    };
    const controller = createMotionBannerController({ provider });

    const pending = controller.request();
    await Promise.resolve();
    expect(controller.getView()).toMatchObject({ buttonLabel: '有効化', buttonDisabled: true });

    release();
    await pending;
    expect(controller.getView()).toMatchObject({ buttonLabel: '再試行', buttonDisabled: false });
  });

  it('starts the native request synchronously inside request() to keep the tap gesture', () => {
    const provider = fakeProvider('unknown', 'granted');
    const requestPermission = vi.fn(() => new Promise<boolean>(() => {}));
    provider.requestPermission = requestPermission;
    const controller = createMotionBannerController({ provider });
    void controller.request();
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('shows the provider detail with the denial', async () => {
    const provider = fakeProvider('unknown', 'denied');
    provider.getLastPermissionDetail = () => 'resolved:denied';
    const controller = createMotionBannerController({ provider });
    await controller.request();
    expect(controller.getView().message).toContain('（詳細: resolved:denied）');
  });

  it('keeps the previous detail while a retry is in flight', async () => {
    const provider = fakeProvider('denied', 'denied');
    let detail = 'resolved:denied';
    provider.getLastPermissionDetail = () => detail;
    let release: () => void = () => {};
    provider.requestPermission = async () => {
      detail = 'rejected:NotAllowedError';
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return false;
    };
    const controller = createMotionBannerController({ provider });

    const pending = controller.request();
    expect(controller.getView().message).toContain('（詳細: resolved:denied）');

    release();
    await pending;
    expect(controller.getView().message).toContain('（詳細: rejected:NotAllowedError）');
  });

  it('returns to idle with the denial wording when denied', async () => {
    const controller = createMotionBannerController({ provider: fakeProvider('unknown', 'denied') });
    await controller.request();
    expect(controller.getView()).toMatchObject({ visible: true, buttonLabel: '再試行', buttonDisabled: false });
  });

  it('restarts the timer when granted again during the confirmation', async () => {
    const provider = fakeProvider('unknown', 'granted');
    const controller = createMotionBannerController({ provider });
    await controller.request();
    vi.advanceTimersByTime(2000);
    provider.state = 'unknown';
    await controller.request();
    vi.advanceTimersByTime(2000);
    expect(controller.getView().visible).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(controller.getView().visible).toBe(false);
  });

  it('reflects a late promotion to granted from the provider', () => {
    const provider = fakeProvider('denied', 'denied');
    const controller = createMotionBannerController({ provider });
    expect(controller.getView().visible).toBe(true);
    provider.set('granted');
    expect(controller.getView().visible).toBe(false);
  });

  it('dispose unsubscribes and clears the timer', async () => {
    const provider = fakeProvider('unknown', 'granted');
    const controller = createMotionBannerController({ provider });
    await controller.request();
    controller.dispose();
    expect(provider.listeners).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
