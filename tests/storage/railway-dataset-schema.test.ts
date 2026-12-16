import { describe, it, expect } from 'vitest';
import { parseH3TileData } from '../../src/infrastructure/storage/railway-dataset-schema';

const CELL = '862f5a6d7ffffff';

const segment = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  lineId: 'line-1',
  routeId: 'route-line-1-main',
  fromStationId: `${id}-from`,
  toStationId: `${id}-to`,
  startOffsetMeters: 0,
  lengthMeters: 1000,
  coordinates: [
    [35.0, 139.0],
    [35.009, 139.0],
  ],
  ...extra,
});

const tile = (segments: unknown[]) => ({
  cellId: CELL,
  resolution: 6,
  lines: [],
  routes: [],
  stations: [],
  segments,
});

describe('parseH3TileData alignment sections', () => {
  it('drops invalid sections without rejecting the tile', () => {
    const parsed = parseH3TileData(
      tile([
        segment('bad', {
          curveSections: [
            { id: 'c', startOffsetMeters: Number.NaN, endOffsetMeters: 300, minRadiusMeters: 400, valueKind: 'curated', confidence: 0.9 },
          ],
        }),
        segment('good', {
          gradientSections: [
            { id: 'g', startOffsetMeters: 0, endOffsetMeters: 500, gradientPermilleForward: 25, valueKind: 'curated', confidence: 0.9 },
          ],
        }),
      ]),
      CELL
    );

    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0].curveSections).toBeUndefined();
    expect(parsed.segments[1].gradientSections).toHaveLength(1);
  });

  it('keeps tiles without section arrays unchanged', () => {
    const parsed = parseH3TileData(tile([segment('plain')]), CELL);
    expect(parsed.segments[0]).toEqual(segment('plain'));
    expect('curveSections' in parsed.segments[0]).toBe(false);
  });

  it('measures section offsets against the polyline the GPS position is projected onto', () => {
    // Declared 6100 m, but the coordinates are ~1001 m long: the runtime position never
    // passes ~1001 m, so a section at 1500 m could only be reached by dead reckoning overshoot.
    const parsed = parseH3TileData(
      tile([
        segment('declared-long', {
          lengthMeters: 6100,
          curveSections: [
            { id: 'c', startOffsetMeters: 1500, endOffsetMeters: 1600, minRadiusMeters: 400, valueKind: 'curated', confidence: 0.9 },
          ],
        }),
      ]),
      CELL
    );
    expect(parsed.segments[0].curveSections).toBeUndefined();
  });

  it('tolerates an end offset a rounding step past a rounded lengthMeters', () => {
    // ETL rounds lengthMeters; a section written against the exact polyline (1000.75 m) still fits.
    const parsed = parseH3TileData(
      tile([
        segment('rounded', {
          lengthMeters: 1000,
          gradientSections: [
            { id: 'g', startOffsetMeters: 900, endOffsetMeters: 1000.7, gradientPermilleForward: 25, valueKind: 'curated', confidence: 0.9 },
          ],
        }),
      ]),
      CELL
    );
    expect(parsed.segments[0].gradientSections).toHaveLength(1);
  });
});
