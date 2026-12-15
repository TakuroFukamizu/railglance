import type { AdminBoundaryFile, BoundingBox } from './types';

function fail(message: string): never {
  throw new Error(`Invalid admin boundary file: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBbox(value: unknown, label: string): BoundingBox {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    fail(`${label} must be an array of 4 finite numbers`);
  }
  return value as BoundingBox;
}

export function parseAdminBoundaryFile(raw: unknown): AdminBoundaryFile {
  if (!isRecord(raw)) fail('root must be an object');
  if (raw.schemaVersion !== 1) fail('schemaVersion must be 1');
  if (!isRecord(raw.source)) fail('source must be an object');
  parseBbox(raw.bbox, 'bbox');
  if (!Array.isArray(raw.prefectures)) fail('prefectures must be an array');

  for (const [pi, pref] of raw.prefectures.entries()) {
    if (!isRecord(pref)) fail(`prefectures[${pi}] must be an object`);
    if (typeof pref.code !== 'string' || typeof pref.name !== 'string') {
      fail(`prefectures[${pi}] must have string code and name`);
    }
    parseBbox(pref.bbox, `prefectures[${pi}].bbox`);
    if (!Array.isArray(pref.polygons)) fail(`prefectures[${pi}].polygons must be an array`);
    for (const [gi, polygon] of pref.polygons.entries()) {
      if (!Array.isArray(polygon) || polygon.length === 0) fail(`prefectures[${pi}].polygons[${gi}] must be a non-empty array of rings`);
      for (const [ri, ring] of polygon.entries()) {
        if (
          !Array.isArray(ring) ||
          ring.length % 2 !== 0 ||
          ring.length < 8 ||
          !ring.every((v) => typeof v === 'number' && Number.isFinite(v))
        ) {
          fail(`prefectures[${pi}].polygons[${gi}][${ri}] must be an even-length array of at least 4 points`);
        }
      }
    }
  }

  return raw as unknown as AdminBoundaryFile;
}
