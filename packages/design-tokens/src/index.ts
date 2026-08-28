/**
 * `@nexora/design-tokens` — the single source of truth for Nexora's visual language.
 *
 * Consumed by `apps/web` and `apps/admin` directly, and mirrored into Dart for `apps/mobile` by
 * `scripts/emit-css.mjs`, which also emits the CSS custom properties. One definition, three
 * outputs: a value that exists in only one place cannot disagree with itself across platforms.
 *
 * Nothing here imports React, Tailwind or Next. The package is plain data so that a Flutter
 * build and a Node build can both read it.
 */

export { brand, type Brand } from './brand.js';
export { colors, light, dark, reactionColors, type SemanticColors } from './color.js';
export {
  space,
  radius,
  fontFamily,
  fontSize,
  fontWeight,
  shadow,
  motion,
  breakpoint,
  layout,
  zIndex,
} from './scale.js';
export { tailwindPreset } from './tailwind-preset.js';
