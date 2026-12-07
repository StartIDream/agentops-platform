import { beforeAll, describe, expect, it } from 'vitest';
import { initDb } from '../../src/db/client.js';
import {
  calculateCostCny,
  modelPricingRepository,
} from '../../src/db/repositories/ModelPricingRepository.js';

beforeAll(() => initDb());

describe('模型成本计算', () => {
  it('按每百万 Token 的输入/输出单价分别计费', () => {
    expect(
      calculateCostCny(
        { promptTokens: 1_000_000, completionTokens: 500_000 },
        { costPerMillionInput: 1, costPerMillionOutput: 2 },
      ),
    ).toBe(2);
  });

  it('小额用量保留六位小数，避免看板归零', () => {
    expect(
      calculateCostCny(
        { promptTokens: 1_200, completionTokens: 300 },
        { costPerMillionInput: 1, costPerMillionOutput: 2 },
      ),
    ).toBe(0.0018);
  });

  it('从 model_configs 读取已知模型定价', () => {
    const pricing = modelPricingRepository.get('gpt-4o-mini');
    expect(pricing.costPerMillionInput).toBeGreaterThan(0);
    expect(pricing.costPerMillionOutput).toBeGreaterThan(0);
  });

  it('未知模型降级到非零演示定价', () => {
    const pricing = modelPricingRepository.get('unknown/model');
    expect(pricing.costPerMillionInput + pricing.costPerMillionOutput).toBeGreaterThan(0);
  });
});
