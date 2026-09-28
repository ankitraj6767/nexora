import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { GraphListPage } from '../GraphListPage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('graphList.following') };
}

export default async function FollowingPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  return <GraphListPage handle={handle} list="following" />;
}
