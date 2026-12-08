package com.lailcs.inference;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.TensorInfo;

import java.awt.image.Raster;
import java.nio.FloatBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

/** RGB tiles in [0, 1], probabilities out. Model-specific normalization lives in the exported graph. */
final class OnnxTileModel implements AutoCloseable {
    record Prediction(byte[] labels, float[] scores, int width, int height) {}

    private final OrtEnvironment environment = OrtEnvironment.getEnvironment();
    private final OrtSession session;
    private final String inputName;
    private final int tile;
    private final int channels;

    OnnxTileModel(Path path, int channels) throws OrtException {
        if (!Files.isRegularFile(path)) throw new IllegalArgumentException("缺少 ONNX 模型文件");
        try (var options = new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(threads());
            options.setInterOpNumThreads(1);
            options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            session = environment.createSession(path.toString(), options);
        }
        this.channels = channels;
        try {
            inputName = session.getInputNames().iterator().next();
            long[] input = ((TensorInfo) session.getInputInfo().get(inputName).getInfo()).getShape();
            long[] output = ((TensorInfo) session.getOutputInfo().values().iterator().next().getInfo()).getShape();
            if (input.length != 4 || input[0] != 1 || input[1] != 3 || input[2] != input[3]
                    || input[2] < 128 || input[2] > 1024 || output.length != 4 || output[0] != 1
                    || output[1] != channels || output[2] != input[2] || output[3] != input[3]) {
                throw new IllegalArgumentException("ONNX 模型输入或输出不符合项目的影像接口");
            }
            tile = (int) input[2];
        } catch (RuntimeException | OrtException e) {
            session.close();
            throw e;
        }
    }

    int tileCount(int width, int height) {
        int stride = tile - 2 * (tile / 8);
        return ((width - 1) / stride + 1) * ((height - 1) / stride + 1);
    }

    /**
     * @param tta 四个翻转做测试时增强：重叠中心区按概率平均，能抹掉单方向的接缝与随机抖动，
     *            代价是推理耗时变成四倍，所以只在明确要求时开启（请求体 {@code tta: true}）。
     */
    Prediction predict(Raster raster, double noData, int alpha, double threshold, boolean tta) throws OrtException {
        if (raster.getNumBands() < 3) throw new IllegalArgumentException("模型需要至少三个 RGB 波段");
        int width = raster.getWidth(), height = raster.getHeight();
        int n = Math.multiplyExact(width, height);
        var labels = new byte[n];
        var scores = new float[n];
        int margin = tile / 8;
        int stride = tile - margin * 2;
        int plane = tile * tile;
        int centre = stride * stride;
        var pixels = new float[3 * plane];
        var valid = new boolean[plane];
        // TTA 只累加每块的中心裁剪区，容量 7×768×768 个 float ≈ 16 MB，不会随原图增长。
        var accumulator = tta ? new float[channels * centre] : null;
        int variants = tta ? 4 : 1;
        int[] bits = raster.getSampleModel().getSampleSize();
        if (bits[0] > 16 || bits[1] > 16 || bits[2] > 16) {
            throw new IllegalArgumentException("模型需要 8 位或 16 位 RGB 影像");
        }
        double[] scale = channelScale(raster, bits);
        for (int top = 0; top < height; top += stride) {
            for (int left = 0; left < width; left += stride) {
                int offset = 0;
                for (int y = 0; y < tile; y++) {
                    int sy = raster.getMinY() + Math.max(0, Math.min(height - 1, top + y - margin));
                    for (int x = 0; x < tile; x++, offset++) {
                        int sx = raster.getMinX() + Math.max(0, Math.min(width - 1, left + x - margin));
                        double r = raster.getSampleDouble(sx, sy, 0);
                        double g = raster.getSampleDouble(sx, sy, 1);
                        double b = raster.getSampleDouble(sx, sy, 2);
                        boolean usable = Double.isFinite(r) && Double.isFinite(g) && Double.isFinite(b)
                                && (alpha < 0 || raster.getSample(sx, sy, alpha) > 0)
                                && !(r == noData && g == noData && b == noData);
                        valid[offset] = usable;
                        pixels[offset] = usable ? unit(r * scale[0]) : 0;
                        pixels[plane + offset] = usable ? unit(g * scale[1]) : 0;
                        pixels[2 * plane + offset] = usable ? unit(b * scale[2]) : 0;
                    }
                }
                for (int variant = 0; variant < variants; variant++) {
                    boolean mirrorX = (variant & 1) != 0;
                    boolean mirrorY = (variant & 2) != 0;
                    float[] fed = variant == 0 ? pixels : mirrored(pixels, plane, mirrorX, mirrorY);
                    try (var input = OnnxTensor.createTensor(environment, FloatBuffer.wrap(fed), new long[]{1, 3, tile, tile});
                         var result = session.run(Map.of(inputName, input))) {
                        var probabilities = ((OnnxTensor) result.get(0)).getFloatBuffer();
                        int rows = Math.min(stride, height - top);
                        int columns = Math.min(stride, width - left);
                        for (int y = 0; y < rows; y++) {
                            for (int x = 0; x < columns; x++) {
                                int centreIndex = (y + margin) * tile + x + margin;
                                if (!valid[centreIndex]) continue;
                                if (tta) {
                                    int source = (mirrorY ? tile - 1 - (y + margin) : y + margin) * tile
                                            + (mirrorX ? tile - 1 - (x + margin) : x + margin);
                                    int slot = y * stride + x;
                                    for (int c = 0; c < channels; c++) {
                                        accumulator[c * centre + slot] += probabilities.get(c * plane + source);
                                    }
                                    continue;
                                }
                                int winner = 0;
                                float score = probabilities.get(centreIndex);
                                for (int c = 1; c < channels; c++) {
                                    float next = probabilities.get(c * plane + centreIndex);
                                    if (next > score) {
                                        score = next;
                                        winner = c;
                                    }
                                }
                                if (!Float.isFinite(score) || (channels == 1 && score < threshold)) continue;
                                int target = (top + y) * width + left + x;
                                labels[target] = (byte) (winner + 1);
                                scores[target] = score;
                            }
                        }
                    }
                }
                if (tta) {
                    int rows = Math.min(stride, height - top);
                    int columns = Math.min(stride, width - left);
                    for (int y = 0; y < rows; y++) {
                        for (int x = 0; x < columns; x++) {
                            if (!valid[(y + margin) * tile + x + margin]) continue;
                            int slot = y * stride + x;
                            int winner = 0;
                            float score = accumulator[slot] / variants;
                            for (int c = 1; c < channels; c++) {
                                float next = accumulator[c * centre + slot] / variants;
                                if (next > score) {
                                    score = next;
                                    winner = c;
                                }
                            }
                            if (!Float.isFinite(score)) continue;
                            int target = (top + y) * width + left + x;
                            labels[target] = (byte) (winner + 1);
                            scores[target] = score;
                        }
                    }
                    java.util.Arrays.fill(accumulator, 0f);
                }
            }
        }
        return new Prediction(labels, scores, width, height);
    }

