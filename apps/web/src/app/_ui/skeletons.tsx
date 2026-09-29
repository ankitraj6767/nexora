/**
 * Skeleton primitives for route `loading.tsx` files (brief §44).
 *
 * The rule the hand-written skeletons (`u/[handle]/loading.tsx`, `messages/loading.tsx`, …) already follow is that a
 * placeholder mirrors the real page's geometry, so nothing reflows when content arrives. These pieces are the
 * shapes those pages are built from — a header with an optional action, a tab strip, a card of avatar rows, a post
 * card, a form card, a tile grid — so a new loading state is composed from the same geometry rather than drawn
 * freehand, and a route whose layout is unusual still writes its own.
 *
 * Server components with no state: every one renders plain `.nx-skeleton` blocks, whose sweep is already disabled
 * under `prefers-reduced-motion` and `data-motion="reduce"`. Only {@link SkeletonPage} is announced; the shapes are
 * meaningless to a screen reader, so the page says "Loading …" once through its sr-only label and `aria-busy`.
 */

/** Varying widths so a block of placeholder lines reads as prose rather than as a table. */
const LINE_WIDTHS = ['w-full', 'w-3/4', 'w-1/2'] as const;

function lineWidth(index: number): string {
  return LINE_WIDTHS[index % LINE_WIDTHS.length] ?? 'w-full';
}

