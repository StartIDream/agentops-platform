import { db } from '../client.js';

export interface ModelPricing {
  costPerMillionInput: number;
  costPerMillionOutput: number;
}

export interface UsageForCost {
  promptTokens: number;
  completionTokens: number;
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const FALLBACK_PRICING: ModelPricing = {
  costPerMillionInput: numberEnv('MODEL_COST_PER_MILLION_INPUT', 0.15),
  costPerMillionOutput: numberEnv('MODEL_COST_PER_MILLION_OUTPUT', 0.6),
};

/** 模型计价 Repository：优先读取 model_configs，未配置时降级到环境变量/内置演示价。 */
export const modelPricingRepository = {
  get(modelName: string | null | undefined, tenantId = 'demo'): ModelPricing {
    if (!modelName) return FALLBACK_PRICING;
    const row = db
      .prepare(
        `
      SELECT cost_per_million_input AS input, cost_per_million_output AS output
      FROM model_configs
      WHERE model_name = ? AND (tenant_id = ? OR tenant_id = 'demo') AND enabled = 1
      ORDER BY CASE WHEN tenant_id = ? THEN 0 ELSE 1 END
      LIMIT 1
    `,
      )
      .get(modelName, tenantId, tenantId) as { input: number; output: number } | undefined;
    if (!row) return FALLBACK_PRICING;
    return {
      costPerMillionInput: Number(row.input) || 0,
      costPerMillionOutput: Number(row.output) || 0,
    };
  },
};

/** 按每百万 Token 单价计算人民币成本，结果保留 6 位小数。 */
export function calculateCostCny(
  usage: UsageForCost,
  pricing: ModelPricing = FALLBACK_PRICING,
): number {
  const input = (usage.promptTokens / 1_000_000) * pricing.costPerMillionInput;
  const output = (usage.completionTokens / 1_000_000) * pricing.costPerMillionOutput;
  return Number((input + output).toFixed(6));
}