    private static float unit(double value) {
        return (float) Math.max(0, Math.min(1, value));
    }

    /** ORT_THREADS 覆盖默认值：默认取 8 与核数较小者（原来死写 4，32 核机器上只用了一成算力）。 */
    private static int threads() {
        String override = System.getenv("ORT_THREADS");
        if (override != null && !override.isBlank()) {
            try {
                return Math.max(1, Math.min(32, Integer.parseInt(override.trim())));
            } catch (NumberFormatException ignored) {
                // 落到默认值
            }
        }
        return Math.max(1, Math.min(8, Runtime.getRuntime().availableProcessors()));
    }

    /** 翻转单块输入；翻输入再按翻转坐标读回概率，比四次转置整个概率缓冲便宜得多。 */
    private static float[] mirrored(float[] source, int plane, boolean mirrorX, boolean mirrorY) {
        int tile = (int) Math.round(Math.sqrt(plane));
        var flipped = new float[source.length];
        for (int c = 0; c < source.length / plane; c++) {
            int base = c * plane;
            for (int y = 0; y < tile; y++) {
                int row = base + y * tile;
                int from = base + (mirrorY ? tile - 1 - y : y) * tile;
                for (int x = 0; x < tile; x++) {
                    flipped[row + x] = source[from + (mirrorX ? tile - 1 - x : x)];
                }
            }
        }
        return flipped;
    }

    /** Some satellite products store 11-bit samples in uint16. Use one robust white point for all RGB bands. */
    private static double[] channelScale(Raster raster, int[] bits) {
        if (bits[0] != bits[1] || bits[1] != bits[2] || bits[0] <= 8) {
            return new double[]{1.0 / ((1 << bits[0]) - 1), 1.0 / ((1 << bits[1]) - 1),
                    1.0 / ((1 << bits[2]) - 1)};
        }
        int[] histogram = new int[1 << bits[0]];
        int stride = Math.max(1, Math.max(raster.getWidth(), raster.getHeight()) / 120);
        int samples = 0;
        for (int y = raster.getMinY(); y < raster.getMinY() + raster.getHeight(); y += stride) {
            for (int x = raster.getMinX(); x < raster.getMinX() + raster.getWidth(); x += stride) {
                int peak = Math.max(raster.getSample(x, y, 0), Math.max(raster.getSample(x, y, 1), raster.getSample(x, y, 2)));
                if (peak <= 0 || peak >= histogram.length) continue;
                histogram[peak]++;
                samples++;
            }
        }
        int white = 0, sum = 0, needed = (int) Math.ceil(samples * .995);
        while (white + 1 < histogram.length && sum < needed) sum += histogram[++white];
        double scale = 1.0 / Math.max(white, 255);
        return new double[]{scale, scale, scale};
    }

    @Override
    public void close() throws OrtException {
        session.close();
    }
}
