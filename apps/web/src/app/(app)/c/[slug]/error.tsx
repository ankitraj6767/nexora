'use client';
import { SegmentError } from '@/app/_ui/SegmentError';

/** The error state for a community and its management screens: keeps the shell and retries only this segment. See `_ui/SegmentError.tsx`. */
export default function CommunityError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <SegmentError {...props} />;
}
