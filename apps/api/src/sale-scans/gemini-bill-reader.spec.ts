import { ConfigService } from '@nestjs/config';
import { BillReader } from './bill-reader.js';
import { GeminiBillReader } from './gemini-bill-reader.js';

describe('BillReader provider', () => {
  const reader = (env: Record<string, string>) => {
    const config = new ConfigService(env);
    return new BillReader(config, new GeminiBillReader(config));
  };

  it('uses Claude when only its key is set, and is off with no key', () => {
    expect(reader({ ANTHROPIC_API_KEY: 'a' })).toMatchObject({ provider: 'anthropic', configured: true });
    expect(reader({})).toMatchObject({ provider: 'anthropic', configured: false });
  });

  it('uses Gemini when only its key is set', () => {
    expect(reader({ GEMINI_API_KEY: 'g' })).toMatchObject({ provider: 'gemini', configured: true });
  });

  it('follows BILL_SCAN_PROVIDER when both keys are set', () => {
    expect(reader({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' }).provider).toBe('anthropic');
    expect(reader({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g', BILL_SCAN_PROVIDER: 'gemini' }).provider).toBe('gemini');
    expect(reader({ ANTHROPIC_API_KEY: 'a', BILL_SCAN_PROVIDER: 'gemini' }).configured).toBe(false);
  });
});
