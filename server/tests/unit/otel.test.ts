import { describe, expect, it } from 'vitest';
import { outboundTraceparent, otelEnabled } from '../../src/observability/otel.js';

const VALID = /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[1f]$/i;

describe('OTel / W3C traceparent（阶段 D）', () => {
  it('未配置 OTLP endpoint 时 started=false，纯透传模式', () => {
    expect(otelEnabled()).toBe(false);
  });

  it('无入站 header 时生成合法 sampled traceparent', () => {
    const tp = outboundTraceparent(undefined);
    expect(tp).toMatch(VALID);
    expect(tp.endsWith('-01')).toBe(true);
  });

  it('透传合法的入站 traceparent（保留 Java 注入的 traceId）', () => {
    const incoming = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
    expect(outboundTraceparent(incoming)).toBe(incoming);
  });

  it('非法或数组 header 时重新生成，绝不透传污染链路', () => {
    expect(outboundTraceparent('garbage')).toMatch(VALID);
    expect(outboundTraceparent(['a', 'b'])).toMatch(VALID);
    expect(outboundTraceparent(`00-${'a'.repeat(32)}-${'b'.repeat(16)}-00`)).toMatch(VALID);
  });

  it('每次生成的 traceId 不同（随机性）', () => {
    const a = outboundTraceparent();
    const b = outboundTraceparent();
    expect(a).not.toBe(b);
  });
});
