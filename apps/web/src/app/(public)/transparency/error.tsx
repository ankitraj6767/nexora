'use client';
import { SegmentError } from '@/app/_ui/SegmentError';

/** The error state for transparency reports: keeps the shell and retries only this segment. See `_ui/SegmentError.tsx`. */
export default function TransparencyError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <SegmentError {...props} backHref="/" />;
}
