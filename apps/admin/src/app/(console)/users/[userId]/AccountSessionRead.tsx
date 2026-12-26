'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import type { AdminSession } from '@/lib/types';

export type AccountSessionSnapshot = { userId: string; value: AdminSession[] | null };
type ReadScope = {
  snapshot: AccountSessionSnapshot | null;
  publish: (snapshot: AccountSessionSnapshot) => void;
};
const AccountSessionContext = createContext<ReadScope | null>(null);

/** One account detail mount, carrying an authoritative independent session read across its sibling panels. */
export function AccountSessionRead({
  userId,
  serverSessions,
  children,
}: {
  userId: string;
  serverSessions: AdminSession[];
  children: ReactNode;
}) {
  const signature = (sessions: AdminSession[]) =>
    sessions
      .map((s) => s.sessionId)
      .sort()
      .join(',');
  const incoming = signature(serverSessions);
  const [read, setRead] = useState<{ snapshot: AccountSessionSnapshot; baseline: string } | null>(
    null,
  );
  const snapshot =
    read?.snapshot.userId === userId &&
    (read.snapshot.value === null ||
      incoming === read.baseline ||
      incoming === signature(read.snapshot.value))
      ? read.snapshot
      : null;
  return (
    <AccountSessionContext.Provider
      value={{
        snapshot: snapshot?.userId === userId ? snapshot : null,
        publish: (next) => {
          if (next.userId === userId) setRead({ snapshot: next, baseline: incoming });
        },
      }}
    >
      {children}
    </AccountSessionContext.Provider>
  );
}
export function useAccountSessionRead() {
  return useContext(AccountSessionContext);
}
