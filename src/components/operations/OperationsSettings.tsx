'use client';

import { createContext, useContext, type ReactNode } from 'react';

const OperationsContext = createContext({
  enabled: false,
  xlsx: false,
  budgets: false,
  advances: false,
});

export function OperationsSettings({
  enabled,
  xlsx,
  budgets = false,
  advances = false,
  children,
}: {
  readonly enabled: boolean;
  readonly xlsx: boolean;
  readonly budgets?: boolean;
  readonly advances?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <OperationsContext.Provider value={{ enabled, xlsx, budgets, advances }}>
      {children}
    </OperationsContext.Provider>
  );
}

export function useOperationsSettings() {
  return useContext(OperationsContext);
}
