// Reads a photographed handwritten sale bill with Claude and returns its lines
// as structured data with pixel boxes. A thin wrapper, so the service can be
// tested with a fake reader.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod/v4';

export const SCAN_UNITS = ['PIECE', 'KG', 'GRAM', 'LITRE', 'MILLILITRE', 'METRE', 'SQUARE_FOOT', 'FOOT', 'PACK', 'BOX', 'DOZEN', 'OTHER'] as const;

export const BillReadingSchema = z.object({
  isSaleBill: z.boolean(),
  lines: z.array(
    z.object({
      text: z.string(),
      name: z.string(),
      quantity: z.number().nullable(),
      unit: z.enum(SCAN_UNITS).nullable(),
      rate: z.number().nullable(),
      amount: z.number().nullable(),
      box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
      readConfidence: z.number(),
      catalogIndex: z.number().int().nullable(),
      catalogConfidence: z.number().nullable(),
    }),
  ),
  written: z.object({ date: z.string().nullable(), customerName: z.string().nullable(), total: z.number().nullable() }),
});
export type BillReading = z.infer<typeof BillReadingSchema>;

export type BillImage = { data: Buffer; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; width: number; height: number };
export type CatalogueEntry = { name: string; unit: string; price: string };

export const DEFAULT_SCAN_MODEL = 'claude-opus-5-5';

// Kept identical across requests so the prompt prefix can be cached.
const SYSTEM = `You read photos of handwritten sale bills (kacchi parchi / counter-book bills) from small Indian shops and extract each sold item.

Bills may be in English, Hindi (Devanagari) or Hinglish, with local names, abbreviations and spelling mistakes (e.g. "chawal" = rice, "chini" = sugar, "tel" = oil, "rce" = rice). Numbers may use Indian digit grouping, "/-" after amounts, "@" before the rate, "x" between quantity and rate.

For every item line on the bill, in order from top to bottom:
- text: the line exactly as written.
- name: the item name, cleaned up, in the script it was written in.
- quantity, unit, rate (price per unit in rupees), amount (line total in rupees) as written; null when absent or unreadable. Do not invent values: if only two of quantity, rate and amount are written, you may compute the third only when the arithmetic is unambiguous.
- unit: one of the given codes. kg/kilo → KG, g/gm → GRAM, l/ltr → LITRE, ml → MILLILITRE, pc/pcs/nos/piece → PIECE, dz/darjan → DOZEN, pkt/packet → PACK, m/mtr → METRE, ft → FOOT, sq ft → SQUARE_FOOT, box/peti → BOX. Null when no unit is written.
- box: the tight bounding box of the whole line in absolute pixels of the image you see, origin at the top left: x, y of the top-left corner, then width and height.
- readConfidence: 0 to 1, how sure you are that you read this line's name and numbers correctly. Be honest: smudged or ambiguous handwriting should score below 0.7.
- catalogIndex: the index of the shop product this item most likely is, from the catalogue in the request, considering translations, local names and abbreviations; null when nothing fits. catalogConfidence: 0 to 1 for that pick, null when catalogIndex is null.

Skip headings, the shop name, column titles, subtotal, discount, tax and grand-total lines; they are not items.
written: the bill date as YYYY-MM-DD if written (else null), the customer name if written (else null), and the grand total written on the bill in rupees (else null).
isSaleBill: false if the photo is not a bill or list of sold items; then return no lines.`;

@Injectable()
export class BillReader {
  private readonly logger = new Logger(BillReader.name);
  private client?: Anthropic;

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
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
    const client = this.anthropic();
    const model = this.config.get<string>('ANTHROPIC_MODEL')?.trim() || DEFAULT_SCAN_MODEL;
    const list = catalogue.length
      ? catalogue.map((entry, index) => `${index} · ${entry.name} · ${entry.unit} · ₹${entry.price}`).join('\n')
      : '(the shop has no products yet)';
    let response;
    try {
      response = await client.beta.messages.parse({
        model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        system: SYSTEM,
        output_config: { effort: 'medium', format: betaZodOutputFormat(BillReadingSchema) },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data.toString('base64') } },
              { type: 'text', text: `Image size: ${image.width} × ${image.height} pixels.\nUnit codes: ${SCAN_UNITS.join(', ')}.\n\nShop catalogue (index · name · unit · selling price):\n${list}\n\nRead this sale bill.` },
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
    if (response.stop_reason === 'max_tokens') throw new UnprocessableEntityException('This bill is too long to read in one photo. Photograph it in parts.');
    if (!response.parsed_output) throw new UnprocessableEntityException('Could not read the bill. Try a clearer photo.');
    return response.parsed_output;
  }
}
