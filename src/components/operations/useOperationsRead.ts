'use client';

import { useEffect, useState } from 'react';

export function useOperationsRead<T>(url: string, version = 0) {
  const [result, setResult] = useState<{ url: string; version: number; data?: T; error?: true }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void fetch(url, { signal: request.signal, cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Request failed');
        const data = (await response.json()) as T;
        if (!request.signal.aborted) setResult({ url, version, data });
      })
      .catch(() => {
        if (!request.signal.aborted) setResult({ url, version, error: true });
      });
    return () => request.abort();
  }, [url, version, attempt]);
  return {
    result: result?.url === url && result.version === version ? result : undefined,
    retry: () => setAttempt((previous) => previous + 1),
  };
}
