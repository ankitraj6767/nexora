import type { Metadata } from 'next';
import { GraphListPage } from '../GraphListPage';

export const metadata: Metadata = { title: 'Followers' };

export default async function FollowersPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return <GraphListPage handle={handle} list="followers" />;
}
