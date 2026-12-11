import { z } from 'zod';

/**
 * A post's clip: "stills with motion". Real screenshots of the live site shown one after another with a slow pan or
 * zoom, a caption, a tap mark and an optional spoken line, played by CloudChef's own player
 * (`app/components/showcase/ReelPlayer.tsx`), so nothing of the project runs where it is shown.
 */

const REEL_LIMITS = {
  steps: 12,
  minStepSeconds: 0.8,
  maxStepSeconds: 8,
  totalSeconds: 45,
  captionChars: 120,
  sayChars: 240,
  /** A picture's sides, in pixels: a phone's screen to a large desktop's. */
  minSide: 240,
  maxSide: 3200,
} as const;

/** Words shown or spoken: one line of plain text, nothing that could pass for markup or control characters. */
const plainLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}<>]*$/u, 'Use plain words, on one line.');

const fraction = z.number().min(0).max(1);
/** Where the frame looks: the point at its centre, as fractions of the picture, and how far it is zoomed in. */
const framingSchema = z.strictObject({ x: fraction, y: fraction, zoom: z.number().min(1).max(3) });
export type ReelFraming = z.infer<typeof framingSchema>;

const stepCommon = {
  seconds: z.number().min(REEL_LIMITS.minStepSeconds).max(REEL_LIMITS.maxStepSeconds),
  /** A slow move from one framing to another over the step; none shows the whole picture still. */
  pan: z.strictObject({ from: framingSchema, to: framingSchema }).optional(),
  /** A tap mark where something was pressed, `at` seconds into the step. */
  tap: z.strictObject({ x: fraction, y: fraction, at: z.number().min(0).max(REEL_LIMITS.maxStepSeconds) }).optional(),
  caption: plainLine(REEL_LIMITS.captionChars).optional(),
  /** The line spoken over the step. */
  say: plainLine(REEL_LIMITS.sayChars).optional(),
};

/** A file of a timeline: a picture or a spoken line, by a name the timeline gives it. */
const reelRefSchema = z.string().regex(/^[a-z0-9-]{1,40}\.(?:webp|png|jpeg|mpeg)$/u);

export const reelTimelineSchema = z
  .strictObject({
    version: z.literal(1),
    steps: z
      .array(
        z.strictObject({
          ...stepCommon,
          still: reelRefSchema,
          width: z.number().int().min(REEL_LIMITS.minSide).max(REEL_LIMITS.maxSide),
          height: z.number().int().min(REEL_LIMITS.minSide).max(REEL_LIMITS.maxSide),
          audio: reelRefSchema.optional(),
        }),
      )
      .min(1)
      .max(REEL_LIMITS.steps),
  })
  .refine((timeline) => reelSeconds(timeline) <= REEL_LIMITS.totalSeconds, {
    message: `A clip runs at most ${REEL_LIMITS.totalSeconds} seconds.`,
  })
  .refine((timeline) => timeline.steps.every((step) => !step.tap || step.tap.at <= step.seconds), {
    message: 'A tap mark comes within its step.',
  });
export type ReelTimeline = z.infer<typeof reelTimelineSchema>;
export type ReelStep = ReelTimeline['steps'][number];

export function reelSeconds(timeline: { steps: readonly { seconds: number }[] }): number {
  return timeline.steps.reduce((total, step) => total + step.seconds, 0);
}

/** A clip as a post carries it: its stored timeline's address, its first picture, and how long it runs. */
export type PostReel = {
  url: string;
  poster: { url: string; width: number; height: number };
  seconds: number;
};
