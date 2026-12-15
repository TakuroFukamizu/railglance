import type { AdminBoundaryFile, AdministrativeAreaLookup, AreaLookupResult, BoundingBox } from './types';

/** Tolerance, in degrees, for treating a point as lying on a ring edge. */
const EDGE_EPSILON = 1e-9;

function inBbox(bbox: BoundingBox, latitude: number, longitude: number, pad = 0): boolean {
  return (
    longitude >= bbox[0] - pad && latitude >= bbox[1] - pad && longitude <= bbox[2] + pad && latitude <= bbox[3] + pad
  );
}

/** Even-odd ray casting against one flat [lon, lat, ...] ring. */
function inRing(ring: number[], latitude: number, longitude: number): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const yi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = ring[j * 2 + 1];
    if (yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** True when the point lies on any edge (endpoints included) of the flat [lon, lat, ...] ring. */
function onRingEdge(ring: number[], latitude: number, longitude: number): boolean {
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = ring[j * 2];
    const ay = ring[j * 2 + 1];
    const dx = ring[i * 2] - ax;
    const dy = ring[i * 2 + 1] - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((longitude - ax) * dx + (latitude - ay) * dy) / lenSq));
    const ex = longitude - (ax + t * dx);
    const ey = latitude - (ay + t * dy);
    if (ex * ex + ey * ey <= EDGE_EPSILON * EDGE_EPSILON) return true;
  }
  return false;
}

function onPolygonEdge(rings: number[][], latitude: number, longitude: number): boolean {
  return rings.some((ring) => onRingEdge(ring, latitude, longitude));
}

function inPolygon(rings: number[][], latitude: number, longitude: number): boolean {
  if (rings.length === 0 || !inRing(rings[0], latitude, longitude)) return false;
  for (let i = 1; i < rings.length; i++) {
    if (inRing(rings[i], latitude, longitude)) return false;
  }
  return true;
}

export class PolygonAreaLookup implements AdministrativeAreaLookup {
  constructor(private readonly file: AdminBoundaryFile) {}

  /** Codes of every prefecture hit, before collapsing to `unmatched`. Empty when outside the covered bbox. */
  hitCodes(latitude: number, longitude: number): string[] {
    if (!inBbox(this.file.bbox, latitude, longitude)) return [];
    const hits: string[] = [];
    for (const pref of this.file.prefectures) {
      if (!inBbox(pref.bbox, latitude, longitude)) continue;
      if (pref.polygons.some((polygon) => inPolygon(polygon, latitude, longitude))) {
        hits.push(pref.code);
      }
    }
    return hits;
  }

  lookup(latitude: number, longitude: number): AreaLookupResult {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return { kind: 'unmatched' };
    if (!inBbox(this.file.bbox, latitude, longitude)) return { kind: 'outside' };
    const candidates = this.file.prefectures.filter((pref) => inBbox(pref.bbox, latitude, longitude));
    // A point on a ring edge shared by two or more prefectures is a border point: never attribute it to one side.
    // An edge owned by a single prefecture (clipped outer frame, coastline) belongs to that prefecture.
    // The bbox pre-filter is padded by the edge tolerance so a neighbour whose bbox starts exactly on the edge counts.
    const edgeOwners = this.file.prefectures.filter(
      (pref) =>
        inBbox(pref.bbox, latitude, longitude, EDGE_EPSILON) &&
        pref.polygons.some((polygon) => onPolygonEdge(polygon, latitude, longitude)),
    );
    if (edgeOwners.length >= 2) return { kind: 'unmatched' };
    if (edgeOwners.length === 1) return { kind: 'prefecture', code: edgeOwners[0].code, name: edgeOwners[0].name };
    const hits = candidates.filter((pref) => pref.polygons.some((polygon) => inPolygon(polygon, latitude, longitude)));
    if (hits.length !== 1) return { kind: 'unmatched' };
    return { kind: 'prefecture', code: hits[0].code, name: hits[0].name };
  }
}
