/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 演示模式开关：1 启用内置数据集，不请求真实后端 */
  readonly VITE_DEMO_MODE?: string;
  /** 部署子路径，如 /agentops-platform/ */
  readonly VITE_BASE?: string;
  /** 演示节奏倍率，默认 1，调大放慢 */
  readonly VITE_DEMO_SPEED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
