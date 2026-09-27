import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';
import { tailwindPreset } from '@nexora/design-tokens/tailwind';

/**
 * Larger text, as a reader preference (`data-text-size` on <html>, set from a cookie by the root layout).
 *
 * The token scale is in pixels, so the usual trick — change the root font size and let `rem` do the rest —
 * does nothing here. Instead every `text-*` size utility gets a scaled twin under the attribute, generated
 * from the preset's own scale so there is still exactly one place the sizes are defined.
 *
 * `:where()` keeps the attribute from adding specificity: the override then ties with the plain utility and
 * wins on order (plugin utilities are emitted after core ones), while a responsive variant such as
 * `sm:text-2xl` — emitted later still — keeps winning at its breakpoint, as it should.
 */
const TEXT_SCALES = { large: 1.125, larger: 1.25 } as const;

const readerTextSize = plugin(({ addBase, addUtilities, theme }) => {
  const sizes = (theme('fontSize') ?? {}) as Record<string, [string, { lineHeight?: string }]>;
  const scale = (value: string | undefined, factor: number) =>
    value && value.endsWith('px') ? `${Math.round(parseFloat(value) * factor)}px` : value;
  const rules: Record<string, Record<string, string>> = {};
  for (const [name, factor] of Object.entries(TEXT_SCALES)) {
    for (const [key, [size, options]] of Object.entries(sizes)) {
      const lineHeight = scale(options?.lineHeight, factor);
      rules[`:where([data-text-size='${name}']) .text-${key}`] = {
        fontSize: scale(size, factor) ?? size,
        ...(lineHeight ? { lineHeight } : {}),
      };
    }
  }
  addUtilities(rules);
  // Unclassed text inherits from <body>, which tokens.css sizes at `base`.
  const base = sizes.base;
  if (base) {
    addBase(
      Object.fromEntries(
        Object.entries(TEXT_SCALES).map(([name, factor]) => [
          `[data-text-size='${name}'] body`,
          { fontSize: scale(base[0], factor) ?? base[0] },
        ]),
      ),
    );
  }
});

/**
 * The preset replaces Tailwind's default theme rather than extending it, so `bg-red-500` and
 * `p-7` do not exist here. That is intentional — see the note in the preset itself. If a value
 * is missing, it belongs in `packages/design-tokens`, not in a one-off class.
 */
export default {
  presets: [tailwindPreset as unknown as Config],
  content: ['./src/**/*.{ts,tsx}'],
  plugins: [readerTextSize],
} satisfies Config;
