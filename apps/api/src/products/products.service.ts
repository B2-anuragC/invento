import { FilesService } from '../files/files.service.js';
import { aluminiumNameKey, cleanAluminiumName, isFinishStock, pieceLengthError, pieceLengthOf, sectionProductError, sellingUnitConversion } from '@invento/shared';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireBusinessPermission } from '../auth/business-access.js';
import { Prisma, ProductStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { storedHsnCode } from '../common/validators/is-hsn-code.js';
import { inTransaction, recordActivity } from '../activity/activity-log.js';
import { changedFields, changedText, PRODUCT_FIELDS, productName } from '../activity/activity-summary.js';
import { type SellingOptionDto, productStatuses } from './dto/product.dto.js';

type ProductInput = {
  images?: { imageOriginal: string; imageThumbnail?: string }[];
  imageThumbnail?: string | null;
  imageOriginal?: string | null;
  gstRate?: string;
  hsnCode?: string;
  name?: string;
  sku?: string;
  barcode?: string;
  category?: string;
  subcategory?: string;
  unit?: string;
  piecesPerUnit?: number;
  sellingOptions?: SellingOptionDto[];
  purchasePrice?: string;
  sellingPrice?: string;
  minimumStock?: string;
  status?: (typeof productStatuses)[number];
  finishId?: string | null;
  section?: string | null;
  pieceLengthFeet?: string;
};

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService, private readonly inventory: InventoryService, private readonly files?: FilesService) {}

  async create(userId: string, businessId: string, input: Required<Pick<ProductInput, 'name' | 'sku' | 'unit' | 'purchasePrice' | 'sellingPrice' | 'minimumStock'>> & Pick<ProductInput, 'barcode' | 'category' | 'subcategory' | 'piecesPerUnit' | 'sellingOptions' | 'gstRate' | 'hsnCode' | 'imageThumbnail' | 'imageOriginal' | 'images' | 'finishId' | 'section' | 'pieceLengthFeet'>, clientId?: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'products.create');
    if (input.section?.trim() && !input.finishId) throw new BadRequestException('Choose the finish of this aluminium section.');
    const images = await this.normalizeImages(businessId, input);
    const piecesPerUnit = this.groupSize(input.unit, input.piecesPerUnit);
    const sellingOptions = this.validateOptions(input.sellingOptions ?? [], input.unit, piecesPerUnit);
    try {
      return await inTransaction(this.prisma, async (tx) => {
        const aluminium = input.finishId ? await this.sectionFields(tx, businessId, null, { finishId: input.finishId, section: input.section, pieceLengthFeet: input.pieceLengthFeet, unit: input.unit, sellingOptions }) : {};
        const created = await tx.product.create({
          data: {
            id: clientId,
            businessId,
            ...images,
            name: input.name.trim(),
            sku: input.sku.trim().toUpperCase(),
            barcode: input.barcode?.trim() || null,
            category: input.category?.trim() || null,
            subcategory: input.subcategory?.trim() || null,
            unit: input.unit,
            piecesPerUnit,
            sellingOptions,
            gstRate: input.gstRate ?? '0',
            hsnCode: storedHsnCode(input.hsnCode) ?? null,
            purchasePrice: input.purchasePrice,
            sellingPrice: input.sellingPrice,
            minimumStock: input.minimumStock,
            ...aluminium,
          },
        });
        await recordActivity(tx, () => ({ businessId, actorId: userId, action: 'PRODUCT_CREATED', entityType: 'product', entityId: created.id, summary: productName(created) }));
        return created;
      });
    } catch (error) {
      this.throwIfUniqueViolation(error);
      throw error;
    }
  }

  async list(userId: string, businessId: string, query: { search?: string; status?: (typeof productStatuses)[number]; category?: string }) {
    const membership = await requireBusinessPermission(this.prisma, userId, businessId, 'products.view');
    const search = query.search?.trim();
    const products = await this.prisma.product.findMany({
      where: {
        businessId,
        status: query.status ? this.toStatus(query.status) : ProductStatus.ACTIVE,
        ...(query.category ? { category: query.category } : {}),
        ...(search
          ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { sku: { contains: search.toUpperCase(), mode: 'insensitive' } }, { barcode: { contains: search, mode: 'insensitive' } }, { category: { contains: search, mode: 'insensitive' } }] }
          : {}),
      },
      orderBy: { name: 'asc' },
      // Only whether a stock record exists: sales and purchases need one, and pickers say so.
      include: { inventory: { select: { id: true } } },
    });
    return this.applyPurchasePriceVisibility(businessId, membership, products.map(({ imageOriginal: _original, images: _images, inventory, ...product }) => ({ ...product, stockSetUp: !!inventory })));
  }

  async search(userId: string, businessId: string, query: { search?: string; status?: (typeof productStatuses)[number] }) {
    return this.list(userId, businessId, query);
  }

  async categories(userId: string, businessId: string) {
    await requireBusinessPermission(this.prisma, userId, businessId, 'products.view');
    const products = await this.prisma.product.findMany({
      where: { businessId, status: ProductStatus.ACTIVE, category: { not: null } },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    });
    return products.flatMap(({ category }) => category ? [category] : []);
  }

  async get(userId: string, businessId: string, productId: string) {
    const membership = await requireBusinessPermission(this.prisma, userId, businessId, 'products.view');
    const product = await this.prisma.product.findFirst({ where: { id: productId, businessId } });
    if (!product) throw new NotFoundException('Product not found.');
    return (await this.applyPurchasePriceVisibility(businessId, membership, [product]))[0];
  }

  async update(userId: string, businessId: string, productId: string, input: ProductInput) {
    const membership = await requireBusinessPermission(this.prisma, userId, businessId, 'products.update');
    if (input.status === 'INACTIVE') await requireBusinessPermission(this.prisma, userId, businessId, 'products.delete');
    const images = await this.normalizeImages(businessId, input);
    const product = await this.requireProduct(businessId, productId);
    if (input.section?.trim() && !(input.finishId === undefined ? product.finishId : input.finishId)) throw new BadRequestException('Choose the finish of this aluminium section.');
    if (isFinishStock(product)) this.assertFinishStockInput(product, input);
    const unit = input.unit ?? product.unit;
    const piecesPerUnit = this.groupSize(unit, input.piecesPerUnit ?? (unit === product.unit ? product.piecesPerUnit ?? undefined : undefined));
    if (unit !== product.unit || piecesPerUnit !== product.piecesPerUnit) {
      const inventory = await this.prisma.inventory.findUnique({ where: { productId } });
      const history = await this.prisma.inventoryTransaction.count({ where: { productId } });
      if (inventory || history) throw new ConflictException('Stock unit and pieces per unit cannot change after opening stock. Create a separate product for a different package size.');
    }
    const sellingOptions = input.sellingOptions === undefined ? undefined : this.validateOptions(input.sellingOptions, unit, piecesPerUnit);
    try {
      const updated = await inTransaction(this.prisma, async (tx) => {
        const finishId = input.finishId === undefined ? product.finishId : input.finishId || null;
        const aluminium = isFinishStock(product)
          ? { sellingPrice: undefined, section: undefined, pieceLengthFeet: undefined, status: undefined }
          : finishId
          ? await this.sectionFields(tx, businessId, productId, { finishId, section: input.section === undefined ? product.section : input.section, pieceLengthFeet: input.pieceLengthFeet ?? product.pieceLengthFeet?.toString(), unit, sellingOptions: sellingOptions ?? (product.sellingOptions as unknown[] | null) })
          : product.finishId || input.finishId !== undefined || input.section !== undefined || input.pieceLengthFeet !== undefined
            ? { finishId: null, section: null, pieceLengthFeet: null }
            : {};
        const after = await tx.product.update({
          where: { id: productId },
          data: {
            ...input,
            ...images,
            revision: { increment: 1 },
            sellingOptions,
            piecesPerUnit,
            name: input.name?.trim(),
            sku: input.sku?.trim().toUpperCase(),
            barcode: input.barcode === undefined ? undefined : input.barcode.trim() || null,
            category: input.category === undefined ? undefined : input.category.trim() || null,
            subcategory: input.subcategory === undefined ? undefined : input.subcategory.trim() || null,
            hsnCode: storedHsnCode(input.hsnCode),
            purchasePrice: input.purchasePrice,
            sellingPrice: input.sellingPrice,
            minimumStock: input.minimumStock,
            status: input.status ? this.toStatus(input.status) : undefined,
            usesFinishRate: isFinishStock(product),
            ...aluminium,
          },
        });
        await recordActivity(tx, () => {
          const changed = changedFields(product, after, PRODUCT_FIELDS);
          const deactivated = product.status === ProductStatus.ACTIVE && after.status === ProductStatus.INACTIVE;
          // An edit that changes nothing is not an action worth a line.
          return changed.length ? { businessId, actorId: userId, action: deactivated ? 'PRODUCT_DEACTIVATED' : 'PRODUCT_UPDATED', entityType: 'product', entityId: productId, summary: deactivated ? productName(after) : `${productName(after)} · ${changedText(changed)}` } : null;
        });
        return after;
      });
      return (await this.applyPurchasePriceVisibility(businessId, membership, [updated]))[0];
    } catch (error) {
      this.throwIfUniqueViolation(error);
      throw error;
    }
  }

  async deactivate(userId: string, businessId: string, productId: string) {
    const membership = await requireBusinessPermission(this.prisma, userId, businessId, 'products.delete');
    const product = await this.requireProduct(businessId, productId);
    const updated = await inTransaction(this.prisma, async (tx) => {
      const after = await tx.product.update({ where: { id: productId }, data: { revision: { increment: 1 }, status: ProductStatus.INACTIVE } });
      await recordActivity(tx, () => (product.status !== ProductStatus.INACTIVE ? { businessId, actorId: userId, action: 'PRODUCT_DEACTIVATED', entityType: 'product', entityId: productId, summary: productName(after) } : null));
      return after;
    });
    return (await this.applyPurchasePriceVisibility(businessId, membership, [updated]))[0];
  }

  async stock(userId: string, businessId: string, productId: string) {
    return this.inventory.get(userId, businessId, productId);
  }

  async transactions(userId: string, businessId: string, productId: string) {
    return this.inventory.history(userId, businessId, productId);
  }

  private async normalizeImages(businessId: string, input: Pick<ProductInput, 'imageThumbnail' | 'imageOriginal' | 'images'>) {
    if (input.images !== undefined) {
      if (!Array.isArray(input.images) || input.images.length > 6) throw new BadRequestException('Use at most six product photos.');
      if (input.images.length && !this.files) throw new BadRequestException('Upload product photos before saving.');
      const images: { imageOriginal: string; imageThumbnail: string }[] = [];
      for (const image of input.images) {
        if (!image?.imageOriginal || !/^\/files\/[a-f0-9]{64}\/original$/.test(image.imageOriginal)) throw new BadRequestException('Provide an uploaded product image.');
        if (images.some((existing) => existing.imageOriginal === image.imageOriginal)) throw new BadRequestException('Product photos must be unique.');
        const file = await this.files!.image(businessId, image.imageOriginal, 'product');
        images.push({ imageOriginal: file.url, imageThumbnail: file.thumbnailUrl });
      }
      return { images, imageOriginal: images[0]?.imageOriginal ?? null, imageThumbnail: images[0]?.imageThumbnail ?? null };
    }
    if (input.imageThumbnail === undefined && input.imageOriginal === undefined) return {};
    if (input.imageThumbnail === null && input.imageOriginal === null) return { images: [], imageThumbnail: null, imageOriginal: null };
    if (!input.imageOriginal || !this.files) throw new BadRequestException('Provide an uploaded product image or remove both versions.');
    const file = await this.files.image(businessId, input.imageOriginal, 'product');
    return { images: [{ imageOriginal: file.url, imageThumbnail: file.thumbnailUrl }], imageOriginal: file.url, imageThumbnail: file.thumbnailUrl };
  }

  private validateOptions(options: SellingOptionDto[], unit: string, size: number | null): Prisma.InputJsonArray {
    const ids = new Set<string>();
    if (options.length > 20) throw new BadRequestException('Use at most 20 selling options.');
    return options.map((option) => {
      if (ids.has(option.id)) throw new BadRequestException('Selling option identifiers must be unique.');
      ids.add(option.id);
      const conversion = sellingUnitConversion(unit, size, option.unit, option.piecesPerUnit);
      if (!conversion) throw new BadRequestException('Choose a compatible selling unit and configure pieces per box or pack.');
      if (option.piecesPerUnit !== undefined && !['BOX', 'PACK'].includes(option.unit)) throw new BadRequestException('Only box and pack options need pieces per unit.');
      const quantity = new Prisma.Decimal(option.quantity);
      const price = new Prisma.Decimal(option.sellingPrice);
      if (!quantity.isFinite() || quantity.lte(0) || !price.isFinite() || price.lte(0)) throw new BadRequestException('Selling option quantity and price must be positive.');
      const converted = (conversion.perOption ? new Prisma.Decimal(1) : quantity).times(conversion.numerator).div(conversion.denominator);
      const pieces = converted.times(conversion.unit === 'PIECE' ? 1 : size ?? 1);
      if (converted.decimalPlaces() > 3) throw new BadRequestException('This option needs more than three decimal places in the stock unit. Use a larger quantity.');
      if ((size || unit === 'PIECE' || unit === 'DOZEN') && !pieces.isInteger()) throw new BadRequestException('Selling options must represent whole pieces.');
      return { id: option.id, name: option.name.trim(), unit: option.unit, quantity: quantity.toString(), sellingPrice: price.toFixed(2), ...(option.piecesPerUnit !== undefined ? { piecesPerUnit: option.piecesPerUnit } : {}) };
    });
  }

  private groupSize(unit: string, size?: number): number | null {
    if (unit === 'DOZEN') {
      if (size !== undefined && size !== 12) throw new BadRequestException('A dozen contains 12 pieces.');
      return 12;
    }
    if (size !== undefined && (!['BOX', 'PACK'].includes(unit) || !Number.isInteger(size) || size < 1 || size > 100000)) throw new BadRequestException('Pieces per unit must be a whole number from 1 to 100000 for boxes or packs.');
    return size ?? null;
  }

  /** A finish's own KG product follows its finish: here only its cost, GST, HSN, low-stock level, SKU and photos change. */
  private assertFinishStockInput(product: { name: string; finishId: string | null; unit: string }, input: ProductInput) {
    const changed = (input.finishId !== undefined && (input.finishId || null) !== product.finishId) || !!input.section?.trim() || (input.unit !== undefined && input.unit !== product.unit) || !!input.sellingOptions?.length || input.status === 'INACTIVE' || (input.name !== undefined && input.name.trim() !== product.name);
    if (changed) throw new ConflictException(`${product.name} holds the weighed stock of this finish. Change the finish's name, rate or status on the Aluminium screen.`);
  }

  /** The aluminium columns of a section, checked. Its weight, rate and GST belong to the finish, so it has no price of its own. */
  private async sectionFields(tx: Prisma.TransactionClient, businessId: string, productId: string | null, input: { finishId: string; section?: string | null; pieceLengthFeet?: string; unit: string; sellingOptions?: readonly unknown[] | null }) {
    const problem = sectionProductError(input) || pieceLengthError(input.pieceLengthFeet ?? '');
    if (problem) throw new BadRequestException(problem);
    const [finish] = await tx.$queryRaw<{ name: string }[]>(
      Prisma.sql`SELECT name FROM "aluminium_finishes" WHERE id = ${input.finishId} AND "businessId" = ${businessId} FOR SHARE`,
    );
    if (!finish) throw new NotFoundException('Finish not found. Reload the finishes and choose one.');
    const section = cleanAluminiumName(input.section!);
    const others = await tx.product.findMany({ where: { businessId, finishId: input.finishId, section: { not: null }, ...(productId ? { id: { not: productId } } : {}) }, select: { section: true, status: true } });
    const same = others.find((other) => aluminiumNameKey(other.section ?? '') === aluminiumNameKey(section));
    if (same) throw new ConflictException(`${section} in ${finish.name} already exists${same.status === ProductStatus.INACTIVE ? ', but it is inactive. Reactivate it instead' : ''}.`);
    return { finishId: input.finishId, section, pieceLengthFeet: pieceLengthOf(input.pieceLengthFeet), usesFinishRate: false };
  }

  private async requireProduct(businessId: string, productId: string) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, businessId } });
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }



  private async applyPurchasePriceVisibility<T extends { purchasePrice: unknown }>(
    businessId: string,
    membership: { role: string; permissions?: readonly string[] },
    products: T[],
  ): Promise<(Omit<T, 'purchasePrice'> & { purchasePrice?: T['purchasePrice'] })[]> {
    if (membership.permissions?.includes('pricing.view')) return products;
    return products.map(({ purchasePrice: _purchasePrice, ...product }) => product);
  }

  private toStatus(status: (typeof productStatuses)[number]) {
    return status === 'ACTIVE' ? ProductStatus.ACTIVE : ProductStatus.INACTIVE;
  }

  private throwIfUniqueViolation(error: unknown): void {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      if (String((error.meta as { target?: unknown } | undefined)?.target ?? '').includes('finishId')) throw new ConflictException('This section already exists in this finish.');
      throw new ConflictException('A product with this SKU or barcode already exists in this business.');
    }
  }
}
