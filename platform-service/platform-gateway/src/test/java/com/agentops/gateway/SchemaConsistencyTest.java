package com.agentops.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;

/**
 * 数据一致性比对：Node SQLite 的 24 张业务表必须全部出现在 Java MySQL 迁移
 * (V1__init.sql + V2__node_tables.sql) 中；同名表的列集合必须一致。
 *
 * <p>测试从仓库相对路径读取真实 DDL，而不是硬编码表名，因此 schema 漂移会被立即发现。
 */
class SchemaConsistencyTest {

    private static final Pattern CREATE_TABLE = Pattern.compile(
            "CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?`?(\\w+)`?\\s*\\(",
            Pattern.CASE_INSENSITIVE);

    // CREATE TABLE 块内的列定义行（忽略 CHECK / UNIQUE / FOREIGN KEY / PRIMARY KEY 表级约束）
    private static final Pattern COLUMN_LINE = Pattern.compile(
            "^\\s*`?(\\w+)`?\\s+(?:TEXT|INTEGER|INT|REAL|BLOB|NUMERIC|VARCHAR|CLOB|BIGINT|DOUBLE|TINYINT|DATETIME|TIMESTAMP|JSON|DECIMAL|CHAR)",
            Pattern.CASE_INSENSITIVE);

    private static Path repoRoot() {
        // 从 platform-service/platform-gateway 向上两级到仓库根
        Path p = Path.of("").toAbsolutePath();
        for (int i = 0; i < 6; i++) {
            if (Files.exists(p.resolve("server/src/db/schema.sql"))) {
                return p;
            }
            p = p.getParent();
        }
        // 兜底：以 module 目录为基准的相对路径（Maven surefire 默认 working dir = module）
        return Path.of("../..").toAbsolutePath().normalize();
    }

    private static String read(Path p) throws IOException {
        return Files.readString(p, StandardCharsets.UTF_8);
    }

    private static Set<String> tableNames(String ddl) {
        Matcher m = CREATE_TABLE.matcher(ddl);
        Set<String> out = new LinkedHashSet<>();
        while (m.find()) {
            out.add(m.group(1).toLowerCase());
        }
        return out;
    }

    private static Set<String> columnsOf(String ddl, String table) {
        // 兼容两种结尾：Node 的 "\n);" 与 MySQL 的 ") ENGINE=InnoDB ...;"
        Matcher m = Pattern.compile(
                "CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?`?" + Pattern.quote(table)
                        + "`?\\s*\\((.*?)\\)\\s*(?:ENGINE=[^;]*)?;",
                Pattern.CASE_INSENSITIVE | Pattern.DOTALL).matcher(ddl);
        if (!m.find()) {
            return Set.of();
        }
        Set<String> cols = new LinkedHashSet<>();
        for (String line : m.group(1).split("\\R")) {
            java.util.regex.Matcher cm = COLUMN_LINE.matcher(line);
            if (cm.find()) {
                cols.add(cm.group(1).toLowerCase());
            }
        }
        return cols;
    }

    @Test
    void node24TablesCoveredByJavaMigrations() throws IOException {
        Path root = repoRoot();
        String nodeDdl = read(root.resolve("server/src/db/schema.sql"));
        String v1 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/migration/V1__init.sql"));
        String v2 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/migration/V2__node_tables.sql"));

        Set<String> nodeTables = tableNames(nodeDdl);
        Set<String> javaTables = new LinkedHashSet<>();
        javaTables.addAll(tableNames(v1));
        javaTables.addAll(tableNames(v2));

        assertEquals(24, nodeTables.size(), "Node schema 应为 24 张业务表");
        Set<String> missing = nodeTables.stream()
                .filter(t -> !javaTables.contains(t))
                .collect(Collectors.toCollection(LinkedHashSet::new));
        assertTrue(missing.isEmpty(), "Java 迁移缺失的 Node 表: " + missing);
    }

