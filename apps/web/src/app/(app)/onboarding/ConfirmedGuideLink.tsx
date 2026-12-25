'use client';

import { useEffect, useRef } from 'react';

/** Only mounted after an acknowledged explicit guide action. Read the next route as an ordinary
 * document, independently of the action's Flight transition. The ordinary link remains if a
 * browser refuses or cancels the navigation; clicking it never repeats the mutation. */
export function ConfirmedGuideLink({
  destination,
  label,
  className,
}: {
  destination: string;
  label: string;
  className: string;
}) {
  const navigated = useRef<string | null>(null);
  useEffect(() => {
    if (navigated.current === destination) return;
    navigated.current = destination;
    try {
      window.location.assign(destination);
    } catch {
      /* Retain the ordinary link. */
    }
  }, [destination]);
  return (
    <a href={destination} className={className}>
      {label}
    </a>
  );
}
