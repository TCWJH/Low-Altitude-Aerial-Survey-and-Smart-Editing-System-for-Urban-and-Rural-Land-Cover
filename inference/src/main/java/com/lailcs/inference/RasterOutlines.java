package com.lailcs.inference;

import org.locationtech.jts.geom.Envelope;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.operation.union.UnaryUnionOp;
import org.locationtech.jts.simplify.TopologyPreservingSimplifier;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Trace four-connected components into polygons, retaining interior holes. */
final class RasterOutlines {
    private static final GeometryFactory GEOMETRY = new GeometryFactory();

    record Outline(byte label, Geometry geometry, double score) {}

    private RasterOutlines() {}

    static List<Outline> extract(OnnxTileModel.Prediction prediction, int minPixels, int maxOutlines,
                                 int minX, int minY, double simplification) {
        byte[] remaining = prediction.labels().clone();
        int width = prediction.width(), height = prediction.height();
        int[] component = new int[remaining.length];
        var outlines = new ArrayList<Outline>();
        for (int pixel = 0; pixel < remaining.length; pixel++) {
            byte label = remaining[pixel];
            if (label == 0) continue;
            int count = append(remaining, component, 0, pixel, label);
            double totalScore = 0;
            for (int next = 0; next < count; next++) {
                int p = component[next], x = p % width, y = p / width;
                totalScore += prediction.scores()[p];
                if (x > 0) count = append(remaining, component, count, p - 1, label);
                if (x + 1 < width) count = append(remaining, component, count, p + 1, label);
                if (y > 0) count = append(remaining, component, count, p - width, label);
                if (y + 1 < height) count = append(remaining, component, count, p + width, label);
            }
            if (count < minPixels) continue;
            if (outlines.size() >= maxOutlines) {
                throw new IllegalArgumentException("候选图斑过多，请减小影像范围或提高过滤阈值");
            }
            Arrays.sort(component, 0, count);
            var strips = new ArrayList<Geometry>();
            for (int start = 0, end; start < count; start = end) {
                int y = component[start] / width;
                end = start + 1;
                while (end < count && component[end] == component[end - 1] + 1 && component[end] / width == y) end++;
                int lo = minX + component[start] % width;
                int hi = minX + component[end - 1] % width + 1;
                strips.add(GEOMETRY.toGeometry(new Envelope(lo, hi, minY + y, minY + y + 1)));
            }
            Geometry geometry = UnaryUnionOp.union(strips);
            if (simplification > 0) geometry = TopologyPreservingSimplifier.simplify(geometry, simplification);
            if (!geometry.isEmpty()) outlines.add(new Outline(label, geometry, totalScore / count));
        }
        return outlines;
    }

    private static int append(byte[] remaining, int[] component, int end, int index, byte label) {
        if (remaining[index] != label) return end;
        remaining[index] = 0;
        component[end] = index;
        return end + 1;
    }
}
