import { describe, expect, it } from 'vitest';
import { validateArgs, ValidationError } from '../../src/core/tools/ToolValidator.js';

const schema = {
  type: 'object',
  required: ['orderId', 'amount', 'options'],
  properties: {
    orderId: { type: 'string', minLength: 2, maxLength: 20 },
    amount: { type: 'number', minimum: 0, maximum: 1000 },
    count: { type: 'integer', minimum: 1 },
    options: {
      type: 'object',
      required: ['notify'],
      properties: {
        notify: { type: 'boolean' },
        channel: { type: 'string', enum: ['email', 'sms'] },
        tags: { type: 'array', items: { type: 'string', maxLength: 10 } },
      },
    },
  },
};

const validArgs = {
  orderId: 'ORDER-1',
  amount: 99.5,
  count: 2,
  options: { notify: true, channel: 'email', tags: ['refund'] },
};

describe('ToolValidator', () => {
  it('accepts valid nested arguments and unknown optional properties', () => {
    expect(() => validateArgs({ ...validArgs, extra: true }, schema)).not.toThrow();
  });

  it.each([
    [{ orderId: 'A' }, 'orderId'],
    [{ amount: -1 }, 'amount'],
    [{ amount: 1001 }, 'amount'],
    [{ count: 1.5 }, 'count'],
    [{ options: { notify: 'yes' } }, 'options.notify'],
    [{ options: { notify: true, channel: 'phone' } }, 'options.channel'],
    [{ options: { notify: true, tags: ['too-long-tag-value'] } }, 'options.tags[0]'],
  ])('rejects invalid arguments with a field path', (args, field) => {
    expect.assertions(2);
    try {
      validateArgs({ ...validArgs, ...args }, schema);
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).path).toBe(field);
    }
  });

  it('treats null as missing for required fields', () => {
    expect(() => validateArgs({ ...validArgs, orderId: null }, schema)).toThrow(/为必填项/);
  });

  it('rejects non-object root arguments', () => {
    expect(() => validateArgs([] as unknown as Record<string, unknown>, schema)).toThrow(
      /应为对象/,
    );
  });
});
