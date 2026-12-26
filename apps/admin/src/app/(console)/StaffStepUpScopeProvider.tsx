'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { StaffStepUpScope } from '@/lib/staff-step-up-scope';

const ScopeContext = createContext<StaffStepUpScope | null>(null);
export function StaffStepUpScopeProvider({
  scope,
  children,
}: {
  scope: StaffStepUpScope | null;
  children: ReactNode;
}) {
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}
export function useStaffStepUpScope(): StaffStepUpScope | null {
  return useContext(ScopeContext);
}
