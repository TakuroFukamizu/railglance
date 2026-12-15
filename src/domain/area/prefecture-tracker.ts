import type { LocationSample } from '../models/location';
import type { AdministrativeAreaLookup, HudAreaState } from './types';

type ConfirmedArea = { kind: 'unconfirmed' } | { kind: 'outside' } | { kind: 'prefecture'; code: string; name: string };

type Candidate = { key: string; area: ConfirmedArea };

export type PrefectureTrackerOptions = {
  requiredConsecutive?: number;
  maxAccuracyMeters?: number;
  crossingDisplayMs?: number;
};

function keyOf(area: ConfirmedArea): string {
  if (area.kind === 'prefecture') return `prefecture:${area.code}`;
  return area.kind;
}

export class PrefectureTracker {
  private readonly requiredConsecutive: number;
  private readonly maxAccuracyMeters: number;
  private readonly crossingDisplayMs: number;

  private confirmed: ConfirmedArea = { kind: 'unconfirmed' };
  private candidate: Candidate | null = null;
  private candidateCount = 0;
  private crossingUntil: number | null = null;
  private lastSample: { timestampMs: number; latitude: number; longitude: number } | null = null;

  constructor(
    private readonly lookup: AdministrativeAreaLookup,
    options: PrefectureTrackerOptions = {},
  ) {
    this.requiredConsecutive = options.requiredConsecutive ?? 3;
    this.maxAccuracyMeters = options.maxAccuracyMeters ?? 200;
    this.crossingDisplayMs = options.crossingDisplayMs ?? 10_000;
  }

  observe(sample: LocationSample, nowMs: number): { changed: boolean } {
    // 1. Duplicate: compared with the last sample handed to observe, including ignored ones.
    const last = this.lastSample;
    this.lastSample = { timestampMs: sample.timestampMs, latitude: sample.latitude, longitude: sample.longitude };
    if (
      last &&
      last.timestampMs === sample.timestampMs &&
      last.latitude === sample.latitude &&
      last.longitude === sample.longitude
    ) {
      return { changed: false };
    }

    // 2. Accuracy
    if (!Number.isFinite(sample.accuracyMeters) || sample.accuracyMeters > this.maxAccuracyMeters) {
      return { changed: false };
    }

    // 3. Lookup
    const result = this.lookup.lookup(sample.latitude, sample.longitude);
    if (result.kind === 'unmatched') return { changed: false };
    const area: ConfirmedArea =
      result.kind === 'prefecture' ? { kind: 'prefecture', code: result.code, name: result.name } : { kind: 'outside' };
    const key = keyOf(area);

    // 4. Same as confirmed
    if (key === keyOf(this.confirmed)) {
      this.candidate = null;
      this.candidateCount = 0;
      return { changed: false };
    }

    // 5. Different from confirmed
    if (this.candidate && this.candidate.key === key) {
      this.candidateCount += 1;
    } else {
      this.candidate = { key, area };
      this.candidateCount = 1;
    }

    // 6. Confirm
    if (this.candidateCount < this.requiredConsecutive) return { changed: false };
    const previous = this.confirmed;
    this.confirmed = area;
    this.candidate = null;
    this.candidateCount = 0;
    this.crossingUntil = previous.kind === 'prefecture' && area.kind === 'prefecture' ? nowMs + this.crossingDisplayMs : null;
    return { changed: true };
  }

  snapshot(nowMs: number): HudAreaState {
    if (this.crossingUntil !== null && nowMs >= this.crossingUntil) {
      this.crossingUntil = null;
    }
    return {
      prefectureName: this.confirmed.kind === 'prefecture' ? this.confirmed.name : null,
      isCrossing: this.crossingUntil !== null && nowMs < this.crossingUntil,
    };
  }

  expireCrossing(): void {
    this.crossingUntil = null;
  }

  crossingUntilMs(): number | null {
    return this.crossingUntil;
  }

  reset(): void {
    this.confirmed = { kind: 'unconfirmed' };
    this.candidate = null;
    this.candidateCount = 0;
    this.crossingUntil = null;
    this.lastSample = null;
  }
}
