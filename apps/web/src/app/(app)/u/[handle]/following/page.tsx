import type { Metadata } from 'next';
import { GraphListPage } from '../GraphListPage';

export const metadata: Metadata = { title: 'Following' };

export default async function FollowingPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return <GraphListPage handle={handle} list="following" />;
}
