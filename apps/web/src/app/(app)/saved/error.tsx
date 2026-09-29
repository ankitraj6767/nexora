'use client';
import { SegmentError } from '@/app/_ui/SegmentError';

/** The error state for saved posts: keeps the shell and retries only this segment. See `_ui/SegmentError.tsx`. */
export default function SavedError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <SegmentError {...props} />;
}
