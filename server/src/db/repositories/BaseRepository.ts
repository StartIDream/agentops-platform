import { db } from '../client.js';

export type RepositoryRow = Record<string, unknown>;

/** 统一封装 better-sqlite3 调用，Repository 子类只暴露具名业务方法。 */
export abstract class BaseRepository {
  protected queryAll<T = RepositoryRow>(sql: string, ...params: unknown[]): T[] {
    return db.prepare(sql).all(...params) as T[];
  }

  protected queryOne<T = RepositoryRow>(sql: string, ...params: unknown[]): T | undefined {
    return db.prepare(sql).get(...params) as T | undefined;
  }

  protected execute(
    sql: string,
    ...params: unknown[]
  ): { changes: number; lastInsertRowid: number | bigint } {
    return db.prepare(sql).run(...params);
  }

  protected execSql(sql: string): void {
    db.exec(sql);
  }

  /** 在一个 SQLite 事务内执行 fn，任一步骤抛错则整体回滚。 */
  protected transaction<T>(fn: () => T): T {
    return db.transaction(fn)();
  }
}
