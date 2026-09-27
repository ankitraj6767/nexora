'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { useT } from '@/i18n/client';

/**
 * The signed-in navigation: a few primary destinations, and everything else behind "More".
 *
 * <h2>The information-architecture pass</h2>
 * The shell used to list fourteen destinations in a flat row that scrolled sideways on a phone. Brief §42 names
 * the primary set — Home, Discover, Messages, Notifications, Communities, Saved, Profile — and those are always
 * one tap away on a wide screen. A phone gets the four most-used plus "More", because seven labels in a 412px
 * bar are either unreadably small or scroll, and a bar that scrolls hides whatever is off the end.
 *
 * Nothing is dropped: every destination is either a primary link or inside "More" at every width. The earlier
 * refusal to curate was precisely because dropping a destination on mobile would have made it unreachable; the
 * "More" surface is what makes curating safe.
 *
 * <h2>Why a disclosure, not an ARIA menu</h2>
 * The items are links to pages. `role="menu"` would tell a screen reader to expect application-style commands
 * and switch it out of browse mode, which is wrong for navigation; the WAI-ARIA "disclosure navigation"
 * pattern (a button with `aria-expanded` controlling a list of links) is the one written for this. Arrow keys
 * move between the links as a convenience, Tab still works, Escape closes and returns focus to the button, and
 * a click outside closes it.
 */
export interface NavItem {
  href: string;
  label: React.ReactNode;
  /** Match nested routes (`/messages/…`) as current too. */
  prefix?: boolean;
}

function isCurrent(pathname: string, item: NavItem): boolean {
  if (pathname === item.href) {
    return true;
  }
  return Boolean(item.prefix) && pathname.startsWith(`${item.href}/`);
}

function MoreMenu({ items, placement }: { items: NavItem[]; placement: 'inline' | 'up' }) {
  const t = useT();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const containsCurrent = items.some((item) => isCurrent(pathname, item));

  // Navigating closes it. Without this the panel stays open over the page the user just chose.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!listRef.current?.contains(target) && !buttonRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
      return;
    }
    if (!open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) {
      return;
    }
    const links = Array.from(listRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? []);
    if (links.length === 0) {
      return;
    }
    event.preventDefault();
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);
    const next =
      event.key === 'ArrowDown'
        ? links[(index + 1) % links.length]
        : links[(index - 1 + links.length) % links.length];
    next?.focus();
  };

  return (
    // The key handler is delegated from the disclosure button and the links inside it (Escape closes and
    // returns focus; arrows move between links). The wrapper is not itself interactive and takes no focus.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={placement === 'up' ? 'relative flex' : 'relative'} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className={
          placement === 'up'
            ? `nx-focusable flex min-h-tap min-w-tap flex-1 items-center justify-center rounded-md px-8 text-xs font-medium ${
                containsCurrent ? 'text-accent-text' : 'text-text-muted'
              }`
            : `nx-focusable flex min-h-tap w-full items-center justify-between rounded-md px-12 text-sm font-medium transition-colors duration-fast hover:bg-surface-hover ${
                containsCurrent ? 'text-accent-text' : 'text-text'
              }`
        }
      >
        <span>{t('nav.more')}</span>
        {placement === 'inline' ? (
          <span aria-hidden="true" className={`text-text-subtle ${open ? 'rotate-180' : ''}`}>
            ▾
          </span>
        ) : null}
      </button>
      <ul
        ref={listRef}
        id={id}
        hidden={!open}
        aria-label={t('nav.moreMenu')}
        className={
          placement === 'up'
            ? 'absolute bottom-full end-0 z-popover mb-8 w-56 space-y-2 rounded-lg border border-border bg-surface-raised p-4 shadow-lg'
            : 'mt-2 space-y-2 border-s border-border ps-8'
        }
      >
        {items.map((item) => {
          const current = isCurrent(pathname, item);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? 'page' : undefined}
                className={`nx-focusable flex min-h-tap items-center rounded-md px-12 text-sm font-medium transition-colors duration-fast hover:bg-surface-hover ${
                  current ? 'bg-accent-subtle text-accent-text' : 'text-text'
                }`}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The desktop rail: every primary destination, then "More" expanding in place. */
export function RailNav({ primary, more }: { primary: NavItem[]; more: NavItem[] }) {
  const t = useT();
  const pathname = usePathname();
  return (
    <nav aria-label={t('nav.main')} className="space-y-2">
      <ul className="space-y-2">
        {primary.map((item) => {
          const current = isCurrent(pathname, item);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? 'page' : undefined}
                className={`nx-focusable flex min-h-tap items-center rounded-md px-12 text-sm font-medium transition-colors duration-fast hover:bg-surface-hover ${
                  current ? 'bg-accent-subtle text-accent-text' : 'text-text'
                }`}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
      <MoreMenu items={more} placement="inline" />
    </nav>
  );
}

/**
 * The phone bar: a handful of primary destinations and "More", dividing the width evenly. It no longer needs
 * to scroll — see the note at the top — so the page can never be pushed wider than the viewport by it.
 */
export function BarNav({ primary, more }: { primary: NavItem[]; more: NavItem[] }) {
  const t = useT();
  const pathname = usePathname();
  return (
    <nav
      aria-label={t('nav.main')}
      className="sticky bottom-0 z-header flex h-nav items-stretch gap-2 border-t border-border bg-surface px-4 lg:hidden"
    >
      {primary.map((item) => {
        const current = isCurrent(pathname, item);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={current ? 'page' : undefined}
            className={`nx-focusable flex min-h-tap min-w-0 flex-1 items-center justify-center rounded-md px-4 text-center text-xs font-medium ${
              current ? 'text-accent-text' : 'text-text-muted'
            }`}
          >
            <span className="truncate">{item.label}</span>
          </Link>
        );
      })}
      <div className="flex min-w-0 flex-1">
        <MoreMenu items={more} placement="up" />
      </div>
    </nav>
  );
}
