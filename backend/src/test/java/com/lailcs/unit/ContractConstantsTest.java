package com.lailcs.unit;

import com.lailcs.common.DbErrors;
import com.lailcs.common.TaskState;
import com.lailcs.common.Classes;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.postgresql.util.PSQLException;
import org.postgresql.util.PSQLState;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 存储过程错误码翻译 + 密码哈希 + 类别常量 + 亩换算。
 *
 * <p>放在一个类里是因为这几项都是"纯函数、无 IO"的契约常量，一起跑最快。
 */
class ContractConstantsTest {

    private static DataAccessResourceFailureException pgError(String message) {
        PSQLException pg = new PSQLException(message, PSQLState.UNKNOWN_STATE);
        return new DataAccessResourceFailureException(message, pg);
    }

    @Test
    @DisplayName("VERSION_CONFLICT → 409 / VERSION_CONFLICT（乐观锁）")
    void versionConflict() {
        var e = DbErrors.translate(pgError("ERROR: VERSION_CONFLICT\n  Where: PL/pgSQL function sp_commit_version"));
        assertNotNull(e);
        assertEquals(409, e.getStatus());
        assertEquals("VERSION_CONFLICT", e.getCode());
    }

    @Test
    @DisplayName("GEOMETRY_INVALID → 422 / GEOMETRY_INVALID")
    void geometryInvalid() {
        var e = DbErrors.translate(pgError("ERROR: GEOMETRY_INVALID: self-intersection"));
        assertNotNull(e);
        assertEquals(422, e.getStatus());
        assertEquals("GEOMETRY_INVALID", e.getCode());
    }

    @Test
    @DisplayName("VALIDATION_ERROR → 422，且消息里带上存储过程给的细节")
    void validationError() {
        var e = DbErrors.translate(pgError("ERROR: VALIDATION_ERROR: class_id 必须 1..7"));
        assertNotNull(e);
        assertEquals(422, e.getStatus());
        assertEquals("VALIDATION_ERROR", e.getCode());
        assertTrue(e.getMessage().contains("class_id"), "应保留细节: " + e.getMessage());
    }

    @Test
    @DisplayName("NOT_FOUND → 404")
    void notFound() {
        var e = DbErrors.translate(pgError("ERROR: NOT_FOUND"));
        assertNotNull(e);
        assertEquals(404, e.getStatus());
        assertEquals("NOT_FOUND", e.getCode());
    }

    @Test
    @DisplayName("认不出的数据库异常返回 null，交给 500，不能伪装成业务错误")
    void unknownStaysInternal() {
        assertNull(DbErrors.translate(pgError("ERROR: could not connect to server")));
        assertNull(DbErrors.translate(new DataAccessResourceFailureException("boom")));
    }

    @Test
    @DisplayName("BCrypt 轮数 12，同一口令两次哈希不同但都能验证通过")
    void bcrypt() {
        BCryptPasswordEncoder encoder = new BCryptPasswordEncoder(12);
        String hash1 = encoder.encode("admin123");
        String hash2 = encoder.encode("admin123");
        assertTrue(hash1.startsWith("$2a$12$") || hash1.startsWith("$2b$12$"), hash1);
        assertFalse(hash1.equals(hash2), "salt 必须随机");
        assertTrue(encoder.matches("admin123", hash1));
        assertFalse(encoder.matches("admin1234", hash1));
    }

    @Test
    @DisplayName("7 个类别：id 连续、颜色与契约 §2.3 一致、8 不是合法类别")
    void classes() {
        assertEquals(7, Classes.NUM_CLASSES);
        for (int id = 1; id <= 7; id++) {
            assertTrue(Classes.isValid(id), "class " + id + " 应合法");
            assertNotNull(Classes.cnName(id));
            assertTrue(Classes.color(id).matches("#[0-9A-Fa-f]{6}"), "颜色格式: " + Classes.color(id));
        }
        assertFalse(Classes.isValid(0));
        assertFalse(Classes.isValid(8), "8=vehicle 是 AIC 体系，课设永不产出");
        assertEquals("建筑", Classes.cnName(2));
        assertEquals("#E53935", Classes.color(2));
    }

    @Test
    @DisplayName("亩换算：1 m² ≈ 0.0015 亩（666.6667 m²/亩）")
    void muConversion() {
        assertEquals(1.0, 666.6667 * Classes.MU_PER_M2, 1e-6);
        assertEquals(0.0015, 1.0 * Classes.MU_PER_M2, 1e-4);
    }

    @Test
    @DisplayName("状态机常量覆盖契约的六个状态")
    void statesCovered() {
        assertEquals(6, TaskState.TRANSITIONS.size());
        assertTrue(TaskState.TRANSITIONS.containsKey("pending"));
        assertTrue(TaskState.TRANSITIONS.containsKey("done"));
    }
}
