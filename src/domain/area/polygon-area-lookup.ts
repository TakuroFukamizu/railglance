import type { AdminBoundaryFile, AdministrativeAreaLookup, AreaLookupResult, BoundingBox } from './types';

function inBbox(bbox: BoundingBox, latitude: number, longitude: number): boolean {
  return longitude >= bbox[0] && latitude >= bbox[1] && longitude <= bbox[2] && latitude <= bbox[3];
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
    const hits = this.file.prefectures.filter(
      (pref) => inBbox(pref.bbox, latitude, longitude) && pref.polygons.some((polygon) => inPolygon(polygon, latitude, longitude)),
    );
    if (hits.length !== 1) return { kind: 'unmatched' };
    return { kind: 'prefecture', code: hits[0].code, name: hits[0].name };
  }
}
