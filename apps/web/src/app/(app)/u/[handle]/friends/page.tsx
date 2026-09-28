import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { GraphListPage } from '../GraphListPage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('graphList.friends') };
}

export default async function FriendsPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return <GraphListPage handle={handle} list="friends" />;
}
