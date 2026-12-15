import { describe, expect, it } from 'vitest';
import raw from '../../src/data/admin/prefectures.json';
import { parseAdminBoundaryFile } from '../../src/domain/area/admin-boundary-file';
import { PolygonAreaLookup } from '../../src/domain/area/polygon-area-lookup';

const file = parseAdminBoundaryFile(raw);
const lookup = new PolygonAreaLookup(file);

// [label, latitude, longitude, expected prefecture name]. Station coordinates come from MLIT N02-23.
const capitals: [string, number, number, string][] = [
  ['水戸', 36.37089, 140.47756, '茨城県'],
  ['宇都宮', 36.55981, 139.89874, '栃木県'],
  ['前橋', 36.38347, 139.07337, '群馬県'],
  ['大宮', 35.90644, 139.62437, '埼玉県'],
  ['千葉', 35.61328, 140.11288, '千葉県'],
  ['東京', 35.68117, 139.76755, '東京都'],
  ['横浜', 35.46541, 139.62225, '神奈川県'],
  ['甲府', 35.66712, 138.56876, '山梨県'],
  ['長野', 36.64346, 138.18885, '長野県'],
  ['静岡', 34.97179, 138.38892, '静岡県'],
  ['郡山', 37.39814, 140.38887, '福島県'],
  ['長岡', 37.44777, 138.85397, '新潟県'],
  // Yamagata has no station in range; this point is Yamagata in the unsimplified N03 (see the build log).
  ['山形県の範囲内の地点', 37.74, 140.13, '山形県'],
];

const borderStations: [string, number, number, string][] = [
  ['川崎', 35.53136, 139.69681, '神奈川県'],
  ['蒲田', 35.56248, 139.71603, '東京都'],
  ['川口', 35.8018, 139.71748, '埼玉県'],
  ['赤羽', 35.77755, 139.72095, '東京都'],
  ['市川', 35.72887, 139.90817, '千葉県'],
  ['小岩', 35.73333, 139.88185, '東京都'],
  ['取手', 35.89573, 140.06293, '茨城県'],
  ['我孫子', 35.87283, 140.01047, '千葉県'],
  ['熱海', 35.10379, 139.07781, '静岡県'],
  ['湯河原', 35.14612, 139.1022, '神奈川県'],
  ['大月', 35.61308, 138.94215, '山梨県'],
  ['高尾', 35.64238, 139.28263, '東京都'],
  ['小山', 36.31344, 139.80663, '栃木県'],
  ['古河', 36.19441, 139.70972, '茨城県'],
  ['新町', 36.273, 139.10554, '群馬県'],
  ['本庄', 36.23633, 139.18808, '埼玉県'],
];

describe('bundled prefecture boundaries', () => {
  it('parses and records the source', () => {
    expect(file.source.dataset).toBe('N03');
    expect(file.source.edition).toBe('2026-01-01');
    expect(file.source.license).toBe('CC BY 4.0');
    expect(file.source.tool).toBe('mapshaper 0.8.23');
    expect(file.source.simplifyMeters).toBe(20);
    const names = file.source.files.map((f) => f.name);
    expect(names).toHaveLength(17);
    expect(names).toEqual([...names].sort());
  });

  it('covers exactly the 13 prefectures', () => {
    expect(file.prefectures.map((p) => p.code)).toEqual([
      '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '19', '20', '22',
    ]);
  });

  it.each(capitals)('resolves %s', (_label, lat, lon, name) => {
    expect(lookup.lookup(lat, lon)).toMatchObject({ kind: 'prefecture', name });
  });

  it.each(borderStations)('resolves the border station %s', (_label, lat, lon, name) => {
    expect(lookup.lookup(lat, lon)).toMatchObject({ kind: 'prefecture', name });
  });

  it('keeps a point on the clipped outer frame in its prefecture', () => {
    expect(lookup.lookup(36.0, 138.0)).toMatchObject({ kind: 'prefecture', code: '20' });
  });

  it('treats the shared Tokyo/Kanagawa boundary vertex as unmatched', () => {
    expect(lookup.lookup(35.67199, 139.13134)).toEqual({ kind: 'unmatched' });
  });

  it('has no overlapping prefectures on a 0.05 degree grid', () => {
    const [minLon, minLat, maxLon, maxLat] = file.bbox;
    const overlaps: string[] = [];
    for (let lat = minLat; lat <= maxLat + 1e-9; lat += 0.05) {
      for (let lon = minLon; lon <= maxLon + 1e-9; lon += 0.05) {
        if (lookup.hitCodes(lat, lon).length >= 2) overlaps.push(`${lat},${lon}`);
      }
    }
    expect(overlaps).toEqual([]);
  });

  it('reports points outside the covered range as outside', () => {
    expect(lookup.lookup(38.26, 140.88)).toEqual({ kind: 'outside' });
  });
});
