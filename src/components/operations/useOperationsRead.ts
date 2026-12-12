'use client';

import { useEffect, useState } from 'react';

export function useOperationsRead<T>(url: string | null, version = 0) {
  const [result, setResult] = useState<{
    url: string;
    version: number;
    attempt: number;
    data?: T;
    error?: true;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    const request = new AbortController();
    void fetch(url, { signal: request.signal, cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Request failed');
        const data = (await response.json()) as T;
        if (!request.signal.aborted) setResult({ url, version, attempt, data });
      })
      .catch(() => {
        if (!request.signal.aborted) setResult({ url, version, attempt, error: true });
      });
    return () => request.abort();
  }, [url, version, attempt]);
  return {
    result:
      url && result?.url === url && result.version === version && result.attempt === attempt
        ? result
        : undefined,
    retry: () => setAttempt((previous) => previous + 1),
  };
}
