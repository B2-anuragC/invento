import { requireBusinessPermission } from '../auth/business-access.js';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InventoryTransactionType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { stockSummary } from '../activity/activity-summary.js';
import { adjustmentTypes } from './dto/inventory.dto.js';
import { isInflowTransaction } from './inventory.movement-types.js';
import { InsufficientStockException } from './inventory.errors.js';
import { isAluminiumSection, noOpeningStockMessage, noPieceCountMessage, NOT_A_SECTION_MESSAGE, PIECE_COUNT_MAX } from '@invento/shared';

export interface ApplyMovementInput {
  businessId: string;
  productId: string;
  type: InventoryTransactionType;
  /** Unsigned magnitude of the movement. Direction is derived from `type`. */
  quantity: Prisma.Decimal | string;
  unit?: string;
  note?: string;
  userId: string;
  /** Stock (in the product's unit, or in pieces when `unit` is PIECE) the caller worked the movement out from; refused when it has changed since. */
  expectedQuantity?: Prisma.Decimal | string;
  /**
   * Aluminium sections: pieces (lengths) put in, or taken out when negative.
   * Signed on its own because a bill edit can raise the kg and lower the
   * pieces. The quantity may be 0 when only pieces change. Left out when the
   * pieces were not recorded (older app versions): stock pieces then stay.
   */
  pieceDelta?: number | null;
  /** Pieces the caller worked a count out from; refused when they have changed since. */
  expectedPieceCount?: number;
  /** For an adjustment sent from a phone: a repeat of the same request is not applied twice. */
  requestId?: string;
}

