package com.lailcs.unit;

import com.lailcs.common.ApiException;
import com.lailcs.common.TaskState;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 任务状态机（契约 §2.2 的六态图 + 各状态允许操作矩阵）。
 *
 * <p>状态机是"全后端唯一的写入口守卫"：任何绕过 {@link TaskState} 直接改 tasks.status 的代码
 * 都会让 P0 验收里的"非法操作返回 409"失效，所以这里把矩阵钉死。
 */
class TaskStateTest {

    @Test
    @DisplayName("合法迁移：pending→uploading→inferring→reviewing→done")
    void happyPath() {
        assertTrue(TaskState.canTransition(TaskState.PENDING, TaskState.UPLOADING));
        assertTrue(TaskState.canTransition(TaskState.UPLOADING, TaskState.INFERRING));
        assertTrue(TaskState.canTransition(TaskState.INFERRING, TaskState.REVIEWING));
        assertTrue(TaskState.canTransition(TaskState.REVIEWING, TaskState.DONE));
    }

    @Test
    @DisplayName("非法迁移：done 是终态，pending 不能直接跳到 done")
    void illegalTransitions() {
        assertFalse(TaskState.canTransition(TaskState.DONE, TaskState.REVIEWING));
        assertFalse(TaskState.canTransition(TaskState.PENDING, TaskState.DONE));
        assertFalse(TaskState.canTransition(TaskState.PENDING, TaskState.INFERRING));
        assertTrue(TaskState.TRANSITIONS.get(TaskState.DONE).isEmpty());
    }

    @Test
    @DisplayName("推理失败可重试：inferring→failed→{inferring,pending}")
    void retryPath() {
        assertTrue(TaskState.canTransition(TaskState.INFERRING, TaskState.FAILED));
        assertTrue(TaskState.canTransition(TaskState.FAILED, TaskState.INFERRING));
        assertTrue(TaskState.canTransition(TaskState.FAILED, TaskState.PENDING));
        assertTrue(TaskState.canTransition(TaskState.UPLOADING, TaskState.INFERRING));
        // failed 不能直接回到 uploading（要么重试推理，要么改回 pending 重新上传）
        assertFalse(TaskState.canTransition(TaskState.FAILED, TaskState.UPLOADING));
    }

    @Test
    @DisplayName("取消推理：inferring→uploading（回到可再次启动的状态）")
    void cancelPath() {
        assertTrue(TaskState.canTransition(TaskState.INFERRING, TaskState.UPLOADING));
    }

    @Test
    @DisplayName("编辑图斑只允许 reviewing：契约 §2.2 的 edit_polygon 窗口")
    void editPolygonOnlyReviewing() {
        TaskState.ensureAction(TaskState.REVIEWING, "edit_polygon");
        for (String status : new String[]{TaskState.PENDING, TaskState.UPLOADING,
                TaskState.INFERRING, TaskState.FAILED, TaskState.DONE}) {
            ApiException e = assertThrows(ApiException.class,
                    () -> TaskState.ensureAction(status, "edit_polygon"));
            assertEquals(409, e.getStatus());
            assertEquals("TASK_STATE_INVALID", e.getCode());
        }
    }

    @Test
    @DisplayName("推理窗口：只有 uploading / failed 能启动推理")
    void inferWindow() {
        TaskState.ensureAction(TaskState.UPLOADING, "infer");
        TaskState.ensureAction(TaskState.FAILED, "infer");
        for (String status : new String[]{TaskState.PENDING, TaskState.INFERRING,
                TaskState.REVIEWING, TaskState.DONE}) {
            assertThrows(ApiException.class, () -> TaskState.ensureAction(status, "infer"));
        }
    }

    @Test
    @DisplayName("取消窗口：只有 inferring 能取消")
    void cancelWindow() {
        TaskState.ensureAction(TaskState.INFERRING, "cancel");
        for (String status : new String[]{TaskState.PENDING, TaskState.UPLOADING,
                TaskState.REVIEWING, TaskState.DONE, TaskState.FAILED}) {
            ApiException e = assertThrows(ApiException.class,
                    () -> TaskState.ensureAction(status, "cancel"));
            assertEquals("TASK_STATE_INVALID", e.getCode());
        }
    }

    @Test
    @DisplayName("读结果窗口：reviewing 与 done 都能查多边形/统计/导出")
    void readResultWindow() {
        TaskState.ensureAction(TaskState.REVIEWING, "read_result");
        TaskState.ensureAction(TaskState.DONE, "read_result");
        assertThrows(ApiException.class, () -> TaskState.ensureAction(TaskState.PENDING, "read_result"));
    }

    @Test
    @DisplayName("未知操作名是编程错误（IllegalArgumentException），不是客户端 4xx")
    void unknownAction() {
        assertThrows(IllegalArgumentException.class,
                () -> TaskState.ensureAction(TaskState.REVIEWING, "no_such_action"));
    }

    @Test
    @DisplayName("删除任务：inferring 时禁止（契约 §4.2 要求 409）")
    void deleteBlockedWhileInferring() {
        assertThrows(ApiException.class, () -> TaskState.ensureAction(TaskState.INFERRING, "delete_task"));
        for (String ok : new String[]{TaskState.PENDING, TaskState.UPLOADING,
                TaskState.REVIEWING, TaskState.FAILED}) {
            TaskState.ensureAction(ok, "delete_task");
        }
        // done 不再允许删除：已交付的成果只能归档（archive_task），不能删
        assertThrows(ApiException.class, () -> TaskState.ensureAction(TaskState.DONE, "delete_task"));
        TaskState.ensureAction(TaskState.DONE, "archive_task");
        TaskState.ensureAction(TaskState.DONE, "unarchive_task");
    }

    @Test
    @DisplayName("TRANSITIONS 的每个目标状态都必须是六个合法状态之一")
    void transitionsOnlyKnownStates() {
        Set<String> known = Set.of(TaskState.PENDING, TaskState.UPLOADING, TaskState.INFERRING,
                TaskState.REVIEWING, TaskState.DONE, TaskState.FAILED);
        TaskState.TRANSITIONS.forEach((from, tos) -> {
            assertTrue(known.contains(from), "未知源状态 " + from);
            assertTrue(known.containsAll(tos), "未知目标状态 " + tos);
        });
    }
}
