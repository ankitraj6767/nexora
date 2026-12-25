'use client';

import { useEffect, useRef } from 'react';

/** The receipt and a fresh authorized document read are separate. With omissions, the user
 * reads the confirmed counts before opening the group. If a browser interrupts navigation
 * the link remains, never a control that submits the mutation again.
 */
export function GroupReceiptLink({
  href,
  label,
  auto = true,
}: {
  href: string;
  label: string;
  auto?: boolean;
}) {
  const navigated = useRef<string | null>(null);
  useEffect(() => {
    if (!auto || navigated.current === href) return;
    navigated.current = href;
    try {
      window.location.assign(href);
    } catch {
      /* the ordinary link remains */
    }
  }, [href, auto]);
  return (
    <a href={href} className="nx-btn-secondary">
      {label}
    </a>
  );
}
