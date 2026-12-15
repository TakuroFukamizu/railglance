import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const REQUIRED = [
  '国土数値情報', '国土交通省', 'N02-23', '行政区域', 'N03', '2026年1月1日',
  'CC BY 4.0', '加工',
  'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2023.html',
  'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html',
  'https://creativecommons.org/licenses/by/4.0/',
];

function read(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
}

describe('data attribution', () => {
  it('index.html carries the attribution paragraph', () => {
    const html = read('index.html');
    const m = html.match(/<p class="data-attribution">([\s\S]*?)<\/p>/);
    expect(m).not.toBeNull();
    for (const s of REQUIRED) expect(m![1]).toContain(s);
  });

  it('README has an attribution section', () => {
    const md = read('README.md');
    const idx = md.indexOf('## データの出典');
    expect(idx).toBeGreaterThanOrEqual(0);
    const rest = md.slice(idx + 3);
    const next = rest.search(/\n## /);
    const section = next === -1 ? rest : rest.slice(0, next);
    for (const s of REQUIRED) expect(section).toContain(s);
  });

  it('status-area-row starts hidden', () => {
    const html = read('index.html');
    expect(html).toMatch(/<div id="status-area-row"[^>]*\bhidden\b[^>]*>/);
  });
});
