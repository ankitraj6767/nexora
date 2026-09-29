'use client';

import { RouteError } from '@/components/RouteError';

export default function SegmentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError what="your comments" error={error} reset={reset} />;
}
