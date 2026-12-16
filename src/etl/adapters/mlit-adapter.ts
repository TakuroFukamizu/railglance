import { regionalLineKey, regionalLineKeys } from '../regional-lines';
import { recoverSectionPaths } from '../n02-section-paths';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { RailwaySourceAdapter, RawRailwayDataset } from './source-adapter';
import { SourceLicenseMetadata, DataProvenance, MLIT_SOURCE_ID } from '../../domain/models/provenance';
import { RailwayLine, Station, TrackSegment } from '../../domain/models/railway';
import { haversineDistance } from '../../domain/geo/distance';

type GeoJsonFeature = {
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown };
};
type GeoJsonFeatureCollection = { type?: string; features?: GeoJsonFeature[] };

export type MlitRailwayAdapterOptions = {
  sourceDirectory?: string;
  strict?: boolean;
};

// Keep nearby competing lines in the dataset so the matcher can distinguish
// parallel tracks along the Osaka–Maibara–Nagoya approach to the Kanto area.
const COVERAGE_BOUNDS = [
  { minLat: 34.5, maxLat: 37.75, minLon: 138.0, maxLon: 141.5 },
  { minLat: 34.5, maxLat: 35.6, minLon: 135.4, maxLon: 138.0 },
];
/**
 * N02 splits a line into sections at track junctions as well as at stations, and those
 * junctions are not named places. A section that runs junction-to-junction has no station
 * within NEAREST_STATION_LIMIT_METERS of either end and used to be dropped, taking the
 * whole 東京〜品川 stretch of the Tokaido Shinkansen with it. Sections are chained back
 * together through such junctions before stations are matched.
 */
const JUNCTION_MERGE_GUARD_METERS = 300;
const NEAREST_STATION_LIMIT_METERS = 1500;
/**
 * N02 sections also stop short of the platform itself, which leaves holes of 200-1000 m at
 * stations (品川 979 m, 田端 693 m, 田町 459 m, 東京 457 m). A train standing at the platform
 * is then hundreds of metres from any polyline of the line it is on, and a parallel line with
 * continuous geometry looks like the better match. Each end is extended along its own tangent
 * into the platform, so the geometry reaches it without inventing a curve. Where another
 * section arrives on the same track from the other side, each stops at the platform centre and
 * they meet there; reaching the far end would overlap them by the platform length and count it
 * twice in track offsets. Otherwise (a terminal, or a neighbour that ends off this track) the
 * section runs on to the far end of the platform.
 */
const STATION_ENDPOINT_SNAP_METERS = 50;
const METERS_PER_DEGREE_LAT = 111139;
/**
 * Where a neighbour meets this end at the platform centre, each side covers only half of the
 * hole, so the snap distance would leave platforms under twice that uncovered. Only negligible
 * extensions are skipped there.
 */
const MIN_MEETING_EXTENSION_METERS = 5;
/** How far off the end tangent a platform vertex may sit and still be treated as this track. */
const STATION_GEOMETRY_LATERAL_TOLERANCE_METERS = 80;

interface StationEnd {
  point: [number, number];
  inner: [number, number];
}

export class MlitRailwayAdapter implements RailwaySourceAdapter {
  public sourceId = MLIT_SOURCE_ID;

  constructor(private options: MlitRailwayAdapterOptions = {}) {}

  public async getLicenseMetadata(): Promise<SourceLicenseMetadata> {
    return {
      licenseId: 'CC-BY-4.0',
      name: '国土交通省 国土数値情報（鉄道データ N02-23）',
      url: 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2023.html',
      attributionRequired: true,
      attributionText: '「国土数値情報（鉄道データ N02-23）」（国土交通省）を加工して作成',
      redistributionAllowed: true,
    };
  }

