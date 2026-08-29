import type { Metadata } from 'next';
import { GraphListPage } from '../GraphListPage';

export const metadata: Metadata = { title: 'Friends' };

export default async function FriendsPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return <GraphListPage handle={handle} list="friends" />;
}
