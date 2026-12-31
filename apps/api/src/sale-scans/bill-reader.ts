// Reads a photographed handwritten sale bill and returns its lines as
// structured data with pixel boxes. Uses Claude, or Google Gemini (free tier)
// when BILL_SCAN_PROVIDER=gemini or only GEMINI_API_KEY is set. A thin
// wrapper, so the service can be tested with a fake reader.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod/v4';
import { billRequestText, BillFindingSchema, BillReadingSchema, finderRequestText, FINDER_SYSTEM, SYSTEM, type BillFinding, type BillImage, type BillReading, type CatalogueEntry } from './bill-reading.js';
import { GeminiBillReader } from './gemini-bill-reader.js';

export * from './bill-reading.js';

export const DEFAULT_SCAN_MODEL = 'claude-opus-5-5';

export type BillScanProvider = 'anthropic' | 'gemini';

@Injectable()
export class BillReader {
  private readonly logger = new Logger(BillReader.name);
  private client?: Anthropic;

  constructor(
    private readonly config: ConfigService,
    private readonly geminiReader: GeminiBillReader,
  ) {}

  /** BILL_SCAN_PROVIDER when set; otherwise Gemini if only its key is set, else Claude. */
  get provider(): BillScanProvider {
    const chosen = this.config.get<string>('BILL_SCAN_PROVIDER')?.trim().toLowerCase();
    if (chosen === 'gemini' || chosen === 'anthropic') return chosen;
    const hasClaude = Boolean(this.config.get<string>('ANTHROPIC_API_KEY')?.trim());
    return !hasClaude && this.geminiReader.configured ? 'gemini' : 'anthropic';
  }

  get configured(): boolean {
    if (this.provider === 'gemini') return this.geminiReader.configured;
    return Boolean(this.config.get<string>('ANTHROPIC_API_KEY')?.trim());
  }

  private anthropic(): Anthropic {
    const apiKey = this.config.get<string>('ANTHROPIC_API_KEY')?.trim();
    if (!apiKey) throw new ServiceUnavailableException('Bill scanning is not set up on this server.');
    // Bills are short; one retry is enough before the person is asked to try again.
    this.client ??= new Anthropic({ apiKey, maxRetries: 1, timeout: 120_000 });
    return this.client;
  }

  async read(image: BillImage, catalogue: CatalogueEntry[]): Promise<BillReading> {
    if (this.provider === 'gemini') return this.geminiReader.read(image, catalogue);
    return this.ask(image, SYSTEM, billRequestText(image, catalogue), BillReadingSchema, 16000, 'This bill is too long to read in one photo. Photograph it in parts.');
  }

  /** Finds the separate bills on a page, so the person chooses one before anything is read. */
  async find(image: BillImage): Promise<BillFinding> {
    if (this.provider === 'gemini') return this.geminiReader.find(image);
    return this.ask(image, FINDER_SYSTEM, finderRequestText(image), BillFindingSchema, 2000, 'This page has too many bills to tell apart. Photograph one bill.');
  }

  private async ask<T>(image: BillImage, system: string, text: string, schema: z.ZodType<T>, maxTokens: number, tooLong: string): Promise<T> {
    const client = this.anthropic();
    const model = this.config.get<string>('ANTHROPIC_MODEL')?.trim() || DEFAULT_SCAN_MODEL;
    let response;
    try {
      response = await client.beta.messages.parse({
        model,
        max_tokens: maxTokens,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        system,
        output_config: { effort: 'medium', format: betaZodOutputFormat(schema) },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data.toString('base64') } },
              { type: 'text', text },
            ],
          },
        ],
      });
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) {
        this.logger.warn(`Bill reading unavailable: ${error.message}`);
        throw new ServiceUnavailableException('Bill reading is busy right now. Try again in a minute.');
      }
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        this.logger.error(`Bill reading credentials rejected: ${error.message}`);
        throw new ServiceUnavailableException('Bill scanning is not set up correctly on this server.');
      }
      if (error instanceof Anthropic.APIError) {
        this.logger.error(`Bill reading failed (${error.status}): ${error.message}`);
        throw new ServiceUnavailableException('Could not read the bill. Try again.');
      }
      throw error;
    }
    if (response.stop_reason === 'refusal') throw new UnprocessableEntityException('This photo could not be read as a bill.');
    if (response.stop_reason === 'max_tokens') throw new UnprocessableEntityException(tooLong);
    if (!response.parsed_output) throw new UnprocessableEntityException('Could not read the bill. Try a clearer photo.');
    return response.parsed_output as T;
  }
}