  public async load(): Promise<RawRailwayDataset> {
    const sourceDirectory = this.options.sourceDirectory ?? process.env.MLIT_N02_DIR;
    if (!sourceDirectory) {
      if (this.options.strict) {
        throw new Error('MLIT_N02_DIR is required for a publishable railway dataset build');
      }
      console.log('[MlitRailwayAdapter] MLIT_N02_DIR is not set. Building dataset from bundled JSON data sources.');
      return { lines: [], stations: [], segments: [] };
    }

    const sectionPath = this.findSourceFile(sourceDirectory, 'N02-23_RailroadSection.geojson');
    const stationPath = this.findSourceFile(sourceDirectory, 'N02-23_Station.geojson');
    const sections = this.readFeatureCollection(sectionPath);
    const stationFeatures = this.readFeatureCollection(stationPath);
    const provenance: DataProvenance = {
      sourceId: this.sourceId,
      sourceVersion: 'N02-23',
      acquiredAt: new Date().toISOString(),
      licenseId: 'CC-BY-4.0',
      attributionText: '「国土数値情報（鉄道データ N02-23）」（国土交通省）を加工して作成',
      manuallyCorrected: false,
    };

    const lineByKey = new Map<string, RailwayLine>();
    const stationsByLine = new Map<string, Station[]>();
    const stationCodeById = new Map<string, string>();
    const stationGeometryByLine = new Map<string, Array<[number, number]>>();
    const stationGeometryById = new Map<string, Array<[number, number]>>();
    for (const feature of stationFeatures) {
      const coordinates = this.lineCoordinates(feature);
      if (!coordinates || !this.includesFeature(feature, coordinates)) continue;
      const key = this.lineKey(feature);
      if (!key) continue;
      const line = this.lineFromFeature(key, feature, provenance);
      lineByKey.set(key, line);
      const midpoint = coordinates[Math.floor(coordinates.length / 2)];
      const stationCode = String(feature.properties?.N02_005c ?? this.hash(`${key}:${midpoint.join(',')}`));
      const station: Station = {
        id: `mlit-station-${this.hash(`${key}:${stationCode}`)}`,
        lineId: line.id,
        mlitStationCode: feature.properties?.N02_005c != null ? stationCode : undefined,
        name: String(feature.properties?.N02_005 ?? '駅名不明'),
        sequence: 0,
        latitude: midpoint[0],
        longitude: midpoint[1],
        provenance: [provenance],
      };
      stationCodeById.set(station.id, stationCode);
      const list = stationsByLine.get(line.id) ?? [];
      if (!list.some((candidate) => candidate.id === station.id)) list.push(station);
      stationsByLine.set(line.id, list);
      stationGeometryByLine.set(line.id, [...(stationGeometryByLine.get(line.id) ?? []), ...coordinates]);
      stationGeometryById.set(station.id, [...(stationGeometryById.get(station.id) ?? []), ...coordinates]);
    }

    const rawSectionsByKey = new Map<string, Array<Array<[number, number]>>>();
    for (const feature of sections) {
      const coordinates = this.lineCoordinates(feature);
      if (!coordinates || coordinates.length < 2) continue;
      if (!this.includesFeature(feature, coordinates)) continue;
      const key = this.lineKey(feature);
      if (!key) continue;
      lineByKey.set(key, lineByKey.get(key) ?? this.lineFromFeature(key, feature, provenance));
      const lineSections = rawSectionsByKey.get(key);
      if (lineSections) lineSections.push(coordinates);
      else rawSectionsByKey.set(key, [coordinates]);
    }

    const rawSegmentsByLine = new Map<string, TrackSegment[]>();
    for (const [key, rawSections] of rawSectionsByKey) {
      const line = lineByKey.get(key)!;
      const candidates = stationsByLine.get(line.id) ?? [];
      const stationGeometry = stationGeometryByLine.get(line.id) ?? [];
      for (const coordinates of this.chainSectionsThroughJunctions(rawSections, stationGeometry)) {
        const from = this.nearestStation(coordinates[0], candidates);
        const to = this.nearestStation(coordinates[coordinates.length - 1], candidates);
        if (
          !from ||
          !to ||
          from.station.id === to.station.id ||
          from.distance > NEAREST_STATION_LIMIT_METERS ||
          to.distance > NEAREST_STATION_LIMIT_METERS
        ) {
          continue;
        }

        const endpointKey = [from.station.id, to.station.id].sort().join(':');
        const segment: TrackSegment = {
          id: `mlit-segment-${this.hash(`${line.id}:${endpointKey}`)}`,
          lineId: line.id,
          fromStationId: from.station.id,
          toStationId: to.station.id,
          coordinates,
          provenance: [provenance],
        };
        const list = rawSegmentsByLine.get(line.id) ?? [];
        const existingIndex = list.findIndex((candidate) => candidate.id === segment.id);
        if (existingIndex < 0 || list[existingIndex].coordinates.length < coordinates.length) {
          if (existingIndex >= 0) list.splice(existingIndex, 1, segment);
          else list.push(segment);
        }
        rawSegmentsByLine.set(line.id, list);
      }
      const segments = rawSegmentsByLine.get(line.id) ?? [];
      const stationIds = new Map(candidates.map(station => [stationCodeById.get(station.id)!, station.id]));
      for (const path of recoverSectionPaths(key, rawSections, stationIds, stationGeometryById)) {
        const endpoints = [path.fromStationId, path.toStationId].sort().join(':');
        const id = `mlit-segment-${this.hash(`${line.id}:${endpoints}`)}`;
        if (!segments.some(segment => segment.id === id)) {
          segments.push({ id, lineId: line.id, ...path, provenance: [provenance] });
        }
      }
      rawSegmentsByLine.set(line.id, segments);
    }

    const lines: RailwayLine[] = [];
    const stations: Station[] = [];
    const segments: TrackSegment[] = [];
    for (const [key, line] of lineByKey) {
      const lineStations = stationsByLine.get(line.id) ?? [];
      const lineSegments = rawSegmentsByLine.get(line.id) ?? [];
      const stationById = new Map(lineStations.map((station) => [station.id, station]));
      const extendChain = (chainSegments: TrackSegment[]) =>
        this.extendChainToPlatforms(chainSegments, stationById, stationGeometryById);
      const orderedStations = this.orderSimpleConnectedLine(lineStations, lineSegments);
      if (orderedStations) {
        lines.push(line);
        stations.push(...orderedStations.map((station, index) => ({ ...station, sequence: index + 1 })));
        segments.push(...extendChain(lineSegments));
        continue;
      }
      const emittedChains = this.decomposeIntoLinearChains(lineStations, lineSegments)
        .filter((chain) => chain.stations.length >= 2 && chain.segments.length >= 1);
      const names = this.disambiguateDuplicateNames(
        emittedChains.map((chain) => this.chainDisplayName(line.name, chain)),
      );
      for (const [index, chain] of emittedChains.entries()) {
        const discriminator = chain.stations.map((station) => station.id).join(':');
        const newLineId = `mlit-line-${this.hash(`${key}:${discriminator}`)}`;
        const remappedIds = new Map<string, string>();
        const remappedStations = chain.stations.map((station, stationIndex) => {
          const stationCode = stationCodeById.get(station.id) ?? station.id;
          const newStationId = `mlit-station-${this.hash(`${key}:${discriminator}:${stationCode}`)}`;
          remappedIds.set(station.id, newStationId);
          return { ...station, id: newStationId, lineId: newLineId, sequence: stationIndex + 1 };
        });
        lines.push({
          ...line,
          id: newLineId,
          name: names[index],
        });
        stations.push(...remappedStations);
        segments.push(...extendChain(chain.segments).map((segment) => {
          const fromStationId = remappedIds.get(segment.fromStationId) ?? segment.fromStationId;
          const toStationId = remappedIds.get(segment.toStationId) ?? segment.toStationId;
          const endpointKey = [fromStationId, toStationId].sort().join(':');
          return {
            ...segment,
            id: `mlit-segment-${this.hash(`${newLineId}:${endpointKey}`)}`,
            lineId: newLineId,
            fromStationId,
            toStationId,
          };
        }));
      }
    }

    return { lines, stations, segments };
  }

