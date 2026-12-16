import { createHash } from 'node:crypto';
import corrections from '../../data/corrections/n02-23-section-paths.json';

type Point = [number, number];

const byLine = new Map<string, typeof corrections>();
for (const correction of corrections) {
  const key = correction.operator + '\u0000' + correction.line;
  const list = byLine.get(key) ?? [];
  list.push(correction);
  byLine.set(key, list);
}

/** References use N02-23 source vertices in millionths of a degree, before platform extensions. */
export function recoverSectionPaths(
  key: string,
  sections: Point[][],
  stationsByCode: Map<string, string>,
  platforms: Map<string, Point[]>,
) {
  const paths = byLine.get(key) ?? [];
  if (!paths.length) return [];
  const byHash = new Map(sections.map(section => {
    const vertices = section.map(point => point.map(degrees => Math.round(degrees * 1e6)));
    const hash = createHash('sha256').update(JSON.stringify(vertices)).digest('hex').slice(0, 16);
    return [hash, section] as const;
  }));

  return paths.flatMap(({ codes, pieces }) => {
    const fromStationId = stationsByCode.get(codes[0]);
    const toStationId = stationsByCode.get(codes[1]);
    if (!fromStationId || !toStationId) return [];
    const coordinates: Point[] = [];
    for (const [hash, first, last] of pieces) {
      const section = byHash.get(String(hash));
      const a = Number(first);
      const b = Number(last);
      if (!section || !section[a] || !section[b] || a === b) {
        throw new Error(`Missing N02-23 geometry for ${key} ${codes.join('–')} (${hash})`);
      }
      const part = section.slice(Math.min(a, b), Math.max(a, b) + 1);
      if (a > b) part.reverse();
      if (coordinates.length) {
        const end = coordinates[coordinates.length - 1];
        if (end[0] !== part[0][0] || end[1] !== part[0][1]) {
          throw new Error(`Disconnected N02-23 sections for ${key} ${codes.join('–')}`);
        }
        part.shift();
      }
      coordinates.push(...part);
    }
    const onPlatform = (id: string, point: Point) =>
      platforms.get(id)?.some(([lat, lon]) => lat === point[0] && lon === point[1]);
    if (!onPlatform(fromStationId, coordinates[0]) || !onPlatform(toStationId, coordinates[coordinates.length - 1])) {
      throw new Error(`Invalid N02-23 platform endpoints for ${key} ${codes.join('–')}`);
    }
    return [{ fromStationId, toStationId, coordinates }];
  });
}
