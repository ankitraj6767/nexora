/**
 * Spacing, radius, type, elevation and motion.
 *
 * Every scale here is a closed set. That is the constraint that makes an interface look designed
 * rather than assembled: when `padding: 13px` is not expressible, nobody writes it, and the
 * fourteen slightly-different card paddings that make a product feel amateur cannot happen.
 */

/**
 * Spacing, on a 4px grid.
 *
 * Named by pixel value rather than t-shirt size. `space[12]` is unambiguous at the call site;
 * `space.md` requires remembering where md sits this week, and the answer drifts.
 */
export const space = {
  0: '0px',
  1: '1px',
  2: '2px',
  4: '4px',
  6: '6px',
  8: '8px',
  12: '12px',
  16: '16px',
  20: '20px',
  24: '24px',
  32: '32px',
  40: '40px',
  48: '48px',
  64: '64px',
  80: '80px',
  96: '96px',
} as const;

/**
 * Corner radii.
 *
 * `md` (8px) is the default for most surfaces and `lg` (12px) for cards. Anything larger is
 * reserved for sheets and modals, where a big radius reads as "this is a layer above" rather
 * than as decoration. `full` is for avatars and pills only.
 */
export const radius = {
  none: '0px',
  sm: '4px',
  md: '8px',
  lg: '12px',
  xl: '16px',
  '2xl': '20px',
  '3xl': '28px',
  full: '9999px',
} as const;

/**
 * Type.
 *
 * Inter Tight for headings, Inter for body. A tighter display cut at large sizes and a more
 * open text cut at reading sizes is the difference between a product that looks typeset and one
 * that looks like it picked a font — and because they share a skeleton, mixing them does not
 * read as two typefaces.
 *
 * `-apple-system` leads the fallback stack so that a first paint before the webfont loads uses
 * the platform UI face rather than Times, which is the single ugliest moment in a slow page load.
 */
export const fontFamily = {
  display:
    '"Inter Tight", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  body: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
} as const;

/**
 * Type scale. Each entry carries its own line height and tracking, because they are not
 * independent: 32px text needs tighter tracking and a proportionally shorter line than 14px
 * text, and letting a caller pick a size without them is how headings end up with body leading.
 *
 * `body` is 15px, not 16px. At feed density 16px pushes too little content above the fold, and
 * 14px is tiring to read at length. Anything smaller than 12px is not used for content at all.
 */
export const fontSize = {
  '2xs': { size: '11px', lineHeight: '16px', tracking: '0.01em' },
  xs: { size: '12px', lineHeight: '16px', tracking: '0.005em' },
  sm: { size: '13px', lineHeight: '20px', tracking: '0em' },
  base: { size: '15px', lineHeight: '24px', tracking: '-0.006em' },
  lg: { size: '17px', lineHeight: '26px', tracking: '-0.01em' },
  xl: { size: '20px', lineHeight: '28px', tracking: '-0.014em' },
  '2xl': { size: '24px', lineHeight: '32px', tracking: '-0.018em' },
  '3xl': { size: '30px', lineHeight: '38px', tracking: '-0.022em' },
  '4xl': { size: '38px', lineHeight: '46px', tracking: '-0.026em' },
  '5xl': { size: '48px', lineHeight: '56px', tracking: '-0.03em' },
} as const;

export const fontWeight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

/**
 * Elevation.
 *
 * Two-layer shadows: a tight, near-opaque layer for the contact edge and a wide, faint layer for
 * the ambient cast. A single shadow reads as a grey smear; two read as an object above a surface.
 *
 * Only four levels, and `md` is already more than most of the interface should use. Brief §79
 * warns against overusing cards, and elevation is how card overuse becomes visible.
 */
export const shadow = {
  none: 'none',
  sm: '0 1px 2px rgba(14, 17, 24, 0.06), 0 1px 3px rgba(14, 17, 24, 0.04)',
  md: '0 2px 4px rgba(14, 17, 24, 0.06), 0 4px 12px rgba(14, 17, 24, 0.06)',
  lg: '0 4px 8px rgba(14, 17, 24, 0.07), 0 12px 28px rgba(14, 17, 24, 0.09)',
  xl: '0 8px 16px rgba(14, 17, 24, 0.08), 0 24px 56px rgba(14, 17, 24, 0.12)',
  /** Focus ring, expressed as a shadow so it can sit outside a clipped container. */
  focus: '0 0 0 3px rgba(99, 96, 232, 0.35)',
} as const;

/**
 * Motion.
 *
 * One easing curve for almost everything: `cubic-bezier(0.2, 0, 0, 1)` — fast out, settling in.
 * A single curve is what makes unrelated animations feel like one system.
 *
 * Durations are short. 240ms is the ceiling for anything on the interaction path; past that the
 * interface feels like it is thinking. Brief §79 asks for restrained motion, and restraint here
 * mostly means *shorter*, not *fewer*.
 */
export const motion = {
  duration: {
    /** State changes that must feel instant: a hover, a checkbox. */
    instant: '120ms',
    /** The default. Most transitions. */
    fast: '180ms',
    /** Something entering or leaving: a menu, a toast. */
    normal: '240ms',
    /** A full-screen transition. Rare. */
    slow: '320ms',
  },
  easing: {
    standard: 'cubic-bezier(0.2, 0, 0, 1)',
    /** Entering the screen. */
    decelerate: 'cubic-bezier(0, 0, 0, 1)',
    /** Leaving the screen. */
    accelerate: 'cubic-bezier(0.3, 0, 1, 1)',
    /** For a reaction confirmation only. The one place a slight overshoot earns its keep. */
    spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  },
} as const;

/**
 * Breakpoints.
 *
 * Mobile-first: every value is a `min-width`. `lg` is where the three-column layout appears,
 * because that is the width at which a 600px feed plus two rails stops being cramped — not
 * because it is a common device size.
 */
export const breakpoint = {
  sm: '480px',
  md: '768px',
  lg: '1024px',
  xl: '1280px',
  '2xl': '1536px',
} as const;

/**
 * Layout constants the web app needs to agree on across components.
 *
 * `tapTarget` is 44px, from the WCAG 2.5.5 target-size guidance and Apple's HIG. It is a floor,
 * not a suggestion: an icon button may *look* 24px, but its hit area must reach 44px, which is
 * why this exists as a token rather than living in one component.
 */
export const layout = {
  feedMaxWidth: '600px',
  contentMaxWidth: '1200px',
  leftRailWidth: '244px',
  rightRailWidth: '300px',
  headerHeight: '56px',
  bottomNavHeight: '56px',
  tapTarget: '44px',
  /**
   * The widest a message bubble may grow.
   *
   * Deliberately narrower than the feed column. A bubble that can reach the full width has nothing
   * left to distinguish an incoming message from an outgoing one — alignment is the only signal a
   * conversation has, and it stops working once both sides span the column. 440px inside a 600px
   * column leaves enough visible asymmetry to read the direction at a glance.
   */
  messageMaxWidth: '440px',
} as const;

/**
 * Z-index, as a named ladder.
 *
 * Arbitrary z-index values are how a dropdown ends up behind a modal, and the fix is always
 * another arbitrary value one higher. A closed ladder makes the question "what is above what"
 * answerable by reading this list.
 */
export const zIndex = {
  base: 0,
  raised: 10,
  sticky: 20,
  header: 30,
  drawer: 40,
  overlay: 50,
  modal: 60,
  popover: 70,
  toast: 80,
  tooltip: 90,
} as const;
