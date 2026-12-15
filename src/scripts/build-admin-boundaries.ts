/**
 * Builds src/data/admin/prefectures.json (prefecture boundaries used to show the current prefecture).
 *
 *   MLIT_N03_DIR=<dir of N03-20260101_XX.geojson> [MLIT_N02_DIR=<dir of N02-23_*.geojson>] pnpm build:admin
 *
 * See docs/ADMIN_BOUNDARIES.md. The output is deterministic: the same input gives the same bytes.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import mapshaper from 'mapshaper';
import { parseAdminBoundaryFile } from '../domain/area/admin-boundary-file';
import { PolygonAreaLookup } from '../domain/area/polygon-area-lookup';
import type { AdminBoundaryFile, BoundingBox } from '../domain/area/types';

const COVERED_BBOX: BoundingBox = [138.0, 34.5, 141.5, 37.75];
const EXPECTED_INCLUDED = ['06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '19', '20', '22'];
const EXPECTED_NEIGHBOURS = ['04', '16', '21', '23'];
const EXPECTED_N02_20M = { otherPref: 63, toNone: 12, fromNone: 2, multi: 0 };
const TOOL = 'mapshaper 0.8.23';
const SIMPLIFY_METERS = 20;
const SOURCE_URL = 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html';
const OUTPUT_URL = new URL('../data/admin/prefectures.json', import.meta.url);
const SAMPLE_STATIONS_URL = new URL('../data/sample/stations.json', import.meta.url);
const GRID_STEP = 0.01;
const RAIL_STEP = 0.0002;
const BAND = 0.002;
/** Same edge tolerance (degrees) as PolygonAreaLookup. */
const EDGE_EPSILON = 1e-9;

type Ring = number[][];
type GeoFeature = {
  properties: Record<string, unknown>;
  geometry: { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };
};
type GeoCollection = { features: GeoFeature[] };
type BandIndex = { code: string; bands: Map<number, number[][]> }[];

function fail(message: string): never {
  console.error(`FAILED: ${message}`);
  process.exit(1);
}

function polygonsOf(feature: GeoFeature): Ring[][] {
  return feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : [feature.geometry.coordinates];
}

function roundCoord(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function bboxOfPolygons(polygons: Ring[][]): BoundingBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const polygon of polygons) {
    for (const [x, y] of polygon[0]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX, minY, maxX, maxY];
}

function overlaps(a: BoundingBox, b: BoundingBox): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/** Converts mapshaper's dissolved GeoJSON into the bundled format. Rounds every coordinate to 5 decimals when asked. */
function toBoundaryFile(geojson: GeoCollection, source: AdminBoundaryFile['source'], round: boolean): AdminBoundaryFile {
  const byCode = new Map<string, { name: string; polygons: number[][][] }>();
  for (const feature of geojson.features) {
    const code = String(feature.properties.pref);
    const name = String(feature.properties.N03_001);
    const entry = byCode.get(code) ?? { name, polygons: [] };
    byCode.set(code, entry);
    for (const polygon of polygonsOf(feature)) {
      entry.polygons.push(
        polygon.map((ring) => ring.flatMap(([x, y]) => (round ? [roundCoord(x), roundCoord(y)] : [x, y]))),
      );
    }
  }
  const prefectures = [...byCode.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, { name, polygons }]) => {
      const bbox = bboxOfPolygons(
        polygons.map((polygon) =>
          polygon.map((ring) => {
            const pts: Ring = [];
            for (let i = 0; i < ring.length; i += 2) pts.push([ring[i], ring[i + 1]]);
            return pts;
          }),
        ),
      );
      return { code, name, bbox, polygons };
    });
  return parseAdminBoundaryFile({ schemaVersion: 1, source, bbox: COVERED_BBOX, prefectures });
}

async function runMapshaper(
  files: string[],
  inputs: Record<string, string>,
  tail: string,
  outName: string,
  precision: boolean,
): Promise<GeoCollection> {
  const commands =
    `-i ${files.join(' ')} combine-files -merge-layers force ` +
    `-each 'pref=N03_007.slice(0,2)' -dissolve pref copy-fields=N03_001 ` +
    `-clip bbox=${COVERED_BBOX.join(',')} ${tail} -o ${outName} format=geojson` +
    (precision ? ' precision=0.00001' : '');
  const out = await mapshaper.applyCommands(commands, inputs);
  const body = out[outName];
  if (body === undefined) fail(`mapshaper produced no ${outName}`);
  return JSON.parse(body.toString()) as GeoCollection;
}