export interface OpeningStockInput {
  businessId: string;
  productId: string;
  quantity: Prisma.Decimal | string;
  /** Aluminium sections: pieces (lengths) in the opening stock. */
  pieceCount?: number;
  note?: string;
  userId: string;
}

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async openingStock(userId: string, businessId: string, input: { productId: string; quantity: string; pieceCount?: number; note?: string }) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.adjust');
    await this.requireProduct(businessId, input.productId);

    return this.recordOpeningStock({ businessId, productId: input.productId, quantity: input.quantity, pieceCount: input.pieceCount, note: input.note, userId });
  }

  async adjust(userId: string, businessId: string, input: { productId: string; type: (typeof adjustmentTypes)[number]; quantity: string; unit?: 'PIECE'; note?: string; expectedQuantity?: string; pieceDelta?: number; expectedPieceCount?: number; requestId?: string }) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.adjust');
    const product = await this.requireProduct(businessId, input.productId);
    // A retry after a lost response returns the adjustment already made instead of making it again.
    const previous = async () => {
      if (!input.requestId) return null;
      const row = await this.prisma.inventoryTransaction.findUnique({ where: { businessId_requestId: { businessId, requestId: input.requestId } } });
      if (row && row.productId !== input.productId) throw new ConflictException('This request was already used for another product.');
      return row ? this.display(row, product.piecesPerUnit) : null;
    };
    const done = await previous();
    if (done) return done;

    const type = InventoryTransactionType[input.type];
    const delta = new Prisma.Decimal(input.quantity);
    if (input.pieceDelta !== undefined && !isAluminiumSection(product)) throw new BadRequestException(NOT_A_SECTION_MESSAGE);
    if (delta.lessThan(0) || (delta.isZero() && input.pieceDelta === undefined)) throw new BadRequestException('Adjustment quantity must be greater than zero.');

    try {
      return await inTransaction(this.prisma, async (tx) => {
        const movement = await this.applyMovement({ businessId, productId: input.productId, type, quantity: delta, unit: input.unit, note: input.note, userId, expectedQuantity: input.expectedQuantity, pieceDelta: input.pieceDelta, expectedPieceCount: input.expectedPieceCount, requestId: input.requestId }, tx);
        // In the product's own unit (boxes, not pieces), as the stock screen shows it.
        await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'STOCK_ADJUSTED', entityType: 'stock', entityId: input.productId, summary: stockSummary(product, type, movement.quantity, movement.balanceAfter.minus(movement.quantity), movement.balanceAfter, movement.pieceCount) }));
        return movement;
      });
    } catch (error) {
      // The same request arriving twice at once: the second waits on the stock row lock, then hits the unique key.
      if (input.requestId && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await previous();
        if (raced) return raced;
      }
      throw error;
    }
  }

  async list(userId: string, businessId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.view');
    const rows = await this.prisma.inventory.findMany({
      where: { businessId },
      include: { product: { select: { id: true, name: true, sku: true, unit: true, piecesPerUnit: true, status: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((row) => this.display(row, row.product.piecesPerUnit));
  }

  async get(userId: string, businessId: string, productId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.view');
    const product = await this.requireProduct(businessId, productId);
    const inventory = await this.prisma.inventory.findUnique({ where: { productId } });
    return inventory ? this.display(inventory, product.piecesPerUnit) : { businessId, productId, quantity: new Prisma.Decimal(0), createdAt: null, updatedAt: null };
  }

  async history(userId: string, businessId: string, productId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.view');
    const product = await this.requireProduct(businessId, productId);
    const rows = await this.prisma.inventoryTransaction.findMany({
      where: { businessId, productId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => this.display(row, product.piecesPerUnit));
  }

  async activity(userId: string, businessId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'inventory.view');
    const rows = await this.prisma.inventoryTransaction.findMany({
      where: { businessId },
      include: { product: { select: { id: true, name: true, sku: true, unit: true, piecesPerUnit: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((row) => this.display(row, row.product.piecesPerUnit));
  }

  /**
   * Records the opening stock for a product. This is the Inventory Engine's
   * single entry point for opening-stock creation and is safe to call from
   * other business flows that already hold a transaction client.
   *
   * Business ownership/authorization must be checked by the caller before
   * invoking this method directly (the public `openingStock()` wrapper does
   * this for HTTP callers).
   *
   * When `tx` is omitted, a new transaction is started (preserving today's
   * standalone behavior). When `tx` is provided, the write joins the
   * caller's existing transaction and no nested `$transaction` is started.
   */
  async recordOpeningStock(input: OpeningStockInput, tx?: Prisma.TransactionClient) {
    const product = await this.requireProduct(input.businessId, input.productId, tx);
    const quantity = this.storageQuantity(input.quantity, product, undefined, true);
    if (input.pieceCount !== undefined && !isAluminiumSection(product)) throw new BadRequestException(NOT_A_SECTION_MESSAGE);
    const pieceCount = input.pieceCount ?? null;

    const run = async (client: Prisma.TransactionClient) => {
      const inventory = await client.inventory.create({
        data: {
          businessId: input.businessId,
          productId: input.productId,
          quantity,
          pieceCount,
        },
      });
      await client.inventoryTransaction.create({
        data: {
          businessId: input.businessId,
          productId: input.productId,
          type: InventoryTransactionType.OPENING_STOCK,
          quantity,
          balanceAfter: quantity,
          pieceCount,
          pieceBalanceAfter: pieceCount,
          note: input.note,
          createdByUserId: input.userId,
        },
      });
      const shown = this.display(inventory, product.piecesPerUnit);
      // Here rather than in openingStock(), so stock synced from a phone is logged too.
      await recordActivity(client, () => ({ businessId: input.businessId, actorId: input.userId, action: 'STOCK_OPENING', entityType: 'stock', entityId: input.productId, summary: stockSummary(product, InventoryTransactionType.OPENING_STOCK, shown.quantity, null, shown.quantity, pieceCount) }));
      return shown;
    };

    try {
      return tx ? await run(tx) : await this.prisma.$transaction((client) => run(client));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('Opening stock has already been recorded for this product.');
      }
      throw error;
    }
  }

  /**
   * Applies a signed stock movement atomically: locks the inventory row,
   * computes the new balance, rejects if it would go negative, then writes
   * the immutable ledger entry and the updated projection together.
   *
   * This is the Inventory Engine's single entry point for stock mutations.
   * Purchase/Sale flows must call this method instead of reimplementing
   * stock calculations, negative-stock validation, ledger creation, or row
   * locking.
   *
   * Business ownership/authorization must be checked by the caller before
   * invoking this method directly (the public `adjust()` wrapper does this
   * for HTTP callers).
   *
   * When `tx` is omitted, a new transaction is started (preserving today's
   * standalone behavior). When `tx` is provided (e.g. by PurchaseService or
   * SaleService composing a Purchase/Sale + items + inventory movement into
   * one atomic commit), the row lock, balance check, and writes all join the
   * caller's existing transaction and no nested `$transaction` is started.
   */
  async applyMovement(input: ApplyMovementInput, tx?: Prisma.TransactionClient) {
    const pieceDelta = input.pieceDelta ?? null;
    if (pieceDelta !== null && (!Number.isInteger(pieceDelta) || Math.abs(pieceDelta) > PIECE_COUNT_MAX)) throw new BadRequestException('Pieces must be a whole number.');
    // Only pieces may move, e.g. when they were counted or corrected on a bill.
    const allowZero = pieceDelta !== null;
    this.validateQuantity(input.quantity, allowZero);
    // Read on the caller's transaction: a second connection here let several bills saved at once wait for each other until they all failed.
    const product = await this.requireProduct(input.businessId, input.productId, tx);
    const magnitude = this.storageQuantity(input.quantity, product, input.unit, allowZero);

    const run = async (client: Prisma.TransactionClient) => {
      const locked = await client.$queryRaw<{ id: string; quantity: Prisma.Decimal; pieceCount: number | null }[]>(
        Prisma.sql`SELECT "id", "quantity", "pieceCount" FROM "inventories" WHERE "productId" = ${input.productId} FOR UPDATE`,
      );
      if (!locked[0]) {
        throw new BadRequestException(noOpeningStockMessage(product.name));
      }
      const current = new Prisma.Decimal(locked[0].quantity);
      if (input.expectedQuantity !== undefined) {
        // A stock count records the difference from the stock the person saw; a sale in between would make it wrong.
        // In pieces when the movement is in pieces, so a grouped stock such as 23 pieces (1.91666… dozen) compares exactly.
        const inPieces = input.unit === 'PIECE' && !!product.piecesPerUnit;
        const shown = inPieces ? current : current.div(product.piecesPerUnit ?? 1);
        if (!shown.equals(new Prisma.Decimal(input.expectedQuantity))) {
          throw new ConflictException(`Stock changed while you were counting: it is now ${shown.toString()}${inPieces ? (shown.equals(1) ? ' piece' : ' pieces') : ''}. Check the count and try again.`);
        }
      }

      const pieces = locked[0].pieceCount ?? null;
      if (input.expectedPieceCount !== undefined && (pieces ?? 0) !== input.expectedPieceCount) {
        throw new ConflictException(`Stock changed while you were counting: it is now ${pieces ?? 0} pieces. Check the count and try again.`);
      }

      const signedDelta = isInflowTransaction(input.type) ? magnitude : magnitude.negated();
      const balanceAfter = current.plus(signedDelta);
      if (balanceAfter.lessThan(0)) {
        // Grouped stock is kept in pieces: say what is left in pieces, never "1.916666… dozen".
        const left = product.piecesPerUnit ? `${current.toString()} ${current.equals(1) ? 'piece' : 'pieces'}` : current.toString();
        throw new InsufficientStockException(product.name, left);
      }
      this.validateQuantity(balanceAfter, true, true);
      if (balanceAfter.div(product.piecesPerUnit ?? 1).gt('999999999.999')) throw new BadRequestException('Inventory balance exceeds the supported stock quantity.');

      const pieceBalanceAfter = pieceDelta === null ? pieces : (pieces ?? 0) + pieceDelta;
      if (pieceDelta !== null && pieceBalanceAfter! < 0) {
        if (pieces === null) throw new BadRequestException(noPieceCountMessage(product.name));
        throw new InsufficientStockException(product.name, `${pieces} ${pieces === 1 ? 'piece' : 'pieces'}`);
      }
      if ((pieceBalanceAfter ?? 0) > PIECE_COUNT_MAX) throw new BadRequestException('The pieces in stock exceed the supported number.');

      await client.inventory.update({ where: { id: locked[0].id }, data: { quantity: balanceAfter, ...(pieceDelta === null ? {} : { pieceCount: pieceBalanceAfter }) } });
      const movement = await client.inventoryTransaction.create({
        data: {
          businessId: input.businessId,
          productId: input.productId,
          type: input.type,
          quantity: signedDelta,
          balanceAfter,
          ...(pieceDelta === null ? {} : { pieceCount: pieceDelta, pieceBalanceAfter }),
          note: input.note,
          requestId: input.requestId,
          createdByUserId: input.userId,
        },
      });
      return this.display(movement, product.piecesPerUnit);
    };

    return tx ? run(tx) : this.prisma.$transaction((client) => run(client));
  }

  private display<T extends { quantity: Prisma.Decimal; balanceAfter?: Prisma.Decimal }>(row: T, size?: number | null): T {
    if (!size) return row;
    return { ...row, quantity: row.quantity.div(size), ...(row.balanceAfter !== undefined ? { balanceAfter: row.balanceAfter.div(size) } : {}) };
  }

  private storageQuantity(value: Prisma.Decimal | string, product: { unit: string; piecesPerUnit?: number | null }, unit?: string, allowZero = false) {
    if (unit !== undefined && unit !== product.unit && !(unit === 'PIECE' && product.piecesPerUnit)) throw new BadRequestException('Unsupported inventory movement unit for this product.');
    const quantity = this.validateQuantity(value, allowZero);
    const converted = unit === 'PIECE' && product.piecesPerUnit ? quantity : quantity.times(product.piecesPerUnit ?? 1);
    if (product.piecesPerUnit && !converted.isInteger()) throw new BadRequestException('Grouped stock must represent a whole number of pieces.');
    return this.validateQuantity(converted, allowZero, true);
  }

  private validateQuantity(value: Prisma.Decimal | string, allowZero = false, internal = false) {
    let quantity: Prisma.Decimal;
    try {
      quantity = new Prisma.Decimal(value);
    } catch {
      throw new BadRequestException('Invalid inventory quantity.');
    }
    if (!quantity.isFinite() || quantity.lessThan(0) || (!allowZero && quantity.isZero()) || quantity.decimalPlaces() > 3 || quantity.greaterThan(internal ? '999999999999999.999' : '999999999.999')) {
      throw new BadRequestException('Inventory quantity must be finite, within range, and positive (zero is allowed for opening stock).');
    }
    return quantity;
  }

  private async requireProduct(businessId: string, productId: string, client: Prisma.TransactionClient = this.prisma) {
    const product = await client.product.findFirst({ where: { id: productId, businessId } });
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }


}
