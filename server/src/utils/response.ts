import type { Response } from 'express';
import { nanoid } from 'nanoid';
import type { ApiResponse } from '../types/index.js';

export function ok<T>(res: Response, data: T, message = 'ok'): void {
  const body: ApiResponse<T> = {
    code: 0,
    message,
    data,
    requestId: nanoid(12),
    timestamp: new Date().toISOString(),
  };
  res.status(200).json(body);
}

export function fail(res: Response, code: number, httpStatus: number, message: string): void {
  const body: ApiResponse<null> = {
    code,
    message,
    data: null,
    requestId: nanoid(12),
    timestamp: new Date().toISOString(),
  };
  res.status(httpStatus).json(body);
}
