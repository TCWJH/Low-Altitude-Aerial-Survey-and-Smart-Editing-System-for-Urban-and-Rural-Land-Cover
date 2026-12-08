-- 11-radiometry.sql —— 像素级辐射归一化的落库信息（幂等，可重复执行）
--
-- 背景：变化监测对亮度敏感。同一块地只要两期曝光不同，模型就会判成两个类别。
-- 10-analysis.sql 存了 mean_luma，用来判断"两期是否可比"；本迁移记录"是否已经把像素对齐"，
-- 这样界面上能回答两个不同的问题：
--   * 这张影像是原图，还是已经按参考期归一化过？
--   * 归一化用的是哪一期、哪种方法？
--
-- 归一化会改写 images 行指向的文件（file_path 换成 *_harmonized.tif）。
-- 原图在归一化时被删除，不保留双份——否则推理会把两张图都算一遍，图斑重复。

BEGIN;

ALTER TABLE images
    ADD COLUMN IF NOT EXISTS harmonized_at timestamptz,
    ADD COLUMN IF NOT EXISTS radiometry_method varchar(32),
    ADD COLUMN IF NOT EXISTS radiometry_reference uuid;

COMMENT ON COLUMN images.harmonized_at IS '像素级辐射归一化完成时间；NULL 表示仍是原始影像';
COMMENT ON COLUMN images.radiometry_method IS '归一化方法：histogram_match / linear_gain_offset';
COMMENT ON COLUMN images.radiometry_reference IS '作为亮度参考的任务 ID（通常是对比期的基期任务）';

COMMIT;
