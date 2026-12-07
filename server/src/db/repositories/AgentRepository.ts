import type { Agent, AgentVersion } from '../../types/index.js';
import { BaseRepository } from './BaseRepository.js';

const AGENT_UPDATE_COLUMNS = new Set([
  'name',
  'description',
  'mode',
  'model_provider',
  'model_name',
  'temperature',
  'max_tokens',
  'system_prompt',
  'workflow_dag',
  'guardrail_config',
  'memory_enabled',
  'fallback_agent_id',
  'status',
]);

export interface CreateAgentInput {
  id: string;
  tenantId: string;
  name: string;
  description?: string | null;
  mode?: string;
  modelProvider?: string;
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  guardrailConfig?: string;
}

export interface ModelPricing {
  model_name: string;
  cost_per_million_input: number;
  cost_per_million_output: number;
}

/** agents / agent_versions / model_configs 的数据访问边界。 */
class AgentRepository extends BaseRepository {
  list(tenantId: string): Agent[] {
    return this.queryAll<Agent>(
      'SELECT * FROM agents WHERE tenant_id = ? ORDER BY updated_at DESC',
      tenantId,
    );
  }

  get(id: string): Agent | undefined {
    return this.queryOne<Agent>('SELECT * FROM agents WHERE id = ?', id);
  }

  getForTenant(id: string, tenantId: string): Agent | undefined {
    return this.queryOne<Agent>(
      'SELECT * FROM agents WHERE id = ? AND tenant_id = ?',
      id,
      tenantId,
    );
  }

  exists(id: string, tenantId: string): boolean {
    return Boolean(
      this.queryOne('SELECT id FROM agents WHERE id = ? AND tenant_id = ?', id, tenantId),
    );
  }

