import { BadRequestException } from '@nestjs/common';
import { notEnoughStockMessage } from '@invento/shared';

/**
 * A movement would take stock below zero. Callers (cancellations, returns,
 * bill edits) catch this type to explain the refusal in their own words.
 */
export class InsufficientStockException extends BadRequestException {
  constructor(productName: string, left: string) {
    super(notEnoughStockMessage(productName, left));
  }
}
