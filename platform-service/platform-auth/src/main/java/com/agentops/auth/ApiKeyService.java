package com.agentops.auth;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;

import org.springframework.stereotype.Service;

/** API Key：数据库只存 SHA-256 摘要，明文仅以 ak_ 前缀交给调用方。 */
@Service
public class ApiKeyService {

    public static String sha256(String raw) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static boolean validFormat(String raw) {
        return raw != null && raw.startsWith("ak_") && raw.length() >= 16;
    }

    /** 供 MyBatis-Plus 查询使用的过期判断，与 Node 侧 api_keys 表语义一致。 */
    public static boolean notExpired(LocalDateTime expiresAt) {
        return expiresAt == null || expiresAt.isAfter(LocalDateTime.now());
    }
}
