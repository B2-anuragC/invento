import { describe, expect, it } from 'vitest';
import { BACKUP_TABLES, backupFileName, backupSummary } from './shop-backup.js';

describe('shop backup format', () => {
  it('names the file after the shop and the day', () => {
    expect(backupFileName('asha-stores', new Date('2026-12-26T10:00:00Z'))).toBe('invento-asha-stores-2026-12-26.zip');
    expect(backupFileName('../../x', new Date('2026-01-02T00:00:00Z'))).toBe('invento-x-2026-01-02.zip');
    expect(backupFileName('', new Date('2026-01-02T00:00:00Z'))).toBe('invento-shop-2026-01-02.zip');
  });

  it('summarises counts, adding both kinds of returns', () => {
    const counts = { ...Object.fromEntries(BACKUP_TABLES.map((t) => [t, 1])), files: 3, saleReturns: 2, purchaseReturns: 1 } as never;
    const summary = backupSummary(counts);
    expect(summary.find((s) => s.label === 'Returns')?.count).toBe(3);
    expect(summary.find((s) => s.label === 'Images & files')?.count).toBe(3);
  });
});
