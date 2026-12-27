'use client';
import { useRef, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
/** A previously authorized managed draft list is never carried across an account transition. */
export function ManagedPagesScope({
  viewerId,
  children,
}: {
  viewerId: string;
  children: ReactNode;
}) {
  const active = useReactionViewer(),
    initial = useRef(viewerId),
    retired = useRef(false);
  if (active !== viewerId || initial.current !== viewerId) retired.current = true;
  return retired.current ? null : children;
}
