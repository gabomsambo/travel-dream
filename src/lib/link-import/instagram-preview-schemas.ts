import { z } from 'zod';

/** Instagram's page tags are optional and change without a versioned contract. */
export const InstagramPreviewMetadataSchema = z.object({
  ogTitle: z.string().optional(),
  ogDescription: z.string().optional(),
  ogImage: z.string().optional(),
  ogUrl: z.string().optional(),
  ogType: z.string().optional(),
  twitterTitle: z.string().optional(),
  twitterDescription: z.string().optional(),
  twitterImage: z.string().optional(),
  description: z.string().optional(),
}).passthrough();

export type InstagramPreviewMetadata = z.infer<typeof InstagramPreviewMetadataSchema>;
