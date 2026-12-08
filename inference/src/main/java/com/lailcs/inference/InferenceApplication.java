package com.lailcs.inference;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * 推理服务（Java）。
 *
 * <p>两种变体由 MODEL_VARIANT 决定：
 * <ul>
 *   <li>{@code mock}：不加载模型，按 8×8 网格随机分类 + 每 patch sleep 0.3 秒，
 *       用来把后端全链路跑通（答辩前必须有能跑的演示）；</li>
 *   <li>{@code loveda}：真模型入口，需要 PyTorch 权重。JVM 里跑 mmseg 权重需要
 *       ONNX Runtime 或 DJL，当前未接入 —— 这是课设允许降级的项，接口保持不变。</li>
 * </ul>
 */
@SpringBootApplication
public class InferenceApplication {

    public static void main(String[] args) {
        SpringApplication.run(InferenceApplication.class, args);
    }
}