  private findSourceFile(directory: string, filename: string): string {
    const candidates = [path.join(directory, filename), path.join(directory, 'UTF-8', filename)];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (!found) throw new Error(`MLIT source file not found: ${filename} under ${directory}`);
    return found;
  }

  private readFeatureCollection(filePath: string): GeoJsonFeature[] {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as GeoJsonFeatureCollection;
    if (parsed.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
      throw new Error(`Invalid MLIT GeoJSON FeatureCollection: ${filePath}`);
    }
    return parsed.features;
  }

  private lineCoordinates(feature: GeoJsonFeature): Array<[number, number]> | null {
    if (feature.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) return null;
    const converted = (feature.geometry.coordinates as unknown[]).map((coordinate) => {
      if (!Array.isArray(coordinate) || coordinate.length < 2) return null;
      const lon = Number(coordinate[0]);
      const lat = Number(coordinate[1]);
      return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] as [number, number] : null;
    });
    return converted.every((coordinate): coordinate is [number, number] => coordinate !== null)
      ? converted
      : null;
  }

  private includesFeature(feature: GeoJsonFeature, coordinates: Array<[number, number]>): boolean {
    const operator = feature.properties?.N02_004;
    const line = feature.properties?.N02_003;
    return (typeof operator === 'string' && typeof line === 'string' &&
      regionalLineKeys.has(regionalLineKey(operator, line))) ||
      coordinates.some(([lat, lon]) => this.inCoverageArea(lat, lon));
  }

  private lineKey(feature: GeoJsonFeature): string | null {
    const name = feature.properties?.N02_003;
    const operator = feature.properties?.N02_004;
    // 三岐朝明 is a junction, not a passenger station. Build the real passenger
    // segment 近鉄富田–大矢知 across it using the adjoining 三岐線 geometry.
    if (operator === '三岐鉄道' && name === '近鉄連絡線') {
      return `${operator}\u0000三岐線`;
    }
    return typeof name === 'string' && typeof operator === 'string' ? `${operator}\u0000${name}` : null;
  }

  private lineFromFeature(key: string, feature: GeoJsonFeature, provenance: DataProvenance): RailwayLine {
    return {
      id: `mlit-line-${this.hash(key)}`,
      operatorId: `mlit-operator-${this.hash(String(feature.properties?.N02_004 ?? 'unknown'))}`,
      operatorName: String(feature.properties?.N02_004 ?? '事業者不明'),
      name: key === '三岐鉄道\u0000三岐線' ? '三岐線・近鉄連絡線' : String(feature.properties?.N02_003),
      provenance: [provenance],
    };
  }

  /**
   * Extends the ends of one emitted line's segments into their platforms. This runs after
   * duplicates are resolved, so the synthetic end vertices never decide which of two
   * same-station sections is kept, and per chain, so the section that meets an end at a platform
   * centre is the one that continues the same line (at a branch station the other branch is a
   * separate line and does not share track offsets with it). Each end is measured against the
   * other segments' original ends, so the result does not depend on order.
   */
  private extendChainToPlatforms(
    chainSegments: TrackSegment[],
    stationById: Map<string, Station>,
    stationGeometryById: Map<string, Array<[number, number]>>
  ): TrackSegment[] {
    const endsAtStation = new Map<string, Array<{ segmentId: string; end: StationEnd }>>();
    for (const segment of chainSegments) {
      const first = { segmentId: segment.id, end: this.stationEnd(segment.coordinates, 'first') };
      const last = { segmentId: segment.id, end: this.stationEnd(segment.coordinates, 'last') };
      endsAtStation.set(segment.fromStationId, [...(endsAtStation.get(segment.fromStationId) ?? []), first]);
      endsAtStation.set(segment.toStationId, [...(endsAtStation.get(segment.toStationId) ?? []), last]);
    }
    const extend = (segment: TrackSegment, coordinates: Array<[number, number]>, end: 'first' | 'last') => {
      const stationId = end === 'first' ? segment.fromStationId : segment.toStationId;
      const station = stationById.get(stationId);
      if (!station) return coordinates;
      return this.extendEndToStation(
        coordinates,
        end,
        station,
        stationGeometryById.get(stationId) ?? [],
        (endsAtStation.get(stationId) ?? []).filter((other) => other.segmentId !== segment.id).map((other) => other.end)
      );
    };
    return chainSegments.map((segment) => ({
      ...segment,
      coordinates: extend(segment, extend(segment, segment.coordinates, 'last'), 'first'),
    }));
  }

  /**
   * One end of a section and a vertex far enough inwards that the direction between them is not
   * set by one short vertex spacing.
   */
  private stationEnd(coordinates: Array<[number, number]>, end: 'first' | 'last'): StationEnd {
    const endIndex = end === 'last' ? coordinates.length - 1 : 0;
    const step = end === 'last' ? -1 : 1;
    const point = coordinates[endIndex];
    let baseIndex = endIndex + step;
    while (
      baseIndex + step >= 0 &&
      baseIndex + step < coordinates.length &&
      haversineDistance(point[0], point[1], coordinates[baseIndex][0], coordinates[baseIndex][1]) <
        STATION_ENDPOINT_SNAP_METERS
    ) {
      baseIndex += step;
    }
    return { point, inner: coordinates[Math.min(Math.max(baseIndex, 0), coordinates.length - 1)] };
  }

  /**
   * Extends one end of a section along its own tangent into its end station's platform, closing
   * the hole N02 leaves between the last vertex and the platform. When a section from the other
   * side ends on this track (`neighbourEnds`), the target is the platform centre, where that one
   * meets it, and never past that section's own end; otherwise it is the far end, so the stop
   * line is covered. Nothing is extended when the section already reaches the target (or, with
   * nothing arriving from the other side, the station point), when no platform vertex lies along
   * the end tangent (the end curves away or belongs to another branch), or when the hole is
   * longer than this ETL already trusts.
   */
  private extendEndToStation(
    coordinates: Array<[number, number]>,
    end: 'first' | 'last',
    station: Station,
    stationGeometry: Array<[number, number]>,
    neighbourEnds: StationEnd[]
  ): Array<[number, number]> {
    if (coordinates.length < 2) return coordinates;

    const { point: endPoint, inner } = this.stationEnd(coordinates, end);
    const metersPerDegreeLon = METERS_PER_DEGREE_LAT * Math.cos((endPoint[0] * Math.PI) / 180);
    const toLocal = (point: [number, number]) => ({
      x: (point[1] - endPoint[1]) * metersPerDegreeLon,
      y: (point[0] - endPoint[0]) * METERS_PER_DEGREE_LAT,
    });

    const inward = toLocal(inner);
    const length = Math.hypot(inward.x, inward.y);
    if (length < 1) return coordinates;
    const tangent = { x: -inward.x / length, y: -inward.y / length };

    // Where the platform runs along this track, measured along the end tangent. Vertices behind
    // the end count too: a section ending at the near edge of a long platform must aim for the
    // centre of the whole platform, not of the part still ahead of it.
    const alongTangent = (points: Array<[number, number]>) =>
      points
        .map((point) => {
          const local = toLocal(point);
          return {
            along: local.x * tangent.x + local.y * tangent.y,
            lateral: Math.abs(local.x * tangent.y - local.y * tangent.x),
          };
        })
        .filter((candidate) => candidate.lateral <= STATION_GEOMETRY_LATERAL_TOLERANCE_METERS)
        .map((candidate) => candidate.along);
    const platformAlong = alongTangent(stationGeometry);
    if (platformAlong.length === 0) return coordinates;

    const nearEdge = Math.min(...platformAlong);
    const farEdge = Math.max(...platformAlong);
    // Sections arriving on this track from the other direction. One heading the same way (a
    // sibling diverging short of the station, 品川) or ending off this track (田町) does not count.
    const oncoming = alongTangent(
      neighbourEnds
        .filter((other) => {
          const otherEnd = toLocal(other.point);
          const otherInner = toLocal(other.inner);
          return (otherEnd.x - otherInner.x) * tangent.x + (otherEnd.y - otherInner.y) * tangent.y < 0;
        })
        .map((other) => other.point)
    );
    let along: number;
    let minimumExtension = STATION_ENDPOINT_SNAP_METERS;
    if (oncoming.length > 0) {
      // Meet it at the centre, and never run past its end: if it already covers part of the
      // platform, the two meet where it ends instead of overlapping.
      along = Math.min((nearEdge + farEdge) / 2, ...oncoming);
      minimumExtension = MIN_MEETING_EXTENSION_METERS;
    } else {
      // N02 often puts the station point on one edge of the platform, so this only applies when
      // nothing has to be met at the centre.
      const alreadyAtStationPoint = coordinates.some(
        ([latitude, longitude]) =>
          haversineDistance(latitude, longitude, station.latitude, station.longitude) <= STATION_ENDPOINT_SNAP_METERS
      );
      if (alreadyAtStationPoint) return coordinates;
      along = farEdge;
    }
    if (along <= minimumExtension || along > NEAREST_STATION_LIMIT_METERS) return coordinates;

    const extended: [number, number] = [
      endPoint[0] + (tangent.y * along) / METERS_PER_DEGREE_LAT,
      endPoint[1] + (tangent.x * along) / metersPerDegreeLon,
    ];
    return end === 'last' ? [...coordinates, extended] : [extended, ...coordinates];
  }

  /**
   * Joins sections that meet end-to-end at a point that is not a station of this line, so a
   * run of junction-split sections becomes one station-to-station polyline. Junctions within
   * JUNCTION_MERGE_GUARD_METERS of a station's N02 polyline are left alone: merging there would
   * swallow the station and produce a segment that skips it. The distance is taken to the
   * polyline's vertices rather than the midpoint the station is placed at, because a long
   * station (新宿三丁目 on the 副都心線, ~800 m) is split at its ends, far from that midpoint. Only points where exactly two section ends
   * meet are joined, so a real branch (three or more ends) still splits the line.
   */
  private chainSectionsThroughJunctions(
    sections: Array<Array<[number, number]>>,
    stationGeometry: Array<[number, number]>
  ): Array<Array<[number, number]>> {
    const pointKey = (point: [number, number]) => `${point[0].toFixed(6)},${point[1].toFixed(6)}`;
    let chained = sections.map((section) => [...section]);

    for (;;) {
      const endsAt = new Map<string, number[]>();
      chained.forEach((section, index) => {
        for (const end of [section[0], section[section.length - 1]]) {
          endsAt.set(pointKey(end), [...(endsAt.get(pointKey(end)) ?? []), index]);
        }
      });

      const junction = [...endsAt.entries()].find(([key, indexes]) => {
        if (indexes.length !== 2 || new Set(indexes).size !== 2) return false;
        const [latitude, longitude] = key.split(',').map(Number);
        return stationGeometry.every(
          ([stationLatitude, stationLongitude]) =>
            haversineDistance(latitude, longitude, stationLatitude, stationLongitude) > JUNCTION_MERGE_GUARD_METERS
        );
      });
      if (!junction) return chained;

      const [key, [firstIndex, secondIndex]] = junction;
      const first = chained[firstIndex];
      const second = chained[secondIndex];
      const head = pointKey(first[first.length - 1]) === key ? first : [...first].reverse();
      const tail = pointKey(second[0]) === key ? second : [...second].reverse();
      chained = chained.filter((_, index) => index !== firstIndex && index !== secondIndex);
      chained.push([...head, ...tail.slice(1)]);
    }
  }

  private nearestStation(point: [number, number], stations: Station[]) {
    let nearest: { station: Station; distance: number } | null = null;
    for (const station of stations) {
      const distance = haversineDistance(point[0], point[1], station.latitude, station.longitude);
      if (!nearest || distance < nearest.distance) nearest = { station, distance };
    }
    return nearest;
  }

  private orderSimpleConnectedLine(stations: Station[], segments: TrackSegment[]): Station[] | null {
    if (stations.length < 2 || segments.length < 1) return null;
    const stationById = new Map(stations.map((station) => [station.id, station]));
    const adjacency = new Map<string, string[]>();
    for (const segment of segments) {
      if (!stationById.has(segment.fromStationId) || !stationById.has(segment.toStationId)) return null;
      adjacency.set(segment.fromStationId, [...(adjacency.get(segment.fromStationId) ?? []), segment.toStationId]);
      adjacency.set(segment.toStationId, [...(adjacency.get(segment.toStationId) ?? []), segment.fromStationId]);
    }
    if ([...adjacency.values()].some((neighbors) => new Set(neighbors).size > 2)) return null;

    const connectedIds = [...adjacency.keys()];
    const endpoints = connectedIds.filter((id) => new Set(adjacency.get(id)).size === 1).sort();
    if (endpoints.length !== 0 && endpoints.length !== 2) return null;
    let current = endpoints[0] ?? connectedIds.sort()[0];
    const ordered: Station[] = [];
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      visited.add(current);
      ordered.push(stationById.get(current)!);
      current = (adjacency.get(current) ?? []).find((id) => !visited.has(id)) ?? '';
    }
    return visited.size === connectedIds.length ? ordered : null;
  }

  private chainDisplayName(
    lineName: string,
    chain: { stations: Station[]; isCycle: boolean },
  ): string {
    const first = chain.stations[0]?.name ?? '';
    const last = chain.stations[chain.stations.length - 1]?.name ?? '';
    const inner = chain.isCycle ? `${first}・循環` : `${first}〜${last}`;
    return `${lineName}（${inner}）`;
  }

  // Duplicate names within one MLIT line key get a 1-based ordinal on every
  // colliding member (`・1`, `・2`, …) in the already-deterministic chain
  // emission order. Non-colliding names are left unsuffixed. Every member of
  // a colliding group is suffixed so no chain is silently privileged; the
  // suffix is a pure function of that emission order and does not depend on
  // how many siblings a chain "would have" under a different grouping.
  private disambiguateDuplicateNames(names: string[]): string[] {
    const counts = new Map<string, number>();
    for (const name of names) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    return names.map((name) => {
      if ((counts.get(name) ?? 0) < 2) return name;
      const ordinal = (seen.get(name) ?? 0) + 1;
      seen.set(name, ordinal);
      return `${name.slice(0, -1)}・${ordinal}）`;
    });
  }

  private decomposeIntoLinearChains(
    stations: Station[],
    segments: TrackSegment[],
  ): Array<{ stations: Station[]; segments: TrackSegment[]; isCycle: boolean }> {
    const stationById = new Map(stations.map((station) => [station.id, station]));
    const adjacency = new Map<string, Set<string>>();
    const segmentByEdge = new Map<string, TrackSegment>();
    for (const segment of segments) {
      if (!stationById.has(segment.fromStationId) || !stationById.has(segment.toStationId)) continue;
      if (segment.fromStationId === segment.toStationId) continue;
      adjacency.set(segment.fromStationId, (adjacency.get(segment.fromStationId) ?? new Set()).add(segment.toStationId));
      adjacency.set(segment.toStationId, (adjacency.get(segment.toStationId) ?? new Set()).add(segment.fromStationId));
      segmentByEdge.set(this.undirectedEdgeKey(segment.fromStationId, segment.toStationId), segment);
    }
    const neighborsOf = (id: string): string[] => [...(adjacency.get(id) ?? [])].sort((a, b) => a.localeCompare(b));
    const chains = this.connectedComponents([...adjacency.keys()], neighborsOf)
      .flatMap((component) => this.chainsInComponent(component, neighborsOf))
      .map((chain) => this.materializeChain(chain, stationById, segmentByEdge))
      .filter((chain) => chain.stations.length >= 2 && chain.segments.length >= 1);
    chains.sort((a, b) => {
      const left = a.stations.map((station) => station.id).join('\0');
      const right = b.stations.map((station) => station.id).join('\0');
      return left.localeCompare(right);
    });
    return chains;
  }

  private connectedComponents(nodes: string[], neighborsOf: (id: string) => string[]): string[][] {
    const visited = new Set<string>();
    const components: string[][] = [];
    for (const start of [...nodes].sort((a, b) => a.localeCompare(b))) {
      if (visited.has(start)) continue;
      const component: string[] = [];
      const queue = [start];
      visited.add(start);
      while (queue.length > 0) {
        const node = queue.shift()!;
        component.push(node);
        for (const neighbor of neighborsOf(node)) {
          if (visited.has(neighbor)) continue;
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
      component.sort((a, b) => a.localeCompare(b));
      components.push(component);
    }
    components.sort((a, b) => a.join('\0').localeCompare(b.join('\0')));
    return components;
  }

  private chainsInComponent(
    component: string[],
    neighborsOf: (id: string) => string[],
  ): Array<{ stationIds: string[]; isCycle: boolean }> {
    const degree = (id: string) => neighborsOf(id).length;
    const used = new Set<string>();
    const walk = (start: string, first: string): { stationIds: string[]; isCycle: boolean } => {
      used.add(this.undirectedEdgeKey(start, first));
      const stationIds = [start];
      let prev = start;
      let curr = first;
      while (curr !== start) {
        stationIds.push(curr);
        if (degree(curr) !== 2) return { stationIds, isCycle: false };
        const next = neighborsOf(curr).find((id) => id !== prev);
        if (!next) return { stationIds, isCycle: false };
        const edge = this.undirectedEdgeKey(curr, next);
        if (used.has(edge)) return { stationIds, isCycle: next === start };
        used.add(edge);
        prev = curr;
        curr = next;
      }
      return { stationIds, isCycle: true };
    };

    const chains: Array<{ stationIds: string[]; isCycle: boolean }> = [];
    const terminals = component.filter((id) => degree(id) !== 2).sort((a, b) => a.localeCompare(b));
    for (const terminal of terminals) {
      for (const neighbor of neighborsOf(terminal)) {
        if (used.has(this.undirectedEdgeKey(terminal, neighbor))) continue;
        chains.push(walk(terminal, neighbor));
      }
    }
    while (true) {
      const start = component
        .filter((id) => neighborsOf(id).some((neighbor) => !used.has(this.undirectedEdgeKey(id, neighbor))))
        .sort((a, b) => a.localeCompare(b))[0];
      if (!start) break;
      const first = neighborsOf(start).find((neighbor) => !used.has(this.undirectedEdgeKey(start, neighbor)));
      if (!first) break;
      chains.push(walk(start, first));
    }
    return chains.map((chain) => this.canonicalizeChain(chain));
  }

  private canonicalizeChain(chain: { stationIds: string[]; isCycle: boolean }): { stationIds: string[]; isCycle: boolean } {
    const { stationIds, isCycle } = chain;
    if (stationIds.length < 2) return chain;
    if (!isCycle) {
      return stationIds[0].localeCompare(stationIds[stationIds.length - 1]) > 0
        ? { stationIds: [...stationIds].reverse(), isCycle: false }
        : chain;
    }
    const minId = [...stationIds].sort((a, b) => a.localeCompare(b))[0];
    const minIndex = stationIds.indexOf(minId);
    const rotated = [...stationIds.slice(minIndex), ...stationIds.slice(0, minIndex)];
    if (rotated.length >= 3 && rotated[1].localeCompare(rotated[rotated.length - 1]) > 0) {
      return { stationIds: [rotated[0], ...rotated.slice(1).reverse()], isCycle: true };
    }
    return { stationIds: rotated, isCycle: true };
  }

  private materializeChain(
    chain: { stationIds: string[]; isCycle: boolean },
    stationById: Map<string, Station>,
    segmentByEdge: Map<string, TrackSegment>,
  ): { stations: Station[]; segments: TrackSegment[]; isCycle: boolean } {
    const stations = chain.stationIds.flatMap((id) => {
      const station = stationById.get(id);
      return station ? [station] : [];
    });
    const pairs: Array<[string, string]> = [];
    for (let index = 0; index < chain.stationIds.length - 1; index++) {
      pairs.push([chain.stationIds[index], chain.stationIds[index + 1]]);
    }
    if (chain.isCycle && chain.stationIds.length >= 2) {
      pairs.push([chain.stationIds[chain.stationIds.length - 1], chain.stationIds[0]]);
    }
    const segments = pairs.flatMap(([from, to]) => {
      const segment = segmentByEdge.get(this.undirectedEdgeKey(from, to));
      return segment ? [segment] : [];
    });
    return { stations, segments, isCycle: chain.isCycle };
  }

  private undirectedEdgeKey(a: string, b: string): string {
    return a.localeCompare(b) < 0 ? `${a}:${b}` : `${b}:${a}`;
  }

  private inCoverageArea(lat: number, lon: number): boolean {
    return COVERAGE_BOUNDS.some(({ minLat, maxLat, minLon, maxLon }) =>
      lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon
    );
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 12);
  }
}
