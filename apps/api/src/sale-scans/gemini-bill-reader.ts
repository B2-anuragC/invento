// Reads a bill photo with Google Gemini instead of Claude. Gemini's free tier
// makes it a no-cost way to try bill scanning. It returns the same BillReading
// as the Claude reader, so nothing after the reader changes.
import { ApiError, FinishReason, GoogleGenAI } from '@google/genai';
import {
  billRequestText, DEFAULT_GEMINI_MODEL, finderRequestText, GEMINI_FINDER_INSTRUCTIONS, GEMINI_FINDER_SCHEMA, GEMINI_READER_INSTRUCTIONS, GEMINI_RESPONSE_SCHEMA,
  geminiToBillFinding, geminiToBillReading, parseGeminiFinding, parseGeminiReading,
  type BillFinding, type BillReading, type CatalogueEntry,
} from '@invento/shared';
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BillImage } from './bill-reading.js';

export { DEFAULT_GEMINI_MODEL };

@Injectable()
export class GeminiBillReader {
  private readonly logger = new Logger(GeminiBillReader.name);
  private client?: GoogleGenAI;

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
    return Boolean(this.config.get<string>('GEMINI_API_KEY')?.trim());
  }

  private gemini(): GoogleGenAI {
    const apiKey = this.config.get<string>('GEMINI_API_KEY')?.trim();
    if (!apiKey) throw new ServiceUnavailableException('Bill scanning is not set up on this server.');
    this.client ??= new GoogleGenAI({ apiKey, httpOptions: { timeout: 120_000 } });
    return this.client;
  }

  async read(image: BillImage, catalogue: CatalogueEntry[]): Promise<BillReading> {
    const answer = await this.ask(image, billRequestText(image, catalogue), GEMINI_READER_INSTRUCTIONS, GEMINI_RESPONSE_SCHEMA, 16000, 'This bill is too long to read in one photo. Photograph it in parts.');
    return geminiToBillReading(this.parsed(answer, parseGeminiReading), image);
  }

  /** Finds the separate bills on a page, so the person chooses one before anything is read. */
  async find(image: BillImage): Promise<BillFinding> {
    const answer = await this.ask(image, finderRequestText(image), GEMINI_FINDER_INSTRUCTIONS, GEMINI_FINDER_SCHEMA, 2000, 'This page has too many bills to tell apart. Photograph one bill.');
    return geminiToBillFinding(this.parsed(answer, parseGeminiFinding), image);
  }

  private parsed<T>(text: string, parse: (value: unknown) => T): T {
    try {
      return parse(JSON.parse(text));
    } catch (error) {
      this.logger.warn(`Bill reading returned unexpected output: ${(error as Error).message}`);
      throw new UnprocessableEntityException('Could not read the bill. Try a clearer photo.');
    }
  }

  private async ask(image: BillImage, text: string, systemInstruction: string, schema: unknown, maxOutputTokens: number, tooLong: string): Promise<string> {
    const client = this.gemini();
    const model = this.config.get<string>('GEMINI_MODEL')?.trim() || DEFAULT_GEMINI_MODEL;
    let response;
    try {
      response = await client.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') } }, { text }] }],
        config: { systemInstruction, responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens, temperature: 0 },
      });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 429 || error.status >= 500) {
          this.logger.warn(`Bill reading unavailable (${error.status}): ${error.message}`);
          throw new ServiceUnavailableException(
            error.status === 429 ? 'The free bill-reading limit has been reached for now. Try again later.' : 'Bill reading is busy right now. Try again in a minute.',
          );
        }
        if (error.status === 401 || error.status === 403 || /API_KEY_INVALID|API key not valid/i.test(error.message)) {
          this.logger.error(`Bill reading credentials rejected: ${error.message}`);
          throw new ServiceUnavailableException('Bill scanning is not set up correctly on this server.');
        }
        this.logger.error(`Bill reading failed (${error.status}): ${error.message}`);
        throw new ServiceUnavailableException('Could not read the bill. Try again.');
      }
      throw error;
    }

    const finish = response.candidates?.[0]?.finishReason;
    if (finish === FinishReason.MAX_TOKENS) throw new UnprocessableEntityException(tooLong);
    if (response.promptFeedback?.blockReason || (finish && finish !== FinishReason.STOP)) {
      this.logger.warn(`Bill reading stopped: ${response.promptFeedback?.blockReason ?? finish}`);
      throw new UnprocessableEntityException('This photo could not be read as a bill.');
    }
    return response.text ?? '';
  }
}
