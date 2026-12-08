package com.agentops.common;

/** 业务异常：错误码与 Node 侧 ApiError 对齐（401/403/404/422/429/500）。 */
public class BizException extends RuntimeException {

    private final int code;

    public BizException(int code, String message) {
        super(message);
        this.code = code;
    }

    public int getCode() {
        return code;
    }

    public static BizException unauthorized(String message) {
        return new BizException(401, message);
    }

    public static BizException forbidden(String message) {
        return new BizException(403, message);
    }

    public static BizException notFound(String message) {
        return new BizException(404, message);
    }

    public static BizException unprocessable(String message) {
        return new BizException(422, message);
    }

    public static BizException tooMany(String message) {
        return new BizException(429, message);
    }
}
