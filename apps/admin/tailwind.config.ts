import type { Config } from 'tailwindcss';
import { tailwindPreset } from '@nexora/design-tokens/tailwind';

/**
 * The same preset as the public app, deliberately.
 *
 * A staff console with its own palette drifts, and then a severity colour means one thing in the
 * moderation queue and another in the report a user sees. Brief §2 puts branding in one place; that
 * applies to the internal surfaces too.
 */
export default {
  presets: [tailwindPreset as unknown as Config],
  content: ['./src/**/*.{ts,tsx}'],
} satisfies Config;
