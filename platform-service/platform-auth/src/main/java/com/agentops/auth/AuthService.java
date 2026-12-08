package com.agentops.auth;

import org.springframework.stereotype.Service;

import com.agentops.common.BizException;

/** 登录：BCrypt 校验（与 Node 侧 bcryptjs 哈希兼容），签发 JWT。 */
@Service
public class AuthService {

    private final UserMapper userMapper;
    private final JwtTokenService jwt;
    private final org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder encoder =
            new org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder();

    public AuthService(UserMapper userMapper, JwtTokenService jwt) {
        this.userMapper = userMapper;
        this.jwt = jwt;
    }

    public String login(String username, String password) {
        User user = userMapper.findActiveByUsername(username);
        if (user == null || !encoder.matches(password, user.getPasswordHash())) {
            throw BizException.unauthorized("用户名或密码错误");
        }
        return jwt.issue(user.getUsername(), user.getRole() == null ? "agent" : user.getRole());
    }
}
