import { describe, expect, it, vi } from 'vitest';
import { createAreaLookup } from '../../src/app/bootstrap';
import prefectures from '../../src/data/admin/prefectures.json';

describe('createAreaLookup', () => {
  it('returns undefined without throwing for broken data', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createAreaLookup({})).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toMatch(/東京|神奈川/);
    warn.mockRestore();
  });

  it('returns a lookup for the committed boundary file', () => {
    const lookup = createAreaLookup(prefectures);
    expect(lookup).toBeDefined();
    expect(lookup!.lookup(35.6812, 139.7671)).toMatchObject({ kind: 'prefecture', name: '東京都' });
  });
});
