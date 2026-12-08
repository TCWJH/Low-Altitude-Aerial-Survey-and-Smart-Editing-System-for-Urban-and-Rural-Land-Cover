package com.lailcs.common;

import com.lailcs.domain.Rows.TaskRow;

import java.util.Map;
import java.util.Set;

/**
 * 任务状态机（与契约 §2.2 的操作矩阵逐条对应）。
 *
 * <p>所有状态流转必须经过这里，禁止在别处直接 set status —— 否则迟早出现
 * "inferring 被改成 done"这种脏数据。
 */
public final class TaskState {

    private TaskState() {
    }

    public static final String PENDING = "pending";
    public static final String UPLOADING = "uploading";
    public static final String INFERRING = "inferring";
    public static final String REVIEWING = "reviewing";
    public static final String DONE = "done";
    public static final String FAILED = "failed";

    /** 允许的状态流转。 */
    public static final Map<String, Set<String>> TRANSITIONS = Map.of(
            PENDING, Set.of(UPLOADING),
UPLOADING, Set.of(PENDING, INFERRING, REVIEWING),
            INFERRING, Set.of(REVIEWING, FAILED, UPLOADING),
FAILED, Set.of(INFERRING, PENDING, REVIEWING),
            REVIEWING, Set.of(DONE),
            DONE, Set.of());

    /** 各操作允许的起始状态（条目超过 10 个，Map.of 放不下，用 ofEntries）。 */
    public static final Map<String, Set<String>> ALLOWED = Map.ofEntries(
            Map.entry("patch_task", Set.of(PENDING, UPLOADING, INFERRING, REVIEWING, FAILED)),
            // done 只能归档、不能删除：交付成果一旦通过审核就该冻结，而不是被删掉
            Map.entry("delete_task", Set.of(PENDING, UPLOADING, REVIEWING, FAILED)),
            Map.entry("archive_task", Set.of(DONE)),
            Map.entry("unarchive_task", Set.of(DONE)),
            Map.entry("upload", Set.of(PENDING, UPLOADING, FAILED)),
            Map.entry("infer", Set.of(UPLOADING, FAILED)),
            Map.entry("start_manual", Set.of(UPLOADING, FAILED)),
            Map.entry("cancel", Set.of(INFERRING)),
            Map.entry("edit_polygon", Set.of(REVIEWING)),
            Map.entry("review", Set.of(REVIEWING)),
            Map.entry("read_result", Set.of(REVIEWING, DONE)));

    /** 操作是否允许（不允许 → 409 TASK_STATE_INVALID）。 */
    public static void ensureAction(String status, String action) {
        Set<String> allowed = ALLOWED.get(action);
        if (allowed == null) {
            throw new IllegalArgumentException("未定义的操作: " + action);
        }
        if (!allowed.contains(status)) {
            throw ApiException.stateInvalid(status);
        }
    }

    public static void ensureAction(TaskRow task, String action) {
        ensureAction(task.status(), action);
    }

    /** 已进入编辑状态的空底板可读为 v0，已有成果后从 v1 起读。 */
    public static int resolveReadableVersion(TaskRow task, Integer requestedVersion) {
        ensureAction(task, "read_result");
        int current = task.currentVersion();
        int version = requestedVersion == null ? current : requestedVersion;
        int first = current == 0 ? 0 : 1;
        if (version < first || version > current) {
            throw ApiException.validationError("请选择任务已有的成果版本", null);
        }
        return version;
    }

    /** 状态流转是否合法。 */
    public static boolean canTransition(String from, String to) {
        Set<String> next = TRANSITIONS.get(from);
        return next != null && next.contains(to);
    }
}
