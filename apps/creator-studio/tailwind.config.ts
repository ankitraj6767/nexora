import type { Config } from 'tailwindcss';
import { tailwindPreset } from '@nexora/design-tokens/tailwind';

/**
 * The same preset as the public app and the staff console, deliberately.
 *
 * Creator Studio is a third surface of one product (brief §2), so it draws from one visual language.
 * A studio with its own palette drifts, and then a verified badge or a "published" state means one
 * thing here and another on the profile a creator is looking at in the next tab. If a value is
 * missing it belongs in `packages/design-tokens`, not in a one-off class here.
 */
export default {
  presets: [tailwindPreset as unknown as Config],
  content: ['./src/**/*.{ts,tsx}'],
} satisfies Config;
