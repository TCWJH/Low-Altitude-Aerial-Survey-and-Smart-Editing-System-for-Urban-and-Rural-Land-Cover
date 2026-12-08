-- 独立记录调查边界。每次保存新增一个修订，既有任务无需回填。
SELECT pg_advisory_xact_lock(76132705);
CREATE TABLE IF NOT EXISTS task_survey_areas (
    task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    revision integer NOT NULL CHECK (revision > 0),
    geometry geometry(MultiPolygon, 4326) NOT NULL,
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, revision)
);

-- 范围与图斑先按经纬度直线做叠加。测量前沿同样的边线加点，避免椭球上
-- 一段长边与被切成数段的同一条边走不同的大地线，造成狭长漏绘区面积失真。
CREATE OR REPLACE FUNCTION fn_survey_area_m2(g geometry) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT fn_area_m2(ST_Segmentize(g, 0.005));
$$;
