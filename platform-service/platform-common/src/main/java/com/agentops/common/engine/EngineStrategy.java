package com.agentops.common.engine;

/** 策略模式：Node 自研引擎与 LangGraph 引擎可运行时切换，对应 AGENT_ENGINE。 */
public interface EngineStrategy {

    String name();

    String chatPath();

    boolean healthCheck();
}