/**
 * y-band indexed classifier: fast enough for hundreds of thousands of points on unsimplified data.
 * It reproduces the hit-set rule of PolygonAreaLookup.lookup exactly, so the baseline (before simplification)
 * and the simplified data are judged by the same rule: a prefecture is hit when the point is on one of its ring
 * edges (endpoints included, tolerance EDGE_EPSILON) or inside it by the even-odd rule (holes excluded).
 */
function buildBandIndex(file: AdminBoundaryFile): BandIndex {
  return file.prefectures.map((pref) => {
    const bands = new Map<number, number[][]>();
    for (const polygon of pref.polygons) {
      for (const r of polygon) {
        const n = r.length / 2;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const xi = r[i * 2];
          const yi = r[i * 2 + 1];
          const xj = r[j * 2];
          const yj = r[j * 2 + 1];
          // Horizontal edges are kept: they cannot toggle even-odd but a point can lie on them.
          const lo = Math.floor((Math.min(yi, yj) - EDGE_EPSILON - COVERED_BBOX[1]) / BAND);
          const hi = Math.floor((Math.max(yi, yj) + EDGE_EPSILON - COVERED_BBOX[1]) / BAND);
          for (let b = lo; b <= hi; b++) {
            let list = bands.get(b);
            if (!list) bands.set(b, (list = []));
            list.push([xi, yi, xj, yj]);
          }
        }
      }
    }
    return { code: pref.code, bands };
  });
}

/** Joined codes of every prefecture hit under the lookup rule ('none' when empty). Two or more codes means unmatched. */
function classify(index: BandIndex, x: number, y: number): string {
  const b = Math.floor((y - COVERED_BBOX[1]) / BAND);
  const hits: string[] = [];
  for (const pref of index) {
    const edges = pref.bands.get(b);
    if (!edges) continue;
    let inside = false;
    let onEdge = false;
    for (const [xi, yi, xj, yj] of edges) {
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      const dx = xj - xi;
      const dy = yj - yi;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - xi) * dx + (y - yi) * dy) / lenSq));
      const ex = x - (xi + t * dx);
      const ey = y - (yi + t * dy);
      if (ex * ex + ey * ey <= EDGE_EPSILON * EDGE_EPSILON) onEdge = true;
    }
    // Holes are separate rings in the same even-odd pass, so `inside` already excludes them.
    if (inside || onEdge) hits.push(pref.code);
  }
  return hits.sort().join('+') || 'none';
}

/** The code the app would show for a classify() result: only a single hit resolves. */
function resolved(hits: string): string {
  return hits.includes('+') ? 'none' : hits;
}

function inCovered(x: number, y: number): boolean {
  return x >= COVERED_BBOX[0] && x <= COVERED_BBOX[2] && y >= COVERED_BBOX[1] && y <= COVERED_BBOX[3];
}

function readStations(n02Dir: string | undefined): { label: string; lon: number; lat: number }[] {
  if (n02Dir) {
    const raw = JSON.parse(fs.readFileSync(path.join(n02Dir, 'N02-23_Station.geojson'), 'utf8')) as {
      features: { properties: Record<string, string>; geometry: { type: string; coordinates: number[] | number[][] } }[];
    };
    return raw.features.map((f) => {
      const pts = (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates) as number[][];
      const lon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const lat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return { label: `${f.properties.N02_003}/${f.properties.N02_005}`, lon, lat };
    });
  }
  const sample = JSON.parse(fs.readFileSync(SAMPLE_STATIONS_URL, 'utf8')) as {
    id: string;
    latitude: number;
    longitude: number;
  }[];
  return sample.map((s) => ({ label: s.id, lon: s.longitude, lat: s.latitude }));
}

