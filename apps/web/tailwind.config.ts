import type { Config } from 'tailwindcss';
import { tailwindPreset } from '@nexora/design-tokens/tailwind';

/**
 * The preset replaces Tailwind's default theme rather than extending it, so `bg-red-500` and
 * `p-7` do not exist here. That is intentional — see the note in the preset itself. If a value
 * is missing, it belongs in `packages/design-tokens`, not in a one-off class.
 */
export default {
  presets: [tailwindPreset as unknown as Config],
  content: ['./src/**/*.{ts,tsx}'],
} satisfies Config;
