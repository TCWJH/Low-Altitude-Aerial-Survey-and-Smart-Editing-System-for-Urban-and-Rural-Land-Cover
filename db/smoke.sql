-- 存储过程冒烟测试（docs/00-backend-guide.md §3.6）
-- 用法：psql -v ON_ERROR_STOP=1 -f smoke.sql
-- 断言失败会 RAISE EXCEPTION 'SMOKE_FAIL: ...'，脚本立即中止并返回非零退出码。
-- 前置：01-tables.sql + 02-procedures.sql 已执行（表为空）。

\set ON_ERROR_STOP on

BEGIN;

-- 种子账号（bcrypt rounds=12，passlib 可直接校验 pgcrypto 产出的 $2a$ 哈希）
-- ON CONFLICT：alembic 迁移已经写过种子时不能重复插（整段最后会 ROLLBACK）
INSERT INTO users (username, password_hash, display_name, role)
VALUES ('admin',     crypt('admin123', gen_salt('bf', 12)), '管理员',   'admin'),
       ('surveyor1', crypt('123456',   gen_salt('bf', 12)), '调查员1', 'surveyor'),
       ('reviewer1', crypt('123456',   gen_salt('bf', 12)), '审核员1', 'reviewer')
ON CONFLICT (username) DO NOTHING;

DO $$
DECLARE
    v_uid  uuid;
    v_tid  uuid;
    v_res  record;
    v_f    uuid;
    v_f2   uuid;
    v_n    int;
    v_ok   bool;