function sampleRailPoints(n02Dir: string): [number, number][] {
  const rail = JSON.parse(fs.readFileSync(path.join(n02Dir, 'N02-23_RailroadSection.geojson'), 'utf8')) as {
    features: { geometry: { type: string; coordinates: number[][] | number[][][] } }[];
  };
  const pts: [number, number][] = [];
  for (const f of rail.features) {
    const lines = (f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates]) as number[][][];
    for (const l of lines) {
      for (let i = 1; i < l.length; i++) {
        const [x0, y0] = l[i - 1];
        const [x1, y1] = l[i];
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / RAIL_STEP));
        for (let k = 0; k < n; k++) {
          const x = x0 + ((x1 - x0) * k) / n;
          const y = y0 + ((y1 - y0) * k) / n;
          if (inCovered(x, y)) pts.push([x, y]);
        }
      }
    }
  }
  return pts;
}

async function main(): Promise<void> {
  const n03Dir = process.env.MLIT_N03_DIR;
  const n02Dir = process.env.MLIT_N02_DIR;
  if (!n03Dir) fail('MLIT_N03_DIR is required');

  // 1. Read inputs and decide which prefectures are covered.
  const names = fs
    .readdirSync(n03Dir)
    .filter((n) => /^N03-20260101_\d{2}\.geojson$/.test(n))
    .sort();
  const inputs: Record<string, string> = {};
  const sourceFiles: { name: string; sha256: string }[] = [];
  const included: { code: string; file: string }[] = [];
  const neighbours: string[] = [];
  for (const name of names) {
    const buf = fs.readFileSync(path.join(n03Dir, name));
    sourceFiles.push({ name, sha256: createHash('sha256').update(buf).digest('hex') });
    const geo = JSON.parse(buf.toString('utf8')) as GeoCollection;
    const codes = new Set(geo.features.map((f) => String(f.properties.N03_007).slice(0, 2)));
    if (codes.size !== 1) fail(`${name} has several prefecture codes: ${[...codes].join(',')}`);
    const code = [...codes][0];
    if (!name.endsWith(`_${code}.geojson`)) fail(`${name} does not match its code ${code}`);
    const bbox = bboxOfPolygons(geo.features.flatMap(polygonsOf));
    if (overlaps(bbox, COVERED_BBOX)) {
      included.push({ code, file: name });
      inputs[name] = buf.toString('utf8');
    } else {
      neighbours.push(code);
    }
  }
  const includedCodes = included.map((i) => i.code).sort();
  if (JSON.stringify(includedCodes) !== JSON.stringify(EXPECTED_INCLUDED)) {
    fail(`covered prefectures ${includedCodes.join(',')} differ from expected ${EXPECTED_INCLUDED.join(',')}`);
  }
  if (JSON.stringify(neighbours.sort()) !== JSON.stringify(EXPECTED_NEIGHBOURS)) {
    fail(`neighbour prefectures ${neighbours.join(',')} differ from expected ${EXPECTED_NEIGHBOURS.join(',')}`);
  }
  console.log(`covered: ${includedCodes.join(',')}; neighbours (source record only): ${neighbours.join(',')}`);

  // 2. Run mapshaper (simplified and baseline).
  const fileNames = included.map((i) => i.file);
  const source: AdminBoundaryFile['source'] = {
    dataset: 'N03',
    edition: '2026-01-01',
    url: SOURCE_URL,
    license: 'CC BY 4.0',
    files: sourceFiles,
    tool: TOOL,
    simplifyMeters: SIMPLIFY_METERS,
  };
  const simplifiedGeo = await runMapshaper(
    fileNames,
    inputs,
    `-simplify dp interval=${SIMPLIFY_METERS} keep-shapes -filter-slivers min-area=10000m2`,
    'simplified.json',
    true,
  );
  const baselineGeo = await runMapshaper(fileNames, inputs, '', 'baseline.json', false);
  const simplified = toBoundaryFile(simplifiedGeo, source, true);
  const baseline = toBoundaryFile(baselineGeo, source, false);

  // 3. Validate the exact data that will be written.
  const output = JSON.stringify(simplified);
  const reparsed = parseAdminBoundaryFile(JSON.parse(output));
  const lookup = new PolygonAreaLookup(reparsed);
  const baseIndex = buildBandIndex(baseline);
  const simpIndex = buildBandIndex(reparsed);

  let overlapPoints = 0;
  let gridPoints = 0;
  const yamagata: [number, number][] = [];
  const lon0 = COVERED_BBOX[0];
  const lat0 = COVERED_BBOX[1];
  const nx = Math.round((COVERED_BBOX[2] - lon0) / GRID_STEP);
  const ny = Math.round((COVERED_BBOX[3] - lat0) / GRID_STEP);
  for (let iy = 0; iy <= ny; iy++) {
    for (let ix = 0; ix <= nx; ix++) {
      const lon = roundCoord(lon0 + ix * GRID_STEP);
      const lat = roundCoord(lat0 + iy * GRID_STEP);
      gridPoints++;
      const hits = lookup.hitCodes(lat, lon);
      if (hits.length >= 2) overlapPoints++;
      if (hits.length === 1 && hits[0] === '06' && classify(baseIndex, lon, lat) === '06') yamagata.push([lat, lon]);
    }
  }
  console.log(`grid ${GRID_STEP} deg: ${gridPoints} points, overlaps ${overlapPoints}`);
  if (overlapPoints > 0) fail('prefectures overlap on the check grid');
  if (yamagata.length === 0) fail('no Yamagata check point inside the covered bbox');
  const yp = yamagata[Math.floor(yamagata.length / 2)];
  console.log(
    `Yamagata check point: lat ${yp[0]}, lon ${yp[1]} -> baseline N03 ${classify(baseIndex, yp[1], yp[0])}, simplified ${JSON.stringify(lookup.lookup(yp[0], yp[1]))} (candidates ${yamagata.length})`,
  );

  const stations = readStations(n02Dir).filter((s) => inCovered(s.lon, s.lat));
  let regressed = 0;
  let baseNone = 0;
  const noneList: string[] = [];
  for (const s of stations) {
    // Before and after use the same rule (edge hits and interior hits; only a single hit resolves).
    const before = resolved(classify(baseIndex, s.lon, s.lat));
    const result = lookup.lookup(s.lat, s.lon);
    const after = result.kind === 'prefecture' ? result.code : 'none';
    // The band index must agree with the app's lookup on the simplified data.
    if (resolved(classify(simpIndex, s.lon, s.lat)) !== after) fail(`lookup and band index disagree at ${s.label}`);
    if (before === 'none') {
      baseNone++;
      noneList.push(s.label);
    } else if (before !== after) {
      regressed++;
      console.error(`station regressed: ${s.label} ${before} -> ${after}`);
    }
  }
  console.log(`stations in range: ${stations.length}, unresolved before simplification: ${baseNone}, regressed: ${regressed}`);
  if (noneList.length > 0) console.log(`  unresolved stations: ${noneList.join(', ')}`);
  if (regressed > 0) fail('station classification got worse after simplification');

  if (n02Dir) {
    const pts = sampleRailPoints(n02Dir);
    let otherPref = 0;
    let toNone = 0;
    let fromNone = 0;
    let multi = 0;
    for (const [x, y] of pts) {
      const before = classify(baseIndex, x, y);
      const after = classify(simpIndex, x, y);
      if (after.includes('+')) multi++;
      if (before === after) continue;
      if (after.includes('+')) continue;
      if (before === 'none') fromNone++;
      else if (after === 'none') toNone++;
      else otherPref++;
    }
    console.log(
      `rail samples ${pts.length}: pref->otherPref ${otherPref}, pref->none ${toNone}, none->pref ${fromNone}, multi ${multi}`,
    );
    const got = { otherPref, toNone, fromNone, multi };
    if (JSON.stringify(got) !== JSON.stringify(EXPECTED_N02_20M)) {
      fail(`rail mismatch ${JSON.stringify(got)} differs from expected ${JSON.stringify(EXPECTED_N02_20M)}`);
    }
  } else {
    console.log('MLIT_N02_DIR not set: skipped rail sample comparison');
  }

  // 4. Write.
  fs.mkdirSync(path.dirname(fileURLToPath(OUTPUT_URL)), { recursive: true });
  fs.writeFileSync(OUTPUT_URL, output);
  console.log(`wrote ${fileURLToPath(OUTPUT_URL)}: ${Buffer.byteLength(output)} bytes`);
  for (const pref of reparsed.prefectures) {
    const points = pref.polygons.reduce((s, p) => s + p.reduce((t, r) => t + r.length / 2, 0), 0);
    console.log(`  ${pref.code} ${pref.name}: ${pref.polygons.length} polygons, ${points} points`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
