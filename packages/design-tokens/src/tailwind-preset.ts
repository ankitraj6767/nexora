/**
 * Tailwind preset generated from the tokens.
 *
 * Two decisions worth stating.
 *
 * **The theme is replaced, not extended.** Tailwind's defaults are removed, so `bg-red-500`,
 * `p-7` and `rounded-3xl` do not exist. That is the entire value of a design system in a Tailwind
 * codebase: if the off-scale value is available, it gets used under deadline, and no amount of
 * review catches all of them. Brief §40 asks for a premium result rather than a default Tailwind
 * look, and this is the mechanism.
 *
 * **Colours resolve to CSS custom properties, not hex.** `bg-surface` compiles to
 * `var(--nx-surface)`, so switching theme is one attribute on `<html>` and requires no re-render
 * and no JavaScript. The alternative — two Tailwind colour sets and `dark:` on every element —
 * doubles the class list and guarantees that some element is eventually missed.
 */

import {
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

/** Every semantic colour, as a `var()` reference. */
const semanticVar = (name: string) => `var(--nx-${name})`;

const colorTokens = {
  background: semanticVar('background'),
  surface: semanticVar('surface'),
  'surface-raised': semanticVar('surface-raised'),
  'surface-hover': semanticVar('surface-hover'),
  'surface-sunken': semanticVar('surface-sunken'),

  border: semanticVar('border'),
  'border-strong': semanticVar('border-strong'),

  text: semanticVar('text'),
  'text-muted': semanticVar('text-muted'),
  'text-subtle': semanticVar('text-subtle'),
  'text-on-accent': semanticVar('text-on-accent'),

  accent: semanticVar('accent'),
  'accent-hover': semanticVar('accent-hover'),
  'accent-subtle': semanticVar('accent-subtle'),
  'accent-text': semanticVar('accent-text'),

  success: semanticVar('success'),
  'success-subtle': semanticVar('success-subtle'),
  warning: semanticVar('warning'),
  'warning-subtle': semanticVar('warning-subtle'),
  danger: semanticVar('danger'),
  'danger-hover': semanticVar('danger-hover'),
  'danger-subtle': semanticVar('danger-subtle'),

  'focus-ring': semanticVar('focus-ring'),
  overlay: semanticVar('overlay'),

  transparent: 'transparent',
  current: 'currentColor',
  inherit: 'inherit',
};

/** `fontSize` entries carry line height and tracking; Tailwind takes them as a tuple. */
const fontSizeTokens = Object.fromEntries(
  Object.entries(fontSize).map(([key, value]) => [
    key,
    [value.size, { lineHeight: value.lineHeight, letterSpacing: value.tracking }],
  ]),
);

export const tailwindPreset = {
  // darkMode: 'class' would require `dark:` on every colour utility. The tokens resolve through
  // CSS variables instead, so a single [data-theme] attribute re-themes the whole tree.
  darkMode: ['selector', '[data-theme="dark"]'],

  theme: {
    // Deliberately `theme`, not `theme.extend`. See the class comment.
    screens: breakpoint,
    colors: colorTokens,
    spacing: space,
    borderRadius: radius,
    fontFamily: {
      display: fontFamily.display.split(', '),
      sans: fontFamily.body.split(', '),
      mono: fontFamily.mono.split(', '),
    },
    fontSize: fontSizeTokens,
    fontWeight,
    boxShadow: shadow,
    zIndex: Object.fromEntries(Object.entries(zIndex).map(([k, v]) => [k, String(v)])),

    transitionDuration: {
      instant: motion.duration.instant,
      fast: motion.duration.fast,
      normal: motion.duration.normal,
      slow: motion.duration.slow,
    },
    transitionTimingFunction: motion.easing,

    maxWidth: {
      feed: layout.feedMaxWidth,
      content: layout.contentMaxWidth,
      message: layout.messageMaxWidth,
      none: 'none',
      full: '100%',
      prose: '65ch',
    },

    extend: {
      // Layout constants that have no natural Tailwind home.
      height: { header: layout.headerHeight, nav: layout.bottomNavHeight, tap: layout.tapTarget },
      minHeight: { tap: layout.tapTarget },
      minWidth: { tap: layout.tapTarget },
      width: { rail: layout.leftRailWidth, 'rail-right': layout.rightRailWidth },

      keyframes: {
        // Used by skeletons. A shimmer sweep rather than an opacity pulse: a pulse reads as
        // "broken", a sweep reads as "loading".
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        // Menus and toasts. The 4px offset is enough to read as motion without being a slide.
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(4px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        // The reaction confirmation. The one place a slight overshoot is warranted.
        'pop-in': {
          '0%': { transform: 'scale(0.8)', opacity: '0' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
      },
      animation: {
        shimmer: `shimmer 1.4s ${motion.easing.standard} infinite`,
        'fade-in': `fade-in ${motion.duration.fast} ${motion.easing.decelerate}`,
        'slide-up': `slide-up ${motion.duration.normal} ${motion.easing.decelerate}`,
        'pop-in': `pop-in ${motion.duration.normal} ${motion.easing.spring}`,
      },
    },
  },
};

export default tailwindPreset;
