import { z } from 'zod';

// Video-id input schemas shared by the video server-function files. Kept in
// their own module: they are evaluated at load (`VideoIdSchema.extend`), so
// importing them back through the videos.ts barrel would be a cycle.
export const VideoIdSchema = z.object({
  videoId: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\w-]+$/, 'Invalid video id'),
});

export const VideoIdOnlySchema = z.object({
  videoId: z.string().min(1).max(64),
});
