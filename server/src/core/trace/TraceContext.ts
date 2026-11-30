import { AsyncLocalStorage } from 'node:async_hooks';

export interface TraceContextValue {
  traceId: string;
  tenantId: string;
  /** 当前活跃 Span 的 id，用于父子关系；由 Tracer.run() 维护 */
  currentSpanId?: string;
}

export const traceStorage = new AsyncLocalStorage<TraceContextValue>();

export function currentTrace(): TraceContextValue | undefined {
  return traceStorage.getStore();
}
