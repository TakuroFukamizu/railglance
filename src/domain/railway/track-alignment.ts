import { AlignmentValueKind, CurveSection, GradientSection } from '../models/railway';

/**
 * Quality gate for gradient values. Conventional lines top out around 35‰ (with rare
 * exceptions), so anything far beyond that is a data error, not a steep line.
 */
export const MAX_ABS_GRADIENT_PERMILLE = 80;

/**
 * Quality gate for curve radii. The tightest curves on Japanese ordinary railways are a few
 * tens of metres (tramways); a single-digit radius is a unit error, e.g. 0.4 km entered as metres.
 */
export const MIN_PLAUSIBLE_RADIUS_METERS = 10;

const VALUE_KINDS: ReadonlySet<string> = new Set<AlignmentValueKind>([
  'authoritative',
  'curated',
  'map-derived',
  'dem-derived',
]);

type Range = { startOffsetMeters: number; endOffsetMeters: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasValidCommonFields(record: Record<string, unknown>, segmentLengthMeters: number): boolean {
  const { id, startOffsetMeters: start, endOffsetMeters: end, valueKind, confidence } = record;
  return (
    typeof id === 'string' && id.length > 0 &&
    isFiniteNumber(start) && isFiniteNumber(end) &&
    start >= 0 && start < end && end <= segmentLengthMeters &&
    typeof valueKind === 'string' && VALUE_KINDS.has(valueKind) &&
    isFiniteNumber(confidence) && confidence >= 0 && confidence <= 1
  );
}

/** Sorts by start and returns null if any two sections overlap or share an id. */
function sortedWithoutOverlap<T extends Range & { id: string }>(sections: T[]): T[] | null {
  if (new Set(sections.map((section) => section.id)).size !== sections.length) return null;
  const sorted = [...sections].sort((a, b) => a.startOffsetMeters - b.startOffsetMeters);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index - 1].endOffsetMeters > sorted[index].startOffsetMeters) return null;
  }
  return sorted;
}

function validateSections<T extends Range & { id: string }>(
  sections: unknown,
  segmentLengthMeters: number,
  isValid: (record: Record<string, unknown>) => boolean
): T[] | null {
  if (!Array.isArray(sections) || !isFiniteNumber(segmentLengthMeters)) return null;
  for (const section of sections) {
    if (!isRecord(section) || !hasValidCommonFields(section, segmentLengthMeters) || !isValid(section)) {
      return null;
    }
  }
  return sortedWithoutOverlap(sections as T[]);
}

/** Returns the sections sorted by start offset, or null if any of them breaks a rule. */
export function validateCurveSections(sections: unknown, segmentLengthMeters: number): CurveSection[] | null {
  return validateSections<CurveSection>(sections, segmentLengthMeters, (record) =>
    isFiniteNumber(record.minRadiusMeters) && record.minRadiusMeters >= MIN_PLAUSIBLE_RADIUS_METERS
  );
}

/** Returns the sections sorted by start offset, or null if any of them breaks a rule. */
export function validateGradientSections(sections: unknown, segmentLengthMeters: number): GradientSection[] | null {
  return validateSections<GradientSection>(sections, segmentLengthMeters, (record) =>
    isFiniteNumber(record.gradientPermilleForward) &&
    Math.abs(record.gradientPermilleForward) <= MAX_ABS_GRADIENT_PERMILLE
  );
}

/** Finds the section containing localOffsetMeters; the end offset is exclusive. */
export function findSectionAt<T extends Range>(sections: readonly T[] | undefined, localOffsetMeters: number): T | null {
  if (!sections) return null;
  return sections.find((section) =>
    section.startOffsetMeters <= localOffsetMeters && localOffsetMeters < section.endOffsetMeters
  ) ?? null;
}
