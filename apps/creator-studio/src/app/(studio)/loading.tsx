import { ListSkeleton } from '@/components/ListSkeleton';

/** A fallback for every studio route that does not have its own loading screen. */
export default function Loading() {
  return <ListSkeleton label="Loading Creator Studio" />;
}
