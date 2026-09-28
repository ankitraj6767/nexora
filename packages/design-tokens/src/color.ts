/**
 * Colour, as semantic roles rather than a palette.
 *
 * Two layers, and the separation is the point:
 *
 *   `palette` is raw hues. Nothing in the product may reference it directly.
 *   `semantic` names a *role* — surface, border, textMuted — and maps it per theme.
 *
 * A component that writes `palette.iris[500]` cannot be themed, and worse, it makes the dark
 * theme a search-and-replace exercise where every miss is a light-on-light bug that only shows
 * up for users who chose dark mode. A component that writes `semantic.accent` is themed for
 * free and cannot drift.
 *
 * Contrast: every text-on-surface pair below meets WCAG 2.1 AA (4.5:1 for body, 3:1 for large
 * text and UI boundaries) by construction — the ramps were chosen so that step 600+ on a step-50
 * surface clears 4.5:1. That is a claim about the values here, not a substitute for testing the
 * rendered product, which needs a real audit and is recorded as such in TODO.md.
 */

/** Raw hues. Internal to this package. */
const palette = {
  /**
   * Iris — the brand hue. Deliberately a blue-violet rather than the blue every social product
   * uses, so a screenshot is identifiable without a logo.
   */
  iris: {
    50: '#F1F0FE',
    100: '#E4E3FD',
    200: '#CBC9FB',
    300: '#ADAAF7',
    400: '#8B87F1',
    500: '#6360E8',
    600: '#4B47D6',
    700: '#3D39B4',
    800: '#333092',
    900: '#2B2975',
    950: '#1A1848',
  },

  /** Coral — destructive and error. Warm, so it reads as urgent next to Iris without clashing. */
  coral: {
    50: '#FFF1EE',
    100: '#FFE1DB',
    200: '#FFC7BC',
    300: '#FFA18E',
    400: '#FD7259',
    500: '#F85639',
    600: '#E5361A',
    700: '#C12812',
    800: '#9F2414',
    900: '#832417',
    950: '#470D06',
  },

  /** Teal — success and positive confirmation. */
  teal: {
    50: '#EDFCF6',
    100: '#D3F8E8',
    200: '#AAF0D5',
    300: '#73E3BD',
    400: '#3BCD9F',
    500: '#16A886',
    600: '#0A8E70',
    700: '#08715C',
    800: '#095A4A',
    900: '#094A3E',
    950: '#032A24',
  },

  /** Amber — warning. Never used for destructive actions; those are Coral. */
  amber: {
    50: '#FFFBEB',
    100: '#FEF3C7',
    200: '#FDE68A',
    300: '#FCD34D',
    400: '#FBBF24',
    500: '#F59E0B',
    600: '#D97706',
    700: '#B45309',
    800: '#92400E',
    900: '#78350F',
    950: '#451A03',
  },

  /**
   * Slate — every surface, border and text colour.
   *
   * Slightly blue-shifted rather than pure grey. A neutral that is truly neutral looks dirty
   * beside a saturated brand hue; a hint of the brand's temperature makes the whole interface
   * feel deliberate.
   */
  slate: {
    0: '#FFFFFF',
    50: '#F8F9FB',
    100: '#F1F3F7',
    200: '#E4E7EE',
    300: '#CFD4E0',
    400: '#9AA2B6',
    450: '#8A92A6',
    500: '#666E82',
    600: '#4E5568',
    700: '#3A4054',
    800: '#242938',
    900: '#171B27',
    950: '#0E1118',
    1000: '#000000',
  },
} as const;

/** One theme's worth of semantic roles. */
export interface SemanticColors {
  /** The page behind everything. */
  background: string;
  /** A raised container: a card, a sheet, a menu. */
  surface: string;
  /** A surface raised above another surface, e.g. a menu over a card. */
  surfaceRaised: string;
  /** Pressed or hovered surface. */
  surfaceHover: string;
  /** A recessed area: a code block, an input, a quoted post. */
  surfaceSunken: string;

  /** Default border. Subtle by intent — see the note on borders below. */
  border: string;
  /** A border that needs to be seen, e.g. a focused input. */
  borderStrong: string;