/** The whole-page wrapper: `aria-busy` and one sr-only label naming what is loading. */
export function SkeletonPage({
  label,
  className = 'space-y-16',
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={className} aria-busy="true">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

/**
 * A page header: optional back link, a title line, an optional lead line, and an optional action button on the
 * trailing side (the "New page", "Create reel" buttons).
 */
export function SkeletonHeader({
  back = false,
  lead = false,
  action = false,
}: {
  back?: boolean;
  lead?: boolean;
  action?: boolean;
}) {
  return (
    <div className="space-y-8">
      {back ? <div className="nx-skeleton h-16 w-80" /> : null}
      <div className="flex items-end gap-12">
        <div className="min-w-0 flex-1 space-y-8">
          <div className="nx-skeleton h-24 w-96" />
          {lead ? <div className="nx-skeleton h-12 w-3/4" /> : null}
        </div>
        {action ? <div className="nx-skeleton h-tap w-96 shrink-0 rounded-md" /> : null}
      </div>
    </div>
  );
}

/** A tab strip above a list, as on the feed and notifications. */
export function SkeletonTabs({ count = 3 }: { count?: number }) {
  return (
    <div className="flex gap-8 border-b border-border pb-8">
      {Array.from({ length: count }, (_, tab) => (
        <div key={tab} className="nx-skeleton h-32 w-80 rounded-md" />
      ))}
    </div>
  );
}

/** A single-line input with a trailing button, as on search boxes. */
export function SkeletonSearchBar({ button = true }: { button?: boolean }) {
  return (
    <div className="flex gap-8">
      <div className="nx-skeleton h-tap min-w-0 flex-1 rounded-md" />
      {button ? <div className="nx-skeleton h-tap w-80 shrink-0 rounded-md" /> : null}
    </div>
  );
}

/**
 * A card of divided rows — people, notifications, requests, members. `avatar` draws the leading circle; `action`
 * draws the trailing button (Follow, Accept, Remove).
 */
export function SkeletonRows({
  count = 5,
  avatar = true,
  action = false,
  lines = 2,
  heading = false,
}: {
  count?: number;
  avatar?: boolean;
  action?: boolean;
  /** Text lines beside the avatar: a name, then a meta/preview line, then more prose. */
  lines?: 1 | 2 | 3;
  /** A section heading above the card. */
  heading?: boolean;
}) {
  return (
    <div className="space-y-8">
      {heading ? <div className="nx-skeleton h-20 w-80" /> : null}
      <div className="nx-card divide-y divide-border">
        {Array.from({ length: count }, (_, row) => (
          <div key={row} className="flex items-center gap-12 p-12">
            {avatar ? <div className="nx-skeleton size-40 shrink-0 rounded-full" /> : null}
            <div className="min-w-0 flex-1 space-y-6">
              <div className="nx-skeleton h-16 w-96" />
              {lines >= 2 ? <div className={`nx-skeleton h-12 ${lineWidth(row + 1)}`} /> : null}
              {lines >= 3 ? <div className={`nx-skeleton h-12 ${lineWidth(row)}`} /> : null}
            </div>
            {action ? <div className="nx-skeleton h-tap w-80 shrink-0 rounded-md" /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Stand-alone cards in a stack (notifications, moderation items), rather than one divided card. */
export function SkeletonCards({ count = 4, avatar = true }: { count?: number; avatar?: boolean }) {
  return (
    <div className="space-y-8">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} className="nx-card flex items-start gap-12 p-16">
          {avatar ? <div className="nx-skeleton size-40 shrink-0 rounded-full" /> : null}
          <div className="min-w-0 flex-1 space-y-6">
            <div className={`nx-skeleton h-16 ${lineWidth(row)}`} />
            <div className="nx-skeleton h-12 w-64" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The feed composer's resting shape: avatar, a text box and the toolbar row with the Post button. */
export function SkeletonComposer() {
  return (
    <div className="nx-card space-y-12 p-16">
      <div className="flex gap-12">
        <div className="nx-skeleton size-40 shrink-0 rounded-full" />
        <div className="nx-skeleton h-64 min-w-0 flex-1 rounded-md" />
      </div>
      <div className="flex items-center gap-8">
        <div className="nx-skeleton h-32 w-80 rounded-md" />
        <div className="nx-skeleton h-32 w-80 rounded-md" />
        <div className="nx-skeleton ms-auto h-tap w-80 rounded-md" />
      </div>
    </div>
  );
}

/** Post cards: author row, two lines of body, and every other card a media block, then the action row. */
export function SkeletonPostCards({ count = 3 }: { count?: number }) {
  return (
    <div className="space-y-16">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} className="nx-card p-16">
          <div className="flex items-center gap-8">
            <div className="nx-skeleton size-40 shrink-0 rounded-full" />
            <div className="space-y-4">
              <div className="nx-skeleton h-16 w-96" />
              <div className="nx-skeleton h-12 w-64" />
            </div>
          </div>
          <div className="mt-12 space-y-6">
            <div className="nx-skeleton h-16 w-full" />
            <div className={`nx-skeleton h-16 ${lineWidth(row + 1)}`} />
          </div>
          {row % 2 === 0 ? (
            <div className="nx-skeleton mt-12 aspect-video w-full rounded-md" />
          ) : null}
          <div className="mt-12 flex gap-16 border-t border-border pt-12">
            <div className="nx-skeleton h-24 w-64" />
            <div className="nx-skeleton h-24 w-64" />
            <div className="nx-skeleton h-24 w-64" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A form card: label + input pairs, then the submit button. `textarea` makes the last field tall. */
export function SkeletonForm({
  fields = 3,
  textarea = false,
}: {
  fields?: number;
  textarea?: boolean;
}) {
  return (
    <div className="nx-card space-y-16 p-16">
      {Array.from({ length: fields }, (_, field) => (
        <div key={field} className="space-y-6">
          <div className="nx-skeleton h-12 w-80" />
          <div
            className={`nx-skeleton w-full rounded-md ${
              textarea && field === fields - 1 ? 'h-96' : 'h-tap'
            }`}
          />
        </div>
      ))}
      <div className="nx-skeleton h-tap w-96 rounded-md" />
    </div>
  );
}

/** Settings-style toggle rows inside one card: a label, a hint, and the control on the trailing side. */
export function SkeletonToggles({ count = 4 }: { count?: number }) {
  return (
    <div className="nx-card divide-y divide-border">
      {Array.from({ length: count }, (_, row) => (
        <div key={row} className="flex items-center gap-12 p-16">
          <div className="min-w-0 flex-1 space-y-6">
            <div className="nx-skeleton h-16 w-96" />
            <div className={`nx-skeleton h-12 ${lineWidth(row + 1)}`} />
          </div>
          <div className="nx-skeleton h-24 w-40 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/**
 * A grid of tiles. `ring` draws the stories tray (a circle and a name under it); otherwise tiles are media cards at
 * `aspect` with a caption line (reels, archive).
 */
export function SkeletonGrid({
  count = 6,
  className = 'grid gap-16 sm:grid-cols-2',
  ring = false,
  aspect = 'aspect-video',
}: {
  count?: number;
  className?: string;
  ring?: boolean;
  aspect?: 'aspect-video' | 'aspect-square' | 'aspect-[9/16]';
}) {
  return (
    <div className={className}>
      {Array.from({ length: count }, (_, tile) =>
        ring ? (
          <div key={tile} className="flex flex-col items-center gap-6 p-8">
            <div className="nx-skeleton size-64 rounded-full" />
            <div className="nx-skeleton h-12 w-64" />
          </div>
        ) : (
          <div key={tile} className="nx-card overflow-hidden">
            <div className={`nx-skeleton w-full rounded-none ${aspect}`} />
            <div className="space-y-6 p-12">
              <div className={`nx-skeleton h-16 ${lineWidth(tile)}`} />
              <div className="nx-skeleton h-12 w-64" />
            </div>
          </div>
        ),
      )}
    </div>
  );
}

/** Stat cards in a two-column grid, as on insights pages. */
export function SkeletonStats({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-8 sm:grid-cols-2">
      {Array.from({ length: count }, (_, stat) => (
        <div key={stat} className="nx-card space-y-8 p-16">
          <div className="nx-skeleton h-12 w-80" />
          <div className="nx-skeleton h-32 w-64" />
        </div>
      ))}
    </div>
  );
}

/** A full-bleed story frame with its progress bar, centred like the viewer. */
export function SkeletonStoryViewer() {
  return (
    <div className="space-y-16">
      <div className="flex justify-center">
        <div className="nx-skeleton h-tap w-96 rounded-md" />
      </div>
      <div className="mx-auto w-full max-w-message space-y-8">
        <div className="flex gap-4">
          <div className="nx-skeleton h-4 flex-1 rounded-full" />
          <div className="nx-skeleton h-4 flex-1 rounded-full" />
          <div className="nx-skeleton h-4 flex-1 rounded-full" />
        </div>
        <div className="nx-skeleton aspect-[9/16] w-full rounded-lg" />
      </div>
    </div>
  );
}
