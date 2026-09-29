'use client';

import { RouteError } from '@/components/RouteError';

export default function SegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError what="the monetization checklist" error={error} reset={reset} />;
}
