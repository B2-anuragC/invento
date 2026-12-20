// Reads a bill photo with Google Gemini instead of Claude. Gemini's free tier
// makes it a no-cost way to try bill scanning. It returns the same BillReading
// as the Claude reader, so nothing after the reader changes.
import { ApiError, FinishReason, GoogleGenAI } from '@google/genai';
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod/v4';
import { billRequestText, SCAN_UNITS, SYSTEM, type BillImage, type BillReading, type CatalogueEntry } from './bill-reading.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

// Gemini is trained to give boxes as [ymin, xmin, ymax, xmax] on a 0–1000
// scale, and is more accurate that way than in pixels; they are converted to
// pixels below. Everything else matches BillReadingSchema.
const GeminiLineSchema = z.object({
  text: z.string(),
  name: z.string(),
  quantity: z.number().nullable(),
  unit: z.enum(SCAN_UNITS).nullable(),
  rate: z.number().nullable(),
  amount: z.number().nullable(),
  box_2d: z.array(z.number()).length(4),
  readConfidence: z.number(),
  catalogIndex: z.number().int().nullable(),
  catalogConfidence: z.number().nullable(),
});
export const GeminiReadingSchema = z.object({
  isSaleBill: z.boolean(),
  lines: z.array(GeminiLineSchema),
  written: z.object({ date: z.string().nullable(), customerName: z.string().nullable(), total: z.number().nullable() }),
});
export type GeminiReading = z.infer<typeof GeminiReadingSchema>;

// Gemini takes plain JSON Schema; the $schema marker zod adds is left out.
const { $schema: _dialect, ...GEMINI_RESPONSE_SCHEMA } = z.toJSONSchema(GeminiReadingSchema);

const GEMINI_SYSTEM = SYSTEM.replace(
  /- box: [^\n]*\n/,
  '- box_2d: the tight bounding box of the whole line as [ymin, xmin, ymax, xmax], each scaled 0 to 1000 relative to the image height (y) and width (x).\n',
);

/** Converts Gemini's 0–1000 [ymin, xmin, ymax, xmax] boxes to pixel boxes of the image it saw. */
export function toBillReading(reading: GeminiReading, image: { width: number; height: number }): BillReading {
  const clamp = (value: number) => Math.min(1000, Math.max(0, value));
  return {
    isSaleBill: reading.isSaleBill,
    written: reading.written,
    lines: reading.lines.map(({ box_2d, ...line }) => {
      const [y0, x0, y1, x1] = box_2d.map(clamp);
      const top = Math.min(y0, y1);
      const left = Math.min(x0, x1);
      return {
        ...line,
        box: {
          x: (left / 1000) * image.width,
          y: (top / 1000) * image.height,
          width: (Math.abs(x1 - x0) / 1000) * image.width,
          height: (Math.abs(y1 - y0) / 1000) * image.height,
        },
      };
    }),
  };
}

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
    const client = this.gemini();
    const model = this.config.get<string>('GEMINI_MODEL')?.trim() || DEFAULT_GEMINI_MODEL;
    let response;
    try {
      response = await client.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') } },
              { text: billRequestText(image, catalogue) },
            ],
          },
        ],
        config: {
          systemInstruction: GEMINI_SYSTEM,
          responseMimeType: 'application/json',
          responseJsonSchema: GEMINI_RESPONSE_SCHEMA,
          maxOutputTokens: 16000,
          temperature: 0,
        },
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
    if (finish === FinishReason.MAX_TOKENS) throw new UnprocessableEntityException('This bill is too long to read in one photo. Photograph it in parts.');
    if (response.promptFeedback?.blockReason || (finish && finish !== FinishReason.STOP)) {
      this.logger.warn(`Bill reading stopped: ${response.promptFeedback?.blockReason ?? finish}`);
      throw new UnprocessableEntityException('This photo could not be read as a bill.');
    }
    let parsed: GeminiReading;
    try {
      parsed = GeminiReadingSchema.parse(JSON.parse(response.text ?? ''));
    } catch (error) {
      this.logger.warn(`Bill reading returned unexpected output: ${(error as Error).message}`);
      throw new UnprocessableEntityException('Could not read the bill. Try a clearer photo.');
    }
    return toBillReading(parsed, image);
  }
}
