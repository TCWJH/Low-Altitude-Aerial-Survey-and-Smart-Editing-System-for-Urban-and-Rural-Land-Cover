package com.lailcs.common;

import java.util.List;
import java.util.Map;

/**
 * 类别字典：DB 里 class_id 1..7（LoveDA native 0..6 加 1，只在矢量化时加一次）。
 * 类别名与颜色不落库，前后端都用这一份定义。
 */
public final class Classes {

    private Classes() {
    }

    /** 一个类别：id、英文 key、中文名、十六进制颜色。 */
    public record Cls(int id, String key, String cnName, String color) {
    }

    public static final Map<Integer, Cls> ALL = Map.of(
            1, new Cls(1, "background", "背景", "#D9D9D9"),
            2, new Cls(2, "building", "建筑", "#E53935"),
            3, new Cls(3, "road", "道路", "#757575"),
            4, new Cls(4, "water", "水体", "#1E88E5"),
            5, new Cls(5, "barren", "裸地", "#9E9D24"),
            6, new Cls(6, "vegetation", "植被", "#43A047"),
            7, new Cls(7, "agriculture", "农田", "#FDD835"));

    public static final List<Integer> VALID_IDS = List.of(1, 2, 3, 4, 5, 6, 7);

    public static final int NUM_CLASSES = 7;

    /** 亩换算：1 亩 = 666.6667 m²。 */
    public static final double MU_PER_M2 = 1.0 / 666.6667;

    public static String cnName(int classId) {
        Cls c = ALL.get(classId);
        return c == null ? "未知" : c.cnName();
    }

    public static String key(int classId) {
        Cls c = ALL.get(classId);
        return c == null ? "unknown" : c.key();
    }

    public static boolean isValid(int classId) {
        return ALL.containsKey(classId);
    }

    /** 7 类固定颜色（契约 §2.3）；导出 KML 的 PolyStyle 也用它。 */
    public static String color(int classId) {
        Cls c = ALL.get(classId);
        return c == null ? "#000000" : c.color();
    }
}