BEGIN
    SELECT id INTO v_uid FROM users WHERE username = 'surveyor1';

    -- 任务：current_version 必须从 0 起
    INSERT INTO tasks (name, description, owner_id) VALUES ('smoke-task', '冒烟', v_uid)
    RETURNING id INTO v_tid;
    SELECT current_version INTO v_n FROM tasks WHERE id = v_tid;
    IF v_n <> 0 THEN RAISE EXCEPTION 'SMOKE_FAIL: 新任务 current_version 应为 0，实际 %', v_n; END IF;

    -- v1：create 3 个多边形（1 个 grid，另外 2 个不重叠）
    SELECT * INTO v_res FROM sp_commit_version(v_tid, 0, 'ai_infer', '首次推理', NULL, jsonb_build_array(
        jsonb_build_object('op','create','class_id',2,'source','ai','confidence',0.91,
            'geometry','{"type":"Polygon","coordinates":[[[120.100,30.100],[120.101,30.100],[120.101,30.101],[120.100,30.101],[120.100,30.100]]]}'::jsonb),
        jsonb_build_object('op','create','class_id',4,'source','ai','confidence',0.88,
            'geometry','{"type":"Polygon","coordinates":[[[120.102,30.100],[120.103,30.100],[120.103,30.101],[120.102,30.101],[120.102,30.100]]]}'::jsonb),
        jsonb_build_object('op','create','class_id',6,'source','ai','confidence',0.75,
            'geometry','{"type":"Polygon","coordinates":[[[120.104,30.100],[120.105,30.100],[120.105,30.101],[120.104,30.101],[120.104,30.100]]]}'::jsonb)
    ));
    IF v_res.o_version <> 1 THEN RAISE EXCEPTION 'SMOKE_FAIL: 首次提交应为 v1，实际 v%', v_res.o_version; END IF;
    IF array_length(v_res.o_affected, 1) <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: v1 affected 应为 3 个'; END IF;

    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 1 AND (valid_to IS NULL OR valid_to > 1);
    IF v_n <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: v1 快照应为 3，实际 %', v_n; END IF;

    SELECT feature_id INTO v_f FROM polygons
     WHERE task_id = v_tid AND valid_to IS NULL AND class_id = 2;

    -- v2：update 1 个（同一 feature_id 再次落库，验证 uq_polygons_current 不误伤历史行）
    SELECT * INTO v_res FROM sp_commit_version(v_tid, 1, 'update', '改类别', v_uid, jsonb_build_array(
        jsonb_build_object('op','update','feature_id',v_f,'class_id',3,
            'geometry','{"type":"Polygon","coordinates":[[[120.100,30.100],[120.101,30.100],[120.101,30.101],[120.100,30.101],[120.100,30.100]]]}'::jsonb,
            'reason','误判为建筑，改为道路')
    ));
    IF v_res.o_version <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: 第二次提交应为 v2'; END IF;

    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 2 AND (valid_to IS NULL OR valid_to > 2);
    IF v_n <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: v2 快照应为 3，实际 %', v_n; END IF;

    -- 同一 feature_id 现在应有 2 行：v1 那行已关闭，v2 那行有效
    SELECT count(*) INTO v_n FROM polygons WHERE task_id = v_tid AND feature_id = v_f;
    IF v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: 同一 feature_id 应存在 2 行历史，实际 %', v_n; END IF;

    -- 契约：update 后 confidence 保留原值、source 变 manual
    SELECT bool_and(confidence = 0.91::real AND source = 'manual') INTO v_ok
      FROM polygons WHERE task_id = v_tid AND feature_id = v_f AND valid_to IS NULL;
    IF NOT v_ok THEN RAISE EXCEPTION 'SMOKE_FAIL: update 后 confidence 应保留 0.91 且 source=manual'; END IF;

    -- v3：delete 1 个
    SELECT feature_id INTO v_f2 FROM polygons
     WHERE task_id = v_tid AND valid_to IS NULL AND class_id = 4;
    SELECT * INTO v_res FROM sp_commit_version(v_tid, 2, 'delete', '删除误判', v_uid, jsonb_build_array(
        jsonb_build_object('op','delete','feature_id',v_f2,'reason','非水体')
    ));
    IF v_res.o_version <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: 第三次提交应为 v3'; END IF;

    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 3 AND (valid_to IS NULL OR valid_to > 3);
    IF v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: v3 快照应为 2，实际 %', v_n; END IF;

    -- 历史版本仍可查：v1 必须是 3 个（含被删、被改的原始几何）
    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 1 AND (valid_to IS NULL OR valid_to > 1);
    IF v_n <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: 删除后 v1 快照仍应为 3，实际 %', v_n; END IF;
    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 1 AND (valid_to IS NULL OR valid_to > 1) AND class_id = 4;
    IF v_n <> 1 THEN RAISE EXCEPTION 'SMOKE_FAIL: 被删的水体在 v1 里应仍存在'; END IF;

    -- 乐观锁：base_version 过期必须 VERSION_CONFLICT
    BEGIN
        PERFORM sp_commit_version(v_tid, 1, 'update', '过期基线', v_uid, '[]'::jsonb);
        RAISE EXCEPTION 'SMOKE_FAIL: base_version 过期竟然成功了';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'VERSION_CONFLICT' THEN RAISE EXCEPTION 'SMOKE_FAIL: 应为 VERSION_CONFLICT，实际 %', SQLERRM; END IF;
    END;

    -- 非法类别（0/8）必须 VALIDATION_ERROR
    BEGIN
        PERFORM sp_commit_version(v_tid, 3, 'create', '非法类别', v_uid, jsonb_build_array(
            jsonb_build_object('op','create','class_id',8,
                'geometry','{"type":"Polygon","coordinates":[[[120.110,30.110],[120.111,30.110],[120.111,30.111],[120.110,30.111],[120.110,30.110]]]}'::jsonb)));
        RAISE EXCEPTION 'SMOKE_FAIL: class_id=8 竟然写进去了';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'VALIDATION_ERROR' THEN RAISE EXCEPTION 'SMOKE_FAIL: 非法类别应为 VALIDATION_ERROR，实际 %', SQLERRM; END IF;
    END;

    -- 不存在的 feature_id 必须 NOT_FOUND
    BEGIN
        PERFORM sp_commit_version(v_tid, 3, 'delete', '删不存在', v_uid, jsonb_build_array(
            jsonb_build_object('op','delete','feature_id',gen_random_uuid())));
        RAISE EXCEPTION 'SMOKE_FAIL: 删除不存在的 feature_id 竟然成功了';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'NOT_FOUND' THEN RAISE EXCEPTION 'SMOKE_FAIL: 应为 NOT_FOUND，实际 %', SQLERRM; END IF;
    END;

    -- 统计：必须固定 7 行，无数据补 0
    SELECT count(*) INTO v_n FROM sp_recalc_task_stats(v_tid);
    IF v_n <> 7 THEN RAISE EXCEPTION 'SMOKE_FAIL: 统计应固定 7 行，实际 %', v_n; END IF;

    SELECT sum(polygon_count) INTO v_n FROM sp_recalc_task_stats(v_tid, 3);
    IF v_n <> 2 THEN RAISE EXCEPTION 'SMOKE_FAIL: v3 统计多边形数应为 2，实际 %', v_n; END IF;

    -- 面积：三角面 0.001°×0.001° 在 30°N 约 1.2 万 m²，量级校验（防 4326 平方度直接当 m²）
    SELECT area_m2 INTO v_n FROM sp_recalc_task_stats(v_tid, 1) WHERE class_id = 2;
    IF v_n < 5000 OR v_n > 40000 THEN RAISE EXCEPTION 'SMOKE_FAIL: 面积量级不对（% m²），检查 fn_area_m2', v_n; END IF;

    -- 回退：回到 v1（3 个多边形），版本号 +1
    IF sp_restore_version(v_tid, 3, 1, v_uid, '审核要求回退') <> 4 THEN
        RAISE EXCEPTION 'SMOKE_FAIL: 回退后版本号应为 4';
    END IF;
    SELECT count(*) INTO v_n FROM polygons
     WHERE task_id = v_tid AND valid_from <= 4 AND (valid_to IS NULL OR valid_to > 4);
    IF v_n <> 3 THEN RAISE EXCEPTION 'SMOKE_FAIL: 回退到 v1 后应为 3 个，实际 %', v_n; END IF;
    SELECT count(*) INTO v_n FROM versions WHERE task_id = v_tid AND change_type = 'restore';
    IF v_n <> 1 THEN RAISE EXCEPTION 'SMOKE_FAIL: 回退应写一条 versions 审计'; END IF;

    RAISE NOTICE 'SMOKE OK: v1=3 v2=3 v3=2 回退=v4(3)，乐观锁/非法类别/统计 7 行均符合预期';
END $$;

ROLLBACK;   -- 冒烟数据不入库
