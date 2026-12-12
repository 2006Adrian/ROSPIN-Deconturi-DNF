const OPERATIONS_EVENTS = ['READY_DATABASE_UNAVAILABLE', 'READY_STORAGE_UNAVAILABLE'] as const;
type OperationsEvent = (typeof OPERATIONS_EVENTS)[number];

export function logOperationsWarning(event: OperationsEvent): void {
  if (!OPERATIONS_EVENTS.includes(event)) return;
  console.warn(JSON.stringify({ level: 'warn', event, timestamp: new Date().toISOString() }));
}