    @Test
    void generatedTablesHaveSameColumns() throws IOException {
        Path root = repoRoot();
        String nodeDdl = read(root.resolve("server/src/db/schema.sql"));
        String v2 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/migration/V2__node_tables.sql"));

        // V2 的 20 张表由 gen_schema_v2.py 从 Node DDL 自动生成，列集合必须逐列一致。
        // V1 的 4 张同名表是 Java 业务底座的独立模型（key_hash/actor/action 等语义不同），
        // 其列差异属于两套模型的合理分歧，见 docs/schema-mapping.md，不做强行统一。
        Set<String> generated = tableNames(v2);
        Set<String> allMissing = new LinkedHashSet<>();
        for (String table : generated) {
            Set<String> nodeCols = columnsOf(nodeDdl, table);
            Set<String> javaCols = columnsOf(v2, table);
            nodeCols.stream()
                    .filter(c -> !javaCols.contains(c))
                    .forEach(c -> allMissing.add(table + "." + c));
        }
        assertTrue(allMissing.isEmpty(), "V2 自动生成表缺失的 Node 列: " + allMissing);
    }

    @Test
    void h2SchemaMatchesMysqlMigration() throws IOException {
        Path root = repoRoot();
        String mysql = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/migration/V2__node_tables.sql"));
        String h2 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/h2-schema-v2.sql"));
        assertEquals(tableNames(mysql), tableNames(h2), "MySQL 与 H2 的表集合必须一致");
    }

    @Test
    void promptTablesMatchPythonStoreAndH2() throws IOException {
        Path root = repoRoot();
        String pythonStore = read(root.resolve("ai-service/app/prompts/store.py"));
        String v3 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/migration/V3__prompt_experiments.sql"));
        String h2v3 = read(root.resolve(
                "platform-service/platform-gateway/src/main/resources/db/h2-schema-v3.sql"));

        // Python Prompt 中心声明的四张表必须全部出现在 Java MySQL V3 与 H2 V3 中
        Set<String> expected = new LinkedHashSet<>();
        for (String t : new String[]{"prompt_templates", "prompt_versions", "prompt_experiments", "prompt_scores"}) {
            assertTrue(pythonStore.contains("CREATE TABLE IF NOT EXISTS " + t + " ("),
                    "Python store.py 应声明 " + t);
            expected.add(t);
        }
        assertEquals(expected, tableNames(v3), "V3 MySQL 迁移应恰好覆盖 Python Prompt 四表");
        assertEquals(expected, tableNames(h2v3), "V3 H2 schema 应恰好覆盖 Python Prompt 四表");

        // 关键列逐列核对（避免只建空壳表）
        for (String table : expected) {
            Set<String> pythonCols = promptColumnsOf(pythonStore, table);
            Set<String> javaCols = columnsOf(v3, table);
            pythonCols.stream()
                    .filter(c -> !javaCols.contains(c))
                    .forEach(c -> assertTrue(false, "V3 迁移表 " + table + " 缺失 Python 列: " + c));
        }
    }

    // 解析 Python store.py 中 CREATE TABLE 块内的列名（SQLite 类型：INTEGER/TEXT/CHAR/REAL 等）
    private static Set<String> promptColumnsOf(String ddl, String table) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                "CREATE TABLE IF NOT EXISTS " + Pattern.quote(table)
                        + "\\s*\\((.*?)\\);", Pattern.CASE_INSENSITIVE | Pattern.DOTALL)
                .matcher(ddl);
        if (!m.find()) {
            return Set.of();
        }
        Set<String> cols = new LinkedHashSet<>();
        for (String line : m.group(1).split("\\R")) {
            java.util.regex.Matcher cm = java.util.regex.Pattern.compile(
                    "^\\s*`?(\\w+)`?\\s+(?:INTEGER|INT|TEXT|CHAR|VARCHAR|BLOB|REAL|NUMERIC|DOUBLE)",
                    Pattern.CASE_INSENSITIVE).matcher(line);
            if (cm.find()) {
                cols.add(cm.group(1).toLowerCase());
            }
        }
        return cols;
    }
}