  create(input: CreateAgentInput): void {
    this.execute(
      `INSERT INTO agents
      (id, tenant_id, name, description, mode, model_provider, model_name,
       temperature, max_tokens, system_prompt, guardrail_config, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      input.id,
      input.tenantId,
      input.name,
      input.description ?? null,
      input.mode ?? 'react',
      input.modelProvider ?? 'openai',
      input.modelName ?? null,
      input.temperature ?? 0.3,
      input.maxTokens ?? 4096,
      input.systemPrompt ?? '',
      input.guardrailConfig ?? '{}',
    );
  }

  update(id: string, tenantId: string, fields: Record<string, unknown>): number {
    const entries = Object.entries(fields).filter(([key]) => AGENT_UPDATE_COLUMNS.has(key));
    if (!entries.length) return 0;
    const sets = [...entries.map(([key]) => `${key} = ?`), "updated_at = datetime('now')"];
    return this.execute(
      `UPDATE agents SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`,
      ...entries.map(([, value]) => value),
      id,
      tenantId,
    ).changes;
  }

  remove(id: string, tenantId: string): number {
    return this.execute('DELETE FROM agents WHERE id = ? AND tenant_id = ?', id, tenantId).changes;
  }

  listVersions(agentId: string): AgentVersion[] {
    return this.queryAll<AgentVersion>(
      'SELECT * FROM agent_versions WHERE agent_id = ? ORDER BY version_no DESC',
      agentId,
    );
  }

  getVersion(agentId: string, versionId: string, tenantId = 'demo'): AgentVersion | undefined {
    return this.queryOne<AgentVersion>(
      `SELECT v.* FROM agent_versions v
      JOIN agents a ON a.id = v.agent_id
      WHERE v.id = ? AND v.agent_id = ? AND a.tenant_id = ?`,
      versionId,
      agentId,
      tenantId,
    );
  }

  getActiveVersion(agentId: string): AgentVersion | undefined {
    return this.queryOne<AgentVersion>(
      'SELECT * FROM agent_versions WHERE agent_id = ? AND is_active = 1',
      agentId,
    );
  }

  /** 读取活跃版本的工具 / RAG 配置（ragRouter 的配置读写共用）。 */
  getActiveVersionConfig(
    agentId: string,
    tenantId: string,
  ): { id: string; tools_config: string; rag_config: string } | undefined {
    return this.queryOne<{ id: string; tools_config: string; rag_config: string }>(
      `SELECT id, tools_config, rag_config FROM agent_versions
        WHERE agent_id = ? AND tenant_id = ? AND is_active = 1`,
      agentId,
      tenantId,
    );
  }

  /** 写入 is_active=1 的版本：新建 Agent 的初始版本，或种子 Agent 补齐活跃版本。 */
  createActiveVersion(input: {
    id: string;
    agentId: string;
    tenantId: string;
    versionNo: number;
    systemPrompt: string;
    publishedAt?: boolean;
  }): void {
    this.execute(
      `INSERT INTO agent_versions
      (id, agent_id, tenant_id, version_no, system_prompt, tools_config, rag_config,
       is_active, created_at, published_at)
      VALUES (?, ?, ?, ?, ?, '[]', '{}', 1, datetime('now'),
        CASE WHEN ? THEN datetime('now') ELSE NULL END)`,
      input.id,
      input.agentId,
      input.tenantId,
      input.versionNo,
      input.systemPrompt,
      input.publishedAt ? 1 : 0,
    );
  }

  createVersion(input: {
    id: string;
    agentId: string;
    tenantId: string;
    versionNo: number;
    systemPrompt: string;
    toolsConfig?: string;
    ragConfig?: string;
    modelConfig?: string;
  }): void {
    this.execute(
      `INSERT INTO agent_versions
      (id, agent_id, tenant_id, version_no, system_prompt, tools_config, rag_config,
       model_config, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`,
      input.id,
      input.agentId,
      input.tenantId,
      input.versionNo,
      input.systemPrompt,
      input.toolsConfig ?? '[]',
      input.ragConfig ?? '{}',
      input.modelConfig ?? '{}',
    );
  }

  maxVersionNo(agentId: string): number {
    return Number(
      this.queryOne<{ n: number }>(
        'SELECT MAX(version_no) AS n FROM agent_versions WHERE agent_id = ?',
        agentId,
      )?.n ?? 0,
    );
  }

  updateVersionConfig(id: string, toolsConfig: string, ragConfig: string): void {
    this.execute(
      'UPDATE agent_versions SET tools_config = ?, rag_config = ? WHERE id = ?',
      toolsConfig,
      ragConfig,
      id,
    );
  }

  /** 创建 Agent 及其初始活跃版本（事务，任一步失败整体回滚）。 */
  createWithInitialVersion(input: CreateAgentInput, versionId: string): void {
    this.transaction(() => {
      this.create(input);
      this.createActiveVersion({
        id: versionId,
        agentId: input.id,
        tenantId: input.tenantId,
        versionNo: 1,
        systemPrompt: input.systemPrompt ?? '',
      });
    });
  }

  publishVersion(agentId: string, versionId: string): void {
    this.transaction(() => {
      this.execute('UPDATE agent_versions SET is_active = 0 WHERE agent_id = ?', agentId);
      this.execute(
        "UPDATE agent_versions SET is_active = 1, published_at = datetime('now') WHERE id = ?",
        versionId,
      );
      this.execute(
        "UPDATE agents SET status = 'published', updated_at = datetime('now') WHERE id = ?",
        agentId,
      );
    });
  }

  updateGuardrailConfig(id: string, tenantId: string, config: string): number {
    return this.execute(
      "UPDATE agents SET guardrail_config = ?, updated_at = datetime('now') WHERE id = ? AND tenant_id = ?",
      config,
      id,
      tenantId,
    ).changes;
  }

  listModelPricing(): ModelPricing[] {
    return this
      .queryAll<ModelPricing>(`SELECT model_name, cost_per_million_input, cost_per_million_output
      FROM model_configs WHERE enabled = 1`);
  }
}

export const agentRepository = new AgentRepository();
