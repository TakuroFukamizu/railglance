import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MlitRailwayAdapter } from '../../src/etl/adapters/mlit-adapter';
import { H3Tiler } from '../../src/etl/h3-tiler';
import { TopologyBuilder } from '../../src/etl/topology-builder';
import { Station, TrackSegment } from '../../src/domain/models/railway';

const sourceDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'railglance-mlit-test-'));
const LINE_NAME = '試験線';
const OPERATOR = '試験鉄道';
const LINE_KEY = `${OPERATOR}\u0000${LINE_NAME}`;
const BASE_PROPERTIES = {
  N02_001: '12', N02_002: '5', N02_003: LINE_NAME, N02_004: OPERATOR,
};

function writeGeoJson(filename: string, features: unknown[]): void {
  fs.writeFileSync(path.join(sourceDirectory, filename), JSON.stringify({ type: 'FeatureCollection', features }));
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function stationFeature(name: string, code: string, lon: number, lat: number) {
  return {
    type: 'Feature',
    properties: { ...BASE_PROPERTIES, N02_005: name, N02_005c: code },
    geometry: { type: 'LineString', coordinates: [[lon, lat], [lon, lat]] },
  };
}

/** A platform drawn as a line along the track, which is how N02 stores most stations. */
function platformFeature(name: string, code: string, lon: number, ...lats: number[]) {
  return {
    type: 'Feature',
    properties: { ...BASE_PROPERTIES, N02_005: name, N02_005c: code },
    geometry: { type: 'LineString', coordinates: lats.map((lat) => [lon, lat]) },
  };
}

function segmentBetween(segments: TrackSegment[], stations: Station[], fromName: string, toName: string) {
  const idOf = (name: string) => stations.find((station) => station.name === name)!.id;
  const ids = [idOf(fromName), idOf(toName)];
  const segment = segments.find(
    (candidate) => ids.includes(candidate.fromStationId) && ids.includes(candidate.toStationId),
  )!;
  // Orient the polyline fromName -> toName regardless of how it was stored.
  return segment.fromStationId === ids[0] ? segment.coordinates : [...segment.coordinates].reverse();
}

/** Metres along a north-south test line between two latitudes. */
function northSouthMeters(fromLat: number, toLat: number): number {
  return (toLat - fromLat) * 111139;
}

function sectionFeature(coordinates: Array<[number, number]>) {
  return {
    type: 'Feature',
    properties: BASE_PROPERTIES,
    geometry: { type: 'LineString', coordinates },
  };
}

async function loadFixture(stations: unknown[], sections: unknown[]) {
  writeGeoJson('N02-23_Station.geojson', stations);
  writeGeoJson('N02-23_RailroadSection.geojson', sections);
  return new MlitRailwayAdapter({ sourceDirectory, strict: true }).load();
}

function originalLineId(): string {
  return `mlit-line-${hash(LINE_KEY)}`;
}

function originalStationId(code: string): string {
  return `mlit-station-${hash(`${LINE_KEY}:${code}`)}`;
}

function identitySnapshot(result: { lines: Array<{ id: string; name: string }>; stations: Station[]; segments: TrackSegment[] }) {
  return {
    lines: result.lines.map((line) => ({ id: line.id, name: line.name })),
    stations: result.stations.map((station) => ({
      id: station.id, lineId: station.lineId, name: station.name, sequence: station.sequence,
    })),
    segments: result.segments.map((segment) => ({
      id: segment.id, lineId: segment.lineId, fromStationId: segment.fromStationId, toStationId: segment.toStationId,
    })),
  };
}

function uniqueNeighborCounts(stations: Station[], segments: TrackSegment[]): number[] {
  const adjacency = new Map<string, Set<string>>();
  for (const station of stations) adjacency.set(station.id, new Set());
  for (const segment of segments) {
    adjacency.get(segment.fromStationId)?.add(segment.toStationId);
    adjacency.get(segment.toStationId)?.add(segment.fromStationId);
  }
  return [...adjacency.values()].map((neighbors) => neighbors.size);
}

afterAll(() => {
  fs.rmSync(sourceDirectory, { recursive: true, force: true });
});

describe('MlitRailwayAdapter', () => {
  it('converts real N02 GeoJSON attributes and keeps provenance', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        stationFeature('終点', '002', 139, 35.01),
      ],
      [sectionFeature([[139, 35], [139, 35.005], [139, 35.01]])],
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ name: '試験線', operatorName: '試験鉄道' });
    expect(result.stations.map((station) => station.sequence)).toEqual([1, 2]);
    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].coordinates[0]).toEqual([35, 139]);
    expect(result.segments[0].provenance?.[0]).toMatchObject({
      sourceId: 'mlit-n02-23',
      licenseId: 'CC-BY-4.0',
    });
  });

  it('includes regional lines beyond the legacy bounds and distinguishes operators with the same line name', async () => {
    const stations = [];
    const sections = [];
    for (const operator of ['東海旅客鉄道', '地域外鉄道']) {
      const props = { N02_003: '中央線', N02_004: operator };
      for (const [i, lat] of [36, 36.01].entries()) {
        const station = stationFeature('駅' + i, String(i), 137, lat);
        stations.push({ ...station, properties: { ...station.properties, ...props } });
      }
      const section = sectionFeature([[137, 36], [137, 36.01]]);
      sections.push({ ...section, properties: { ...section.properties, ...props } });
    }
    const result = await loadFixture(stations, sections);
    expect(result.lines.map(line => line.operatorName)).toEqual(['東海旅客鉄道']);
    expect(result.stations.map(station => station.mlitStationCode).sort()).toEqual(['0', '1']);
    expect(result.segments).toHaveLength(1);
  });

  it('includes station-to-station geometry in the Osaka departure and reported Kyoto cells (#93)', async () => {
    const result = await loadFixture(
      [
        stationFeature('大阪', '001', 135.496, 34.702),
        stationFeature('新大阪', '002', 135.5, 34.733),
        stationFeature('京都', '003', 135.758, 34.986),
        stationFeature('山科', '004', 135.817, 34.992),
      ],
      [
        sectionFeature([[135.496, 34.702], [135.5, 34.733]]),
        sectionFeature([[135.758, 34.986], [135.81, 34.978], [135.817, 34.992]]),
      ],
    );
    const tiles = new H3Tiler(6).generateTiles(result.lines, [], result.stations, result.segments);
    for (const [cell, stationNames] of [
      ['862e61057ffffff', ['大阪', '新大阪']],
      ['862e6142fffffff', ['京都', '山科']],
    ] as const) {
      const tile = tiles.get(cell);
      expect(tile?.segments).toHaveLength(1);
      expect(tile?.stations.map(station => station.name)).toEqual(expect.arrayContaining([...stationNames]));
    }
  });

  it('requires an explicit source for a publishable build', async () => {
    await expect(new MlitRailwayAdapter({ sourceDirectory: '', strict: true }).load()).rejects.toThrow(/MLIT_N02_DIR/);
  });

  it('emits a plain linear line unchanged, including ids and station sequence', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        stationFeature('中間', '002', 139, 35.01),
        stationFeature('終点', '003', 139, 35.02),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139, 35.02]]),
      ],
    );

    expect(result.lines).toHaveLength(1);
    expect(result.lines[0].id).toBe(originalLineId());
    expect(result.lines[0].name).toBe(LINE_NAME);
    expect(result.lines[0].operatorName).toBe(OPERATOR);
    expect(result.stations).toHaveLength(3);
    expect(result.stations.map((station) => station.sequence)).toEqual([1, 2, 3]);
    expect(result.stations.map((station) => station.id).sort()).toEqual(
      ['001', '002', '003'].map(originalStationId).sort(),
    );
    expect(result.stations.every((station) => station.lineId === originalLineId())).toBe(true);
    expect(result.segments).toHaveLength(2);
    expect(result.segments.every((segment) => segment.lineId === originalLineId())).toBe(true);
    expect(result.segments.every((segment) => segment.id.startsWith('mlit-segment-'))).toBe(true);
  });

  it('splits a Y-shaped branching line into non-branching chains with distinct station ids', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        stationFeature('中間', '002', 139, 35.01),
        stationFeature('分岐', '003', 139, 35.02),
        stationFeature('終点', '004', 139, 35.03),
        stationFeature('支線', '005', 139.01, 35.02),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139, 35.02]]),
        sectionFeature([[139, 35.02], [139, 35.03]]),
        sectionFeature([[139, 35.02], [139.01, 35.02]]),
      ],
    );

    expect(result.lines).toHaveLength(3);
    expect(result.lines.every((line) => line.id !== originalLineId())).toBe(true);
    expect(result.lines.every((line) => line.operatorName === OPERATOR)).toBe(true);
    expect(result.lines.every((line) => line.operatorId === result.lines[0].operatorId)).toBe(true);
    expect(result.lines.every((line) => /試験線（.+〜.+）/.test(line.name))).toBe(true);

    const stationIds = result.stations.map((station) => station.id);
    expect(new Set(stationIds).size).toBe(stationIds.length);

    const junctionCopies = result.stations.filter((station) => station.name === '分岐');
    expect(junctionCopies.length).toBeGreaterThan(1);
    expect(new Set(junctionCopies.map((station) => station.id)).size).toBe(junctionCopies.length);
    expect(new Set(junctionCopies.map((station) => station.lineId)).size).toBe(junctionCopies.length);

    for (const line of result.lines) {
      const lineStations = result.stations.filter((station) => station.lineId === line.id);
      const lineSegments = result.segments.filter((segment) => segment.lineId === line.id);
      expect(lineStations.length).toBeGreaterThanOrEqual(2);
      expect(lineSegments.length).toBeGreaterThanOrEqual(1);
      expect(Math.max(...uniqueNeighborCounts(lineStations, lineSegments))).toBeLessThanOrEqual(2);
      expect(lineStations.map((station) => station.sequence)).toEqual(
        lineStations.map((_, index) => index + 1),
      );
      expect(line.name).toBe(`試験線（${lineStations[0].name}〜${lineStations[lineStations.length - 1].name}）`);
    }

    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('emits each disconnected linear component as its own line', async () => {
    const result = await loadFixture(
      [
        stationFeature('北始', '001', 139, 35),
        stationFeature('北終', '002', 139, 35.01),
        stationFeature('南始', '003', 139.3, 35),
        stationFeature('南終', '004', 139.3, 35.01),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139.3, 35], [139.3, 35.01]]),
      ],
    );

    expect(result.lines).toHaveLength(2);
    expect(result.lines.every((line) => line.id !== originalLineId())).toBe(true);
    const namedFromEndpoints = (codeA: string, nameA: string, codeB: string, nameB: string): string => {
      const [first, last] = originalStationId(codeA) < originalStationId(codeB) ? [nameA, nameB] : [nameB, nameA];
      return `${LINE_NAME}（${first}〜${last}）`;
    };
    const names = result.lines.map((line) => line.name).sort();
    expect(names).toEqual([
      namedFromEndpoints('001', '北始', '002', '北終'),
      namedFromEndpoints('003', '南始', '004', '南終'),
    ].sort());
    expect(result.stations).toHaveLength(4);
    expect(new Set(result.stations.map((station) => station.id)).size).toBe(4);
    expect(result.segments).toHaveLength(2);
    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('drops a chain that would have fewer than two stations or one segment', async () => {
    const isolatedOnly = await loadFixture(
      [stationFeature('孤駅', '001', 139, 35)],
      [],
    );
    expect(isolatedOnly.lines).toHaveLength(0);
    expect(isolatedOnly.stations).toHaveLength(0);
    expect(isolatedOnly.segments).toHaveLength(0);

    const branchedWithOrphan = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        stationFeature('分岐', '002', 139, 35.01),
        stationFeature('終点', '003', 139, 35.02),
        stationFeature('支線', '004', 139.01, 35.01),
        stationFeature('孤駅', '099', 139.5, 36),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139, 35.02]]),
        sectionFeature([[139, 35.01], [139.01, 35.01]]),
      ],
    );
    expect(branchedWithOrphan.lines).toHaveLength(3);
    expect(branchedWithOrphan.stations.some((station) => station.name === '孤駅')).toBe(false);
    expect(branchedWithOrphan.stations.length).toBeGreaterThanOrEqual(2);
    expect(branchedWithOrphan.segments.length).toBeGreaterThanOrEqual(1);
  });

  it('emits a simple cycle as a single line with the original name and ids', async () => {
    const result = await loadFixture(
      [
        stationFeature('環一', '001', 139, 35),
        stationFeature('環二', '002', 139, 35.01),
        stationFeature('環三', '003', 139.01, 35.005),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139.01, 35.005]]),
        sectionFeature([[139.01, 35.005], [139, 35]]),
      ],
    );

    expect(result.lines).toHaveLength(1);
    expect(result.lines[0].id).toBe(originalLineId());
    expect(result.lines[0].name).toBe(LINE_NAME);
    expect(result.stations).toHaveLength(3);
    expect(result.stations.map((station) => station.id).sort()).toEqual(
      ['001', '002', '003'].map(originalStationId).sort(),
    );
    expect(result.segments).toHaveLength(3);
    expect(Math.max(...uniqueNeighborCounts(result.stations, result.segments))).toBe(2);
    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('names a cycle chain with ・循環 instead of adjacent endpoints', async () => {
    const result = await loadFixture(
      [
        stationFeature('分岐', '001', 139, 35),
        stationFeature('環一', '002', 139, 35.01),
        stationFeature('環二', '003', 139.01, 35.005),
        stationFeature('支線端', '004', 139.02, 35),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139.01, 35.005]]),
        sectionFeature([[139.01, 35.005], [139, 35]]),
        sectionFeature([[139, 35], [139.02, 35]]),
      ],
    );

    expect(result.lines).toHaveLength(2);
    const ring = result.lines.find((line) => {
      const lineStations = result.stations.filter((station) => station.lineId === line.id);
      const lineSegments = result.segments.filter((segment) => segment.lineId === line.id);
      return lineStations.length === lineSegments.length;
    });
    const tail = result.lines.find((line) => line.id !== ring?.id);
    expect(ring).toBeDefined();
    expect(tail).toBeDefined();

    const ringStations = result.stations.filter((station) => station.lineId === ring!.id);
    const ringSegments = result.segments.filter((segment) => segment.lineId === ring!.id);
    expect(ringStations).toHaveLength(3);
    expect(ringSegments).toHaveLength(3);
    expect(ring!.name).toMatch(/^試験線（.+・循環）$/);
    expect(ring!.name).not.toMatch(/〜/);
    expect(tail!.name).toMatch(/^試験線（.+〜.+）$/);
    expect(tail!.name).not.toMatch(/循環/);
    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('suffixes every member of a colliding name group within one line key', async () => {
    const result = await loadFixture(
      [
        stationFeature('西端', '001', 139, 35),
        stationFeature('大宮', '002', 139, 35.01),
        stationFeature('武蔵浦和', '003', 139, 35.02),
        stationFeature('与野', '004', 139, 35.03),
        stationFeature('赤羽', '005', 139, 35.04),
        stationFeature('東端', '006', 139, 35.05),
        stationFeature('浦和', '007', 139.01, 35.02),
        stationFeature('北浦和', '008', 139.01, 35.03),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139, 35.02]]),
        sectionFeature([[139, 35.02], [139, 35.03]]),
        sectionFeature([[139, 35.03], [139, 35.04]]),
        sectionFeature([[139, 35.04], [139, 35.05]]),
        sectionFeature([[139, 35.01], [139.01, 35.02]]),
        sectionFeature([[139.01, 35.02], [139.01, 35.03]]),
        sectionFeature([[139.01, 35.03], [139, 35.04]]),
      ],
    );

    const colliding = result.lines.filter((line) => {
      const names = result.stations.filter((station) => station.lineId === line.id).map((station) => station.name);
      return names.includes('武蔵浦和') || names.includes('浦和');
    });
    expect(colliding).toHaveLength(2);
    const unsuffixed = colliding.map((line) => line.name.replace(/・\d+）$/, '）'));
    expect(unsuffixed[0]).toBe(unsuffixed[1]);
    expect(unsuffixed[0]).toMatch(/^試験線（.+〜.+）$/);
    expect(new Set(colliding.map((line) => line.name))).toEqual(
      new Set([`${unsuffixed[0].slice(0, -1)}・1）`, `${unsuffixed[0].slice(0, -1)}・2）`]),
    );
    const uniqueNames = new Set(result.lines.map((line) => line.name));
    expect(uniqueNames.size).toBe(result.lines.length);
    const others = result.lines.filter((line) => !colliding.includes(line));
    expect(others.every((line) => !/・\d+）$/.test(line.name))).toBe(true);
    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('disambiguates colliding cycle names with the same ・ordinal scheme', async () => {
    const result = await loadFixture(
      [
        stationFeature('環駅', '001', 139, 35),
        stationFeature('環駅', '002', 139, 35.01),
        stationFeature('環駅', '003', 139.01, 35.005),
        stationFeature('環駅', '004', 139.3, 35),
        stationFeature('環駅', '005', 139.3, 35.01),
        stationFeature('環駅', '006', 139.31, 35.005),
      ],
      [
        sectionFeature([[139, 35], [139, 35.01]]),
        sectionFeature([[139, 35.01], [139.01, 35.005]]),
        sectionFeature([[139.01, 35.005], [139, 35]]),
        sectionFeature([[139.3, 35], [139.3, 35.01]]),
        sectionFeature([[139.3, 35.01], [139.31, 35.005]]),
        sectionFeature([[139.31, 35.005], [139.3, 35]]),
      ],
    );

    expect(result.lines).toHaveLength(2);
    expect(result.lines.every((line) => line.name === '試験線（環駅・循環・1）' || line.name === '試験線（環駅・循環・2）')).toBe(true);
    expect(new Set(result.lines.map((line) => line.name))).toEqual(
      new Set(['試験線（環駅・循環・1）', '試験線（環駅・循環・2）']),
    );
    expect(() => new TopologyBuilder().buildTopology(result.lines, result.stations, result.segments)).not.toThrow();
  });

  it('produces identical ids, names and ordering when input features are permuted', async () => {
    const stations = [
      stationFeature('始点', '001', 139, 35),
      stationFeature('分岐', '002', 139, 35.01),
      stationFeature('終点', '003', 139, 35.02),
      stationFeature('支線', '004', 139.01, 35.01),
    ];
    const sections = [
      sectionFeature([[139, 35], [139, 35.01]]),
      sectionFeature([[139, 35.01], [139, 35.02]]),
      sectionFeature([[139, 35.01], [139.01, 35.01]]),
    ];
    // Hard-coded derangement of feature order so Map/Set insertion order
    // differs between the two loads. Writing the same array twice would
    // still pass if every .sort() in the decomposer were deleted, because
    // V8 iteration follows insertion order.
    const permutedStations = [stations[3], stations[1], stations[0], stations[2]];
    const permutedSections = [sections[2], sections[0], sections[1]];
    const first = await loadFixture(stations, sections);
    const second = await loadFixture(permutedStations, permutedSections);
    expect(identitySnapshot(first)).toEqual(identitySnapshot(second));
    expect(first.lines.length).toBeGreaterThan(1);
  });

  // N02 splits lines at track junctions too, and those are not stations. Issue #70: every
  // section of the Tokaido Shinkansen between 東京 and 品川 is junction-to-junction, so all
  // of them failed the nearest-station limit and the stretch vanished from the dataset.
  it('chains sections that meet at a junction far from any station', async () => {
    const result = await loadFixture(
      [stationFeature('始点', '001', 139, 35), stationFeature('終点', '002', 139, 35.06)],
      [
        sectionFeature([[139, 35], [139, 35.02]]),
        sectionFeature([[139, 35.02], [139, 35.04]]),
        sectionFeature([[139, 35.04], [139, 35.06]]),
      ],
    );

    expect(result.segments).toHaveLength(1);
    // The chained polyline keeps every junction vertex; its direction is not significant.
    const coordinates = result.segments[0].coordinates;
    expect(coordinates).toHaveLength(4);
    expect(coordinates.map(([latitude]) => latitude).sort()).toEqual([35, 35.02, 35.04, 35.06]);
    expect([...result.stations.map((station) => station.name)].sort()).toEqual(['始点', '終点']);
  });

  it('does not chain through a junction that sits at a station', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // 220 m from the junction: still the station's own stop, not a plain junction.
        stationFeature('中間', '002', 139, 35.018),
        stationFeature('終点', '003', 139, 35.04),
      ],
      [
        sectionFeature([[139, 35], [139, 35.02]]),
        sectionFeature([[139, 35.02], [139, 35.04]]),
      ],
    );

    expect(result.segments).toHaveLength(2);
    expect(result.stations.map((station) => station.name)).toEqual(['始点', '中間', '終点']);
  });

  // 新宿三丁目 on the 副都心線 is an ~800 m platform polyline in N02, and the sections are
  // split at its two ends, each 370-430 m from the midpoint the station is placed at.
  it('does not chain through the end of a long station polyline', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        {
          type: 'Feature',
          properties: { ...BASE_PROPERTIES, N02_005: '長駅', N02_005c: '002' },
          geometry: { type: 'LineString', coordinates: [[139, 35.02], [139, 35.024], [139, 35.028]] },
        },
        stationFeature('終点', '003', 139, 35.05),
      ],
      [
        sectionFeature([[139, 35], [139, 35.02]]),
        sectionFeature([[139, 35.02], [139, 35.024], [139, 35.028]]),
        sectionFeature([[139, 35.028], [139, 35.05]]),
      ],
    );

    expect(result.stations.map((station) => station.name)).toEqual(['始点', '長駅', '終点']);
    expect(result.segments).toHaveLength(2);
  });

  // Issue #70 part 3: N02 sections also stop short of the platform, leaving 200-1000 m holes
  // at stations (品川 979 m, 田端 693 m). A train at the platform is then far from the geometry
  // of the line it is actually on, and a parallel line looks like the better match.
  it('extends a section along its tangent to the platform it stops short of', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        platformFeature('終点', '002', 139, 35.0105, 35.0115),
      ],
      // Ends at 35.008, about 270 m short of the platform.
      [sectionFeature([[139, 35], [139, 35.004], [139, 35.008]])],
    );

    expect(result.segments).toHaveLength(1);
    const coordinates = result.segments[0].coordinates;
    expect(coordinates).toHaveLength(4);
    // Reaches the far end of the platform, staying on the section's own bearing.
    expect(coordinates[3][0]).toBeCloseTo(35.0115, 4);
    expect(coordinates[3][1]).toBeCloseTo(139, 6);
  });

  it('does not extend when the station lies behind the end', async () => {
    const result = await loadFixture(
      [
        platformFeature('始点', '001', 139, 34.999, 35.0),
        stationFeature('終点', '002', 139, 35.01),
      ],
      // Runs from 35.0 (right at 始点) to 35.01 (at 終点): nothing to extend at either end.
      [sectionFeature([[139, 35], [139, 35.005], [139, 35.01]])],
    );

    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].coordinates).toHaveLength(3);
  });

  it('does not extend a section that already runs past the platform', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // Sits beside a middle vertex, so the track already covers this platform.
        platformFeature('中間', '002', 139, 35.0049, 35.0051),
        stationFeature('終点', '003', 139, 35.01),
      ],
      [sectionFeature([[139, 35], [139, 35.005]]), sectionFeature([[139, 35.005], [139, 35.01]])],
    );

    expect(result.segments).toHaveLength(2);
    expect(result.segments.map((segment) => segment.coordinates.length)).toEqual([2, 2]);
  });

  // Both neighbours of an intermediate station are extended, so stopping at the far end of the
  // platform would make them overlap by its whole length and double-count it in track offsets.
  it('extends the two sections at an intermediate station to meet at the platform centre', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // 300 m platform from 35.0100 to 35.0127, centre 35.01135.
        platformFeature('中間', '002', 139, 35.01, 35.01135, 35.0127),
        stationFeature('終点', '003', 139, 35.0227),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.009]]),
        sectionFeature([[139, 35.0137], [139, 35.018], [139, 35.0227]]),
      ],
    );

    expect(result.segments).toHaveLength(2);
    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    const after = segmentBetween(result.segments, result.stations, '中間', '終点');
    const beforeEnd = before[before.length - 1][0];
    const afterStart = after[0][0];
    expect(beforeEnd).toBeCloseTo(35.01135, 4);
    expect(afterStart).toBeCloseTo(35.01135, 4);
    expect(Math.abs(northSouthMeters(beforeEnd, afterStart))).toBeLessThan(5);
  });

  it('does not run sections that end at the edges of a long platform across each other', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // 800 m platform (新宿三丁目-like) whose midpoint is 400 m from either edge.
        platformFeature('中間', '002', 139, 35.01, 35.0136, 35.0172),
        stationFeature('終点', '003', 139, 35.0272),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.01]]),
        sectionFeature([[139, 35.0172], [139, 35.022], [139, 35.0272]]),
      ],
    );

    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    const after = segmentBetween(result.segments, result.stations, '中間', '終点');
    const beforeEnd = before[before.length - 1][0];
    const afterStart = after[0][0];
    // Neither section may run past where the other one starts.
    expect(beforeEnd).toBeLessThanOrEqual(afterStart + 0.00005);
    expect(Math.abs(northSouthMeters(beforeEnd, afterStart))).toBeLessThan(5);
  });

  // N02 places a two-vertex platform's station point on one of its ends, so a section starting
  // there looks "at the station" while the platform still runs back towards its neighbour.
  it('closes the platform when one neighbour starts at the station point on its edge', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // Station point lands on 35.0127, the far edge of a 300 m platform.
        platformFeature('中間', '002', 139, 35.01, 35.0127),
        stationFeature('終点', '003', 139, 35.0227),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.01]]),
        sectionFeature([[139, 35.0127], [139, 35.018], [139, 35.0227]]),
      ],
    );

    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    const after = segmentBetween(result.segments, result.stations, '中間', '終点');
    expect(Math.abs(northSouthMeters(before[before.length - 1][0], after[0][0]))).toBeLessThan(5);
  });

  it('does not extend back over a neighbour that already covers the platform', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // 300 m platform 35.0100-35.0127; the first section already runs along all of it.
        platformFeature('中間', '002', 139, 35.01, 35.01135, 35.0127),
        stationFeature('終点', '003', 139, 35.0227),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.0127]]),
        sectionFeature([[139, 35.0127], [139, 35.018], [139, 35.0227]]),
      ],
    );

    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    const after = segmentBetween(result.segments, result.stations, '中間', '終点');
    expect(before).toHaveLength(3);
    expect(after).toHaveLength(3);
  });

  // Two routes that diverge short of the station both end at the divergence point (品川 on the
  // 東海道線: 蒲田〜品川 and 武蔵小杉〜品川). They head the same way, so neither covers the platform
  // for the other and both are extended.
  it('extends sibling sections that end at the same point heading into the station', async () => {
    const result = await loadFixture(
      [
        platformFeature('終点', '001', 139, 35.0105, 35.011, 35.0115),
        stationFeature('西', '002', 138.99, 35),
        stationFeature('東', '003', 139.01, 35),
      ],
      [
        sectionFeature([[138.99, 35], [139, 35.004], [139, 35.008]]),
        sectionFeature([[139.01, 35], [139, 35.004], [139, 35.008]]),
      ],
    );

    expect(result.segments).toHaveLength(2);
    for (const segment of result.segments) {
      const end = segment.coordinates[segment.coordinates.length - 1];
      expect(end[0]).toBeGreaterThan(35.0104);
    }
  });

  // 田町 on the 東海道線: the station has two neighbours, but the section on the far side ends
  // hundreds of metres off this track, so nothing meets this section at the platform centre.
  it('runs on to the far end when nothing arrives from the other side on this track', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        platformFeature('中間', '002', 139, 35.01, 35.01135, 35.0127),
        stationFeature('終点', '003', 139.0033, 35.0227),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.009]]),
        // Leaves 中間 about 300 m east of the platform.
        sectionFeature([[139.0033, 35.0137], [139.0033, 35.018], [139.0033, 35.0227]]),
      ],
    );

    expect(result.segments).toHaveLength(2);
    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    expect(before[before.length - 1][0]).toBeCloseTo(35.0127, 4);
  });

  // 東松原 on the 井の頭線: both sections stop at the edges of a 98 m platform, so each is less
  // than 50 m from the centre, but together they still leave the whole platform uncovered.
  it('closes a short platform between two sections that stop at its edges', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        // 89 m platform from 35.0100 to 35.0108.
        platformFeature('中間', '002', 139, 35.01, 35.0104, 35.0108),
        stationFeature('終点', '003', 139, 35.0208),
      ],
      [
        sectionFeature([[139, 35], [139, 35.005], [139, 35.01]]),
        sectionFeature([[139, 35.0108], [139, 35.015], [139, 35.0208]]),
      ],
    );

    const before = segmentBetween(result.segments, result.stations, '始点', '中間');
    const after = segmentBetween(result.segments, result.stations, '中間', '終点');
    expect(Math.abs(northSouthMeters(before[before.length - 1][0], after[0][0]))).toBeLessThan(5);
  });

  it('does not extend when the end tangent points wide of the platform', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        platformFeature('終点', '002', 139, 35.0105, 35.0115),
      ],
      // Curves east before stopping, so its tangent misses the platform by more than 200 m.
      [sectionFeature([[139, 35], [139, 35.006], [139.0015, 35.008]])],
    );

    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].coordinates).toHaveLength(3);
  });

  it('keeps the more detailed of two same-station sections regardless of extension', async () => {
    const result = await loadFixture(
      [
        platformFeature('始点', '001', 139, 34.999, 35),
        platformFeature('終点', '002', 139, 35.01, 35.011),
      ],
      [
        // Reaches both platforms with 6 vertices of its own.
        sectionFeature([[139, 35], [139, 35.002], [139, 35.004], [139, 35.006], [139, 35.008], [139, 35.011]]),
        // A coarser parallel trace with 5 vertices that stops short at both ends.
        sectionFeature([
          [139.0002, 35.0015], [139.0002, 35.003], [139.0002, 35.005], [139.0002, 35.007], [139.0002, 35.009],
        ]),
      ],
    );

    expect(result.segments).toHaveLength(1);
    expect(result.segments[0].coordinates).toHaveLength(6);
    expect(result.segments[0].coordinates.every(([, longitude]) => longitude === 139)).toBe(true);
  });

  it('leaves a branch junction alone', async () => {
    const result = await loadFixture(
      [
        stationFeature('始点', '001', 139, 35),
        stationFeature('北', '002', 139, 35.06),
        stationFeature('東', '003', 139.04, 35.03),
      ],
      [
        sectionFeature([[139, 35], [139, 35.03]]),
        sectionFeature([[139, 35.03], [139, 35.06]]),
        sectionFeature([[139, 35.03], [139.04, 35.03]]),
      ],
    );

    // Three section ends meet 3.3 km from every station: chaining any two of them would
    // invent a through route, so all three stay unchained and fail the station limit.
    expect(result.segments).toEqual([]);
  });
});

