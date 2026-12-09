-- LAI-LCS v1.0 存储过程（对齐 docs/00-backend-guide.md §3.2–§3.4）
-- 约定：多边形写操作只能走 sp_commit_version；面积只能走 fn_area_m2 / sp_recalc_task_stats。
-- 存储过程用 RAISE EXCEPTION 'CODE' 报错，由 app/errors.py 的 map_db_error() 翻译成统一错误包。

-- ---------------------------------------------------------------- 版本提交
-- 原设计是 PROCEDURE，这里改成 FUNCTION：调用方要拿新版本号与受影响 feature_id。
-- p_ops 是 JSON 数组，每项一个操作：
--   {"op":"create","class_id":2,"geometry":{…},"confidence":null,"source":"manual","reason":"…","clip":true}
--   {"op":"update","feature_id":"…","class_id":2,"geometry":{…},"reason":"…","clip":true}
--   {"op":"delete","feature_id":"…","reason":"…"}
CREATE OR REPLACE FUNCTION sp_commit_version(
    p_task_id      uuid,
    p_base_version int,      -- 乐观锁；传 NULL 表示跳过（仅 worker 写 AI 结果时这样做）
    p_change_type  text,     -- ai_infer / create / update / delete
    p_change_log   text,
    p_user_id      uuid,     -- 写 AI 结果时为 NULL
    p_ops          jsonb
) RETURNS TABLE (o_version int, o_affected uuid[])
LANGUAGE plpgsql AS $$
DECLARE
    v_cur      int;
    v_new      int;
    v_op       jsonb;
    v_kind     text;
    v_fid      uuid;
    v_geom     geometry;
    v_class    smallint;
    v_conf     real;
    v_source   text;
    v_old      polygons%ROWTYPE;
    v_other    polygons%ROWTYPE;
    v_diff     geometry;
    v_affected uuid[] := '{}';
BEGIN
    -- 1. 锁住任务行：同一任务的写操作串行执行，版本号不会冲突
    SELECT t.current_version INTO v_cur FROM tasks t WHERE t.id = p_task_id FOR UPDATE;
    IF v_cur IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF p_base_version IS NOT NULL AND p_base_version <> v_cur THEN
        RAISE EXCEPTION 'VERSION_CONFLICT';
    END IF;
    v_new := v_cur + 1;

    -- 2. 逐个执行操作
    FOR v_op IN SELECT value FROM jsonb_array_elements(COALESCE(p_ops, '[]'::jsonb)) LOOP
        v_kind := v_op->>'op';
        v_fid  := COALESCE((v_op->>'feature_id')::uuid, gen_random_uuid());

        -- update / delete：先把当前有效的那一行"关闭"
        IF v_kind IN ('update', 'delete') THEN
            SELECT * INTO v_old FROM polygons
             WHERE task_id = p_task_id AND feature_id = v_fid AND valid_to IS NULL
             FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
            UPDATE polygons SET valid_to = v_new WHERE id = v_old.id;
        END IF;

        -- create / update：插入新的一行
        IF v_kind IN ('create', 'update') THEN
            IF v_op ? 'geometry' THEN
                v_geom := ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(v_op->>'geometry'), 4326));
            ELSIF v_kind = 'update' THEN
                v_geom := v_old.geometry;
            ELSE
                RAISE EXCEPTION 'GEOMETRY_INVALID';
            END IF;
            IF v_geom IS NULL OR ST_IsEmpty(v_geom) OR NOT ST_IsValid(v_geom) THEN
                RAISE EXCEPTION 'GEOMETRY_INVALID';
            END IF;

            IF v_kind = 'create' THEN
                v_class  := (v_op->>'class_id')::smallint;
                v_conf   := (v_op->>'confidence')::real;
                v_source := COALESCE(v_op->>'source', 'manual');
            ELSE
                v_class  := COALESCE((v_op->>'class_id')::smallint, v_old.class_id);
                v_conf   := v_old.confidence;     -- 契约：修改后保留原来的 AI 置信度
                v_source := 'manual';
            END IF;
            IF v_class IS NULL OR v_class NOT BETWEEN 1 AND 7 THEN
                RAISE EXCEPTION 'VALIDATION_ERROR';
            END IF;

            INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                                  geometry, valid_from, valid_to, reason, modified_by, modified_at)
            VALUES (gen_random_uuid(), v_fid, p_task_id, v_class, v_conf, v_source,
                    v_geom, v_new, NULL, v_op->>'reason', p_user_id, now());

            -- 3.（P1）重叠裁剪：从其他多边形中扣掉新几何覆盖的部分
            IF COALESCE((v_op->>'clip')::boolean, false) THEN
                FOR v_other IN
                    SELECT * FROM polygons
                     WHERE task_id = p_task_id AND valid_to IS NULL AND feature_id <> v_fid
                       AND ST_Intersects(geometry, v_geom) AND NOT ST_Touches(geometry, v_geom)
                     FOR UPDATE
                LOOP
                    UPDATE polygons SET valid_to = v_new WHERE id = v_other.id;
                    v_diff := ST_Multi(ST_CollectionExtract(
                                  ST_MakeValid(ST_Difference(v_other.geometry, v_geom)), 3));
                    IF NOT ST_IsEmpty(v_diff) THEN
                        INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                                              geometry, valid_from, valid_to, reason, modified_by, modified_at)
                        VALUES (gen_random_uuid(), v_other.feature_id, p_task_id, v_other.class_id,
                                v_other.confidence, v_other.source, v_diff, v_new, NULL,
                                v_other.reason, v_other.modified_by, now());
                    END IF;
                    v_affected := v_affected || v_other.feature_id;
                END LOOP;
            END IF;
        END IF;

        IF v_kind NOT IN ('create', 'update', 'delete') THEN
            RAISE EXCEPTION 'VALIDATION_ERROR';
        END IF;
        v_affected := v_affected || v_fid;
    END LOOP;

    v_affected := ARRAY(SELECT DISTINCT unnest(v_affected));

    -- 4. 写审计记录、更新版本指针（与上面的操作在同一个事务里）
    INSERT INTO versions (task_id, version, change_type, change_log, changed_by, changed_at,
                          polygon_count, affected_ids)
    VALUES (p_task_id, v_new, p_change_type, p_change_log, p_user_id, now(),
            (SELECT count(*) FROM polygons WHERE task_id = p_task_id AND valid_to IS NULL),
            CASE WHEN p_change_type = 'ai_infer' THEN '{}'::uuid[] ELSE v_affected END);

    UPDATE tasks SET current_version = v_new, updated_at = now() WHERE id = p_task_id;

    RETURN QUERY SELECT v_new, v_affected;
