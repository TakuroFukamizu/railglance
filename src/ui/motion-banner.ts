import type { MotionPermissionState } from '../infrastructure/sensors/device-motion-sensor-fusion-provider';

export type MotionBannerPhase = 'idle' | 'requesting' | 'just-granted';

export type MotionBannerView = {
  visible: boolean;
  message: string;
  buttonLabel: string | null;
  buttonDisabled: boolean;
};

const HIDDEN: MotionBannerView = { visible: false, message: '', buttonLabel: null, buttonDisabled: false };

export const JUST_GRANTED_VISIBLE_MS = 3000;

export function buildMotionBannerView(
  state: MotionPermissionState,
  phase: MotionBannerPhase,
  detail: string | null = null
): MotionBannerView {
  const requesting = phase === 'requesting';
  switch (state) {
    case 'granted':
      if (phase === 'just-granted') {
        return { visible: true, message: '有効化しました', buttonLabel: null, buttonDisabled: false };
      }
      return HIDDEN;
    case 'denied':
      // Inside Even App the WebView answers the request itself: iOS shows no dialog
      // and Settings has no per-app motion switch. On device (#84) it resolves
      // 'denied' immediately, also after an Even App restart, so nothing on the
      // user's side can change it.
      return {
        visible: true,
        message:
          (detail?.startsWith('resolved:denied')
            ? '現在の Even App がモーションセンサーの利用を許可していないため、トンネル内の速度推定は使えません'
            : 'モーションセンサーの利用が許可されませんでした') + (detail ? `（詳細: ${detail}）` : ''),
        buttonLabel: '再試行',
        buttonDisabled: requesting,
      };
    case 'unsupported':
      return {
        visible: true,
        message: 'この端末ではモーションセンサーを利用できません',
        buttonLabel: null,
        buttonDisabled: false,
      };
    case 'insecure-context':
      return {
        visible: true,
        message: '安全な接続（https）でないためモーションセンサーを利用できません',
        buttonLabel: null,
        buttonDisabled: false,
      };
    case 'unknown':
    default:
      return {
        visible: true,
        message: 'モーションセンサーを有効にすると、トンネル内でも速度を推定できます',
        buttonLabel: '有効化',
        buttonDisabled: requesting,
      };
  }
}

export type MotionPermissionSource = {
  getPermissionStatus(): MotionPermissionState;
  onPermissionChange(listener: (state: MotionPermissionState) => void): () => void;
  requestPermission(): Promise<boolean>;
  getLastPermissionDetail?(): string | null;
};

export type MotionBannerControllerDeps = {
  provider: MotionPermissionSource;
  setTimeout?: (cb: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export type MotionBannerController = {
  getView(): MotionBannerView;
  request(): Promise<void>;
  subscribe(listener: (view: MotionBannerView) => void): () => void;
  dispose(): void;
};

/**
 * Small state machine behind the home banner: permission state comes from the
 * provider, the phase (idle / requesting / just-granted) lives here.
 */
export function createMotionBannerController(deps: MotionBannerControllerDeps): MotionBannerController {
  const schedule = deps.setTimeout ?? ((cb, ms) => setTimeout(cb, ms));
  const cancel = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let phase: MotionBannerPhase = 'idle';
  // State captured when a request starts. The real provider flips its state before
  // requestPermission() resolves, and the requesting wording must not follow it.
  let requestingFrom: MotionPermissionState | null = null;
  // Same for the detail: a retry rewrites it before the request settles.
  let requestingDetail: string | null = null;
  let timer: unknown = null;
  let listeners: Array<(view: MotionBannerView) => void> = [];

  const currentDetail = () => deps.provider.getLastPermissionDetail?.() ?? null;
  const view = () => {
    if (phase === 'requesting' && requestingFrom !== null) {
      return buildMotionBannerView(requestingFrom, phase, requestingDetail);
    }
    return buildMotionBannerView(deps.provider.getPermissionStatus(), phase, currentDetail());
  };
  const emit = () => {
    const v = view();
    for (const l of [...listeners]) l(v);
  };
  const clearTimer = () => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  };
  const setPhase = (next: MotionBannerPhase) => {
    phase = next;
    emit();
  };

  const unsubscribeProvider = deps.provider.onPermissionChange(() => emit());

  return {
    getView: view,
    async request() {
      clearTimer();
      requestingFrom = deps.provider.getPermissionStatus();
      requestingDetail = currentDetail();
      setPhase('requesting');
      let granted = false;
      try {
        granted = await deps.provider.requestPermission();
      } catch {
        granted = false;
      }
      requestingFrom = null;
      requestingDetail = null;
      if (!granted) {
        setPhase('idle');
        return;
      }
      setPhase('just-granted');
      timer = schedule(() => {
        timer = null;
        setPhase('idle');
      }, JUST_GRANTED_VISIBLE_MS);
    },
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        listeners = listeners.filter((l) => l !== listener);
      };
    },
    dispose() {
      clearTimer();
      unsubscribeProvider();
      listeners = [];
    },
  };
}
