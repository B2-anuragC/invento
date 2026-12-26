import { registerAs } from '@nestjs/config';
import Joi from 'joi';

export const envValidationSchema = Joi.object({
  UPLOAD_STORAGE_PATH: Joi.string().allow('').optional(),
  S3_BUCKET: Joi.string().trim().allow('').optional(),
  S3_REGION: Joi.string().allow('').optional(),
  S3_ENDPOINT: Joi.string().uri({ scheme: ['http', 'https'] }).allow('').optional(),
  S3_PREFIX: Joi.string().allow('').optional(),
  // Bill scanning. Without a key the scan endpoint answers 503 and the rest of the app works as before.
  ANTHROPIC_API_KEY: Joi.string().trim().allow('').optional(),
  ANTHROPIC_MODEL: Joi.string().trim().allow('').optional(),
  BILL_SCAN_PROVIDER: Joi.string().trim().lowercase().valid('anthropic', 'gemini', '').optional(),
  GEMINI_API_KEY: Joi.string().trim().allow('').optional(),
  GEMINI_MODEL: Joi.string().trim().allow('').optional(),
  // Email (Brevo, sent by the server only) for verification and password-reset codes. Without both, codes are printed
  // to the console in development and the email endpoints answer 503 in production.
  BREVO_API_KEY: Joi.string().trim().allow('').optional(),
  BREVO_EMAIL_FROM: Joi.string().trim().allow('').optional(),
  // Full shop backups: the largest .zip a restore accepts (MB, default 500) and where uploads wait (default: OS temp folder).
  BACKUP_IMPORT_MAX_MB: Joi.number().integer().min(1).max(4096).optional(),
  BACKUP_TEMP_PATH: Joi.string().allow('').optional(),
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgresql', 'postgresql+pool'] })
    .required(),
  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_REFRESH_SECRET: Joi.string().min(32).required(),
});

export const appConfig = registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  apiPrefix: 'api',
  docsPath: 'docs',
}));
