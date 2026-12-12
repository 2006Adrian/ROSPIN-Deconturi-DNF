'use client';

import { createContext, useContext, type ReactNode } from 'react';

const OperationsContext = createContext({ enabled: false, xlsx: false });

export function OperationsSettings({
  enabled,
  xlsx,
  children,
}: {
  readonly enabled: boolean;
  readonly xlsx: boolean;
  readonly children: ReactNode;
}) {
  return (
    <OperationsContext.Provider value={{ enabled, xlsx }}>{children}</OperationsContext.Provider>
  );
}

export function useOperationsSettings() {
  return useContext(OperationsContext);
}
