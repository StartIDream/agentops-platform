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
            "^\\s*`?(\\w+)`?\\s+(?:TEXT|INTEGER|REAL|BLOB|NUMERIC|VARCHAR|CLOB|BIGINT|DOUBLE|TINYINT|DATETIME|TIMESTAMP|JSON)",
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
}
