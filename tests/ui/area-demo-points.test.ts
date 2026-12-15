import { describe, expect, it } from 'vitest';
import { AREA_DEMO_POINTS } from '../../src/ui/area-demo-points';
import { createAreaLookup } from '../../src/app/bootstrap';
import prefectures from '../../src/data/admin/prefectures.json';

describe('AREA_DEMO_POINTS', () => {
  it('walks Tokyo x4 -> Kanagawa x14 -> outside x4 with the bundled boundaries', () => {
    const lookup = createAreaLookup(prefectures)!;
    const labels = AREA_DEMO_POINTS.map((p) => {
      const r = lookup.lookup(p.lat, p.lon);
      return r.kind === 'prefecture' ? r.name : r.kind;
    });
    expect(labels).toEqual([
      ...Array(4).fill('東京都'),
      ...Array(14).fill('神奈川県'),
      ...Array(4).fill('outside'),
    ]);
  });
});
