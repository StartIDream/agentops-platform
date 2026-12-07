/**
 * 轻量 JSON Schema 校验器（覆盖 Function Calling 常用子集）
 * 支持 type / required / properties / enum / minimum / maximum / minLength / maxLength / items
 * 不引入 ajv 依赖，面试时可讲清原理。
 */
export class ValidationError extends Error {
  constructor(
    public path: string,
    message: string,
  ) {
    super(`${path || '参数'}: ${message}`);
    this.name = 'ValidationError';
  }
}

type Schema = {
  type?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  items?: Schema;
  description?: string;
};

export function validateArgs(args: Record<string, unknown>, schema: Schema, path = ''): void {
  if (schema.type === 'object') {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new ValidationError(path, '应为对象');
    }
    for (const key of schema.required ?? []) {
      if (!(key in args) || args[key] === undefined || args[key] === null) {
        throw new ValidationError(join(path, key), '为必填项');
      }
    }
    for (const [key, value] of Object.entries(args)) {
      const sub = schema.properties?.[key];
      if (sub) validateValue(value, sub, join(path, key));
    }
    return;
  }
  validateValue(args, schema, path);
}

function validateValue(value: unknown, schema: Schema, path: string): void {
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') throw new ValidationError(path, '应为字符串');
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        throw new ValidationError(path, `长度不能小于 ${schema.minLength}`);
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        throw new ValidationError(path, `长度不能大于 ${schema.maxLength}`);
      }
      break;
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || Number.isNaN(value))
        throw new ValidationError(path, '应为数字');
      if (schema.type === 'integer' && !Number.isInteger(value))
        throw new ValidationError(path, '应为整数');
      if (schema.minimum !== undefined && value < schema.minimum) {
        throw new ValidationError(path, `不能小于 ${schema.minimum}`);
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        throw new ValidationError(path, `不能大于 ${schema.maximum}`);
      }
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') throw new ValidationError(path, '应为布尔值');
      break;
    case 'object':
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new ValidationError(path, '应为对象');
      }
      for (const key of schema.required ?? []) {
        if (
          !(key in value) ||
          (value as Record<string, unknown>)[key] === undefined ||
          (value as Record<string, unknown>)[key] === null
        ) {
          throw new ValidationError(join(path, key), '为必填项');
        }
      }
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        const sub = schema.properties?.[key];
        if (sub) validateValue(item, sub, join(path, key));
      }
      break;
    case 'array':
      if (!Array.isArray(value)) throw new ValidationError(path, '应为数组');
      if (schema.items)
        value.forEach((v, i) => validateValue(v, schema.items!, join(path, `[${i}]`)));
      break;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    throw new ValidationError(path, `必须是以下值之一: ${schema.enum.join(', ')}`);
  }
}

function join(path: string, key: string): string {
  if (!path) return key;
  // 数组下标（如 [0]）直接拼接，不加点，保持 a.b[0] 形式
  return key.startsWith('[') ? `${path}${key}` : `${path}.${key}`;
}
