export type BoundingBox = [number, number, number, number];

export type AdminBoundaryFile = {
  schemaVersion: 1;
  source: {
    dataset: 'N03';
    edition: '2026-01-01';
    url: string;
    license: 'CC BY 4.0';
    files: { name: string; sha256: string }[];
    tool: string;
    simplifyMeters: 20;
  };
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: BoundingBox;
  prefectures: {
    code: string;
    name: string;
    bbox: BoundingBox;
    /** polygon -> ring -> [lon, lat, lon, lat, ...]. The first ring is the exterior, the rest are holes. */
    polygons: number[][][];
  }[];
};

export type AreaLookupResult =
  | { kind: 'prefecture'; code: string; name: string }
  | { kind: 'outside' }
  | { kind: 'unmatched' };

export interface AdministrativeAreaLookup {
  lookup(latitude: number, longitude: number): AreaLookupResult;
}

export type HudAreaState = {
  prefectureName: string | null;
  isCrossing: boolean;
};
