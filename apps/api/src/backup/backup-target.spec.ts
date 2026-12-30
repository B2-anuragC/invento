import { describe, expect, it, vi } from 'vitest';

vi.mock('./backup-export.service.js', () => ({
  requireOwner: vi.fn(async (_prisma: unknown, userId: string) => {
    if (userId !== 'owner') throw Object.assign(new Error('Only the shop owner can back up or restore a shop.'), { status: 403 });
    return { role: 'OWNER' };
  }),
}));

const { BackupImportService } = await import('./backup-import.service.js');

function prismaWith(counts: Partial<Record<'product' | 'supplier' | 'sale' | 'purchase' | 'inventoryTransaction' | 'customer' | 'aluminiumFinish', number>>) {
  const model = (name: keyof typeof counts) => ({ count: vi.fn(async () => counts[name] ?? 0) });
  return { product: model('product'), supplier: model('supplier'), sale: model('sale'), purchase: model('purchase'), inventoryTransaction: model('inventoryTransaction'), customer: model('customer'), aluminiumFinish: model('aluminiumFinish') };
}

describe('backup target status', () => {
  it('says a shop with only its walk-in customer is empty', async () => {
    const service = new BackupImportService(prismaWith({}) as never, {} as never, {} as never);
    await expect(service.targetStatus('owner', 'shop')).resolves.toEqual({ empty: true });
  });

  it('counts customers and suppliers, which the dashboard does not', async () => {
    for (const counts of [{ customer: 1 }, { supplier: 2 }, { inventoryTransaction: 1 }, { aluminiumFinish: 1 }]) {
      const service = new BackupImportService(prismaWith(counts) as never, {} as never, {} as never);
      await expect(service.targetStatus('owner', 'shop')).resolves.toEqual({ empty: false });
    }
  });

  it('is for the owner only', async () => {
    const service = new BackupImportService(prismaWith({}) as never, {} as never, {} as never);
    await expect(service.targetStatus('member', 'shop')).rejects.toThrow('Only the shop owner');
  });
});
