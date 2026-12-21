/**
 * Zod validators for the Appendix A preference endpoints.
 * PUT body: { category, channels, digest_mode? } with strict objects so
 * unknown categories/channels/fields fail validation instead of being
 * silently stored.
 */
import { z } from 'zod';

export const channelTogglesSchema = z
  .object({
    sms: z.boolean().optional(),
    email: z.boolean().optional(),
    push: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
    in_app: z.boolean().optional(),
  })
  .strict()
  .refine((channels) => Object.keys(channels).length > 0, {
    message: 'at least one channel toggle is required',
  });

export const preferenceUpdateSchema = z
  .object({
    category: z.enum(['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX']),
    channels: channelTogglesSchema,
    digest_mode: z.enum(['immediate', 'hourly', 'daily']).optional(),
  })
  .strict();

export type PreferenceUpdateRequest = z.infer<typeof preferenceUpdateSchema>;

export const userIdSchema = z.string().min(1).max(128);
