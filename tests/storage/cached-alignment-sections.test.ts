import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DexieRailwayDatabase } from '../../src/infrastructure/storage/dexie-railway-database';
import { H3Tiler } from '../../src/etl/h3-tiler';
import { TrackSegment } from '../../src/domain/models/railway';

const baseUrl = 'https://data.example.test';
const version = '2.0.0';
const lat = 35.5424;
const lon = 139.4456;

let db: DexieRailwayDatabase;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const segment: TrackSegment = {
  id: 'seg-cached',
  lineId: 'line-cached',
  routeId: 'route-cached',
  fromStationId: 'st-a',
  toStationId: 'st-b',
  coordinates: [[lat, lon], [lat + 0.009, lon]],
  lengthMeters: 1000,
  startOffsetMeters: 0,
};

beforeEach(async () => {
  db = new DexieRailwayDatabase({ databaseName: `RailGlanceCachedSections-${crypto.randomUUID()}`, remoteBaseUrl: null });
  await db.initialize();
  const cellId = new H3Tiler(6).latLonToCellId(lat, lon);
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/datasets/latest.json')) {
      return json({ version, schemaVersion: '1.1.0', releasedAt: '2026-12-16T00:00:00.000Z', manifestUrl: `/datasets/v${version}/manifest.json` });
    }
    if (url.endsWith(`/datasets/v${version}/manifest.json`)) {
      return json({
        version, schemaVersion: '1.1.0', generatedAt: '2026-12-16T00:00:00.000Z', area: 'test',
        totalLines: 0, totalRoutes: 0, totalStations: 0, totalSegments: 1, totalTiles: 1,
        sources: ['mlit-n02-23'], mlitSourced: true,
      });
    }
    if (url.endsWith(`/${cellId}.json`)) {
      return json({ cellId, resolution: 6, lines: [], routes: [], stations: [], segments: [segment] });
    }
    return json({}, 404);
  }));
  await db.connectRemoteManifest(baseUrl);
  await db.ensureCoverageAround(lat, lon);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

describe('DexieRailwayDatabase cached alignment sections', () => {
  it('drops invalid sections from rows an older app cached without validating them', async () => {
    // An app from before section validation stores unknown fields as they arrive.
    await db.remoteTrackSegments.put({
      ...segment,
      datasetVersion: version,
      curveSections: {} as unknown as TrackSegment['curveSections'],
      gradientSections: [
        { id: 'g', startOffsetMeters: 0, endOffsetMeters: 500, gradientPermilleForward: 120, valueKind: 'curated', confidence: 0.9 },
      ],
    });

    for (const segments of [await db.getSegmentsByRoute('route-cached'), await db.findSegmentsNear(lat, lon, 500)]) {
      const cached = segments.find((item) => item.id === 'seg-cached');
      expect(cached).toBeDefined();
      expect(cached?.curveSections).toBeUndefined();
      expect(cached?.gradientSections).toBeUndefined();
      expect(cached?.coordinates).toEqual(segment.coordinates);
    }
  });
});