END $$;

-- ---------------------------------------------------------------- 版本回退
CREATE OR REPLACE FUNCTION sp_restore_version(
    p_task_id uuid, p_base_version int, p_target int, p_user_id uuid, p_reason text
) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE v_cur int; v_new int; v_ids uuid[];
BEGIN
    SELECT current_version INTO v_cur FROM tasks WHERE id = p_task_id FOR UPDATE;
    IF v_cur IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF p_base_version <> v_cur THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    IF p_target < 1 OR p_target >= v_cur THEN RAISE EXCEPTION 'VALIDATION_ERROR'; END IF;
    v_new := v_cur + 1;

    -- 关闭当前所有有效行
    UPDATE polygons SET valid_to = v_new WHERE task_id = p_task_id AND valid_to IS NULL;
    -- 把目标版本的快照复制成新版本（feature_id 保持不变）
    INSERT INTO polygons (id, feature_id, task_id, class_id, confidence, source,
                          geometry, valid_from, valid_to, reason, modified_by, modified_at)
    SELECT gen_random_uuid(), feature_id, task_id, class_id, confidence, source,
           geometry, v_new, NULL, reason, modified_by, now()
      FROM polygons
     WHERE task_id = p_task_id AND valid_from <= p_target
       AND (valid_to IS NULL OR valid_to > p_target);

    SELECT array_agg(feature_id) INTO v_ids FROM polygons WHERE task_id = p_task_id AND valid_to IS NULL;
    INSERT INTO versions (task_id, version, change_type, change_log, changed_by, polygon_count, affected_ids)
    VALUES (p_task_id, v_new, 'restore', p_reason, p_user_id,
            COALESCE(array_length(v_ids, 1), 0), COALESCE(v_ids, '{}'));
    UPDATE tasks SET current_version = v_new, updated_at = now() WHERE id = p_task_id;
    RETURN v_new;
END $$;

-- ---------------------------------------------------------------- 面积统计
-- 参数都有默认值，README 里的 sp_recalc_task_stats('<uuid>') 单参数调用仍然可用。
CREATE OR REPLACE FUNCTION sp_recalc_task_stats(
    p_task_id uuid,
    p_version int      DEFAULT NULL,   -- NULL = 当前版本
    p_bbox    geometry DEFAULT NULL,   -- 视野范围（4326）；NULL = 整个任务
    p_ids     uuid[]   DEFAULT NULL    -- 选中的 feature_id；NULL = 不过滤
) RETURNS TABLE (class_id smallint, area_m2 numeric, area_mu numeric, polygon_count bigint)
LANGUAGE sql STABLE AS $$
    WITH v AS (
        SELECT COALESCE(p_version, (SELECT current_version FROM tasks WHERE id = p_task_id)) AS ver
    ),
    p AS (
        SELECT pg.class_id AS cid,
               CASE WHEN p_bbox IS NULL THEN pg.geometry
                    ELSE ST_Intersection(pg.geometry, p_bbox) END AS g
          FROM polygons pg, v
         WHERE pg.task_id = p_task_id
           AND pg.valid_from <= v.ver AND (pg.valid_to IS NULL OR pg.valid_to > v.ver)
           AND (p_bbox IS NULL OR ST_Intersects(pg.geometry, p_bbox))
           AND (p_ids  IS NULL OR pg.feature_id = ANY (p_ids))
    )
    SELECT c.cid::smallint,
           ROUND(COALESCE(SUM(fn_area_m2(p.g)), 0)::numeric, 2),
           ROUND((COALESCE(SUM(fn_area_m2(p.g)), 0) / 666.6667)::numeric, 4),
           COUNT(p.g)
      FROM generate_series(1, 7) AS c(cid)
      LEFT JOIN p ON p.cid = c.cid
     GROUP BY c.cid
     ORDER BY c.cid;
$$;