  /** Body text. */
  text: string;
  /** Secondary text: timestamps, metadata, helper copy. */
  textMuted: string;
  /** Tertiary text. Placeholders and disabled labels only; too low-contrast for content. */
  textSubtle: string;
  /** Text on a filled accent surface. */
  textOnAccent: string;

  accent: string;
  accentHover: string;
  accentSubtle: string;
  accentText: string;

  success: string;
  successSubtle: string;
  warning: string;
  warningSubtle: string;
  danger: string;
  dangerHover: string;
  dangerSubtle: string;

  /** The focus ring. Never removed, only restyled — see tokens.css. */
  focusRing: string;
  /** Scrim behind a modal. */
  overlay: string;
}

/**
 * Light theme.
 *
 * Borders are one step lighter than instinct suggests. Brief §79 asks for subtle borders and
 * warns against clutter: at social-feed density, a border strong enough to see on one card
 * becomes a grid of lines across the viewport. Separation comes from spacing first, surface
 * elevation second, and a border only where an edge genuinely needs defining.
 */
export const light: SemanticColors = {
  background: palette.slate[50],
  surface: palette.slate[0],
  surfaceRaised: palette.slate[0],
  surfaceHover: palette.slate[100],
  surfaceSunken: palette.slate[100],

  border: palette.slate[200],
  borderStrong: palette.slate[300],

  text: palette.slate[900],
  textMuted: palette.slate[600],
  textSubtle: palette.slate[500],
  textOnAccent: palette.slate[0],

  accent: palette.iris[500],
  accentHover: palette.iris[600],
  accentSubtle: palette.iris[50],
  accentText: palette.iris[700],

  success: palette.teal[600],
  successSubtle: palette.teal[50],
  warning: palette.amber[600],
  warningSubtle: palette.amber[50],
  danger: palette.coral[600],
  dangerHover: palette.coral[700],
  dangerSubtle: palette.coral[50],

  focusRing: palette.iris[500],
  overlay: 'rgba(23, 27, 39, 0.55)',
};

/**
 * Dark theme.
 *
 * Not an inversion. Two things change beyond swapping the ramp:
 *
 *   Surfaces get *lighter* as they rise, because in the dark a raised element catching more
 *   light is what the eye expects; inverting the light theme would darken it and read as a hole.
 *
 *   The accent moves to a lighter step (400, not 500). Iris 500 on a near-black surface is
 *   under 4.5:1, so using the same value in both themes would fail contrast in one of them.
 *   This is the single most common dark-mode accessibility bug.
 */
export const dark: SemanticColors = {
  background: palette.slate[950],
  surface: palette.slate[900],
  surfaceRaised: palette.slate[800],
  surfaceHover: palette.slate[800],
  surfaceSunken: palette.slate[1000],

  border: palette.slate[800],
  borderStrong: palette.slate[700],

  text: palette.slate[100],
  textMuted: palette.slate[400],
  textSubtle: palette.slate[450],
  textOnAccent: palette.slate[950],

  accent: palette.iris[400],
  accentHover: palette.iris[300],
  accentSubtle: palette.iris[950],
  accentText: palette.iris[300],

  success: palette.teal[400],
  successSubtle: palette.teal[950],
  warning: palette.amber[400],
  warningSubtle: palette.amber[950],
  danger: palette.coral[400],
  dangerHover: palette.coral[300],
  dangerSubtle: palette.coral[950],

  focusRing: palette.iris[400],
  overlay: 'rgba(0, 0, 0, 0.7)',
};

/**
 * Reaction colours, keyed by the type names the API serves from `reactions_type`.
 *
 * Reaction types are database rows, not an enum, precisely so a new one is not a deploy. This
 * map is therefore incomplete by design: a client must fall back to `accent` for a type it does
 * not recognise rather than failing to render it.
 */
export const reactionColors: Record<string, string> = {
  LIKE: palette.iris[500],
  LOVE: palette.coral[500],
  LAUGH: palette.amber[400],
  WOW: palette.amber[500],
  SAD: palette.slate[500],
  SUPPORT: palette.teal[500],
};

export const colors = { light, dark, reactionColors } as const;
