import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'json-summary', 'html'],
      reportOnFailure: true,
      reportsDirectory: './coverage',
      include: [
        'src/core/rag/Chunker.ts',
        'src/core/rag/RetrieveService.ts',
        'src/core/tools/ToolValidator.ts',
        'src/core/guardrail/GuardrailService.ts',
        'src/core/trace/TraceService.ts',
        'src/core/eval/EvalService.ts',
      ],
      exclude: ['**/*.d.ts', '**/node_modules/**'],
      thresholds: {
        statements: 60,
        branches: 60,
        functions: 60,
        lines: 60,
      },
    },
  },
});
