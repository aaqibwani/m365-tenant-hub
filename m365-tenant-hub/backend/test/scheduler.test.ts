import { describe, expect, it } from 'vitest';
import { refreshWait } from '../src/scheduler';

describe('refreshWait', () => {
  it('allows the first refresh, then asks the caller to wait, per key', () => {
    expect(refreshWait('tenant-1:all')).toBe(0);
    expect(refreshWait('tenant-1:all')).toBeGreaterThan(0);
    expect(refreshWait('tenant-2:all')).toBe(0);
  });
});
