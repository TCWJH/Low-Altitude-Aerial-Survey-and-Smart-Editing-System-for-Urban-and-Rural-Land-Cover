"""Convert the locally trained seven-class candidate to CPU ONNX and spot-test it."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from time import perf_counter

import numpy as np
from PIL import Image
import torch
from torch import nn

from train_unetformer import ROOT, AUTHOR_SRC, MEAN, STD, N_CLASSES, TILE, load_network, metrics


class RawRgbInference(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model
        self.register_buffer("mean", torch.tensor(MEAN)[None, :, None, None])
        self.register_buffer("std", torch.tensor(STD)[None, :, None, None])

    def forward(self, image):
        return self.model((image - self.mean) / self.std).softmax(dim=1)


def nchw(image):
    return np.asarray(image, dtype=np.float32).transpose(2, 0, 1)[None].copy() / 255


def evaluate_full_tile(session, image_file, mask_file):
    with Image.open(image_file) as image, Image.open(mask_file) as truth:
        image = image.convert("RGB")
        labels = np.asarray(truth, dtype=np.int32) - 1
        predicted = np.full(labels.shape, -1, dtype=np.int64)
        for y in range(0, labels.shape[0], TILE):
            for x in range(0, labels.shape[1], TILE):
                region = image.crop((x, y, x + TILE, y + TILE))
                [probs] = session.run(["probabilities"], {"rgb": nchw(region)})
                return_width = min(TILE, labels.shape[1] - x)
                return_height = min(TILE, labels.shape[0] - y)
                predicted[y:y+return_height, x:x+return_width] = probs[0].argmax(0)[:return_height, :return_width]
    valid = labels >= 0
    counts = np.bincount((labels[valid] * N_CLASSES + predicted[valid]), minlength=N_CLASSES ** 2)
    return predicted, torch.from_numpy(counts.reshape(N_CLASSES, N_CLASSES))


def audit_samples():
    manifest = ROOT / "audit-sources.json"
    if manifest.exists():
        return json.loads(manifest.read_text(encoding="utf8"))
    # The shared project QA folder also carries these same independently sampled pairs.
    old_location = AUTHOR_SRC / "validation"
    samples = json.loads((old_location / "sources.json").read_text(encoding="utf8"))
    for sample in samples:
        region = sample["scene"].lower()
        for kind in ("image", "mask"):
            sample[kind]["file"] = str(old_location / f"{region}-{kind}.png")
    return samples


def main(weights_path, out_path, check_existing):
    torch.set_num_threads(4)
    model = load_network()
    import onnx
    import onnxruntime as ort

    checkpoint = torch.load(weights_path, weights_only=True, map_location="cpu")
    model.load_state_dict(checkpoint["state_dict"], strict=True)
    wrapper = RawRgbInference(model).eval()
    official_samples = audit_samples()
    probe_sample = next(row for row in official_samples if row["scene"] == "Urban")
    with Image.open(ROOT / probe_sample["image"]["file"]) as u:
        probe = nchw(u.crop((0, 0, TILE, TILE)))
    dummy = torch.from_numpy(probe)
    with torch.inference_mode():
        reference = wrapper(dummy).numpy()

    test_file = out_path if check_existing else out_path.with_suffix(".part")
    if not check_existing:
        torch.onnx.export(wrapper, (dummy,), str(test_file), input_names=["rgb"], output_names=["probabilities"],
                          opset_version=17, do_constant_folding=True, dynamo=False)
    onnx.checker.check_model(str(test_file), full_check=True)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(test_file), opts, providers=["CPUExecutionProvider"])
    started = perf_counter()
    [actual] = session.run(["probabilities"], {"rgb": probe})
    sample_seconds = perf_counter() - started
    if actual.shape != (1, 7, 512, 512) or not np.isfinite(actual).all():
        raise RuntimeError(f"unexpected probability shape / content {actual.shape}")
    if actual.min() < 0 or actual.max() > 1:
        raise RuntimeError("unexpected probability range")
    np.testing.assert_allclose(actual.sum(axis=1), 1, rtol=0, atol=1e-6)
    np.testing.assert_allclose(actual, reference, rtol=0.002, atol=0.0003)
    result = {"tensors": {"rgb": session.get_inputs()[0].shape, "probabilities": actual.shape},
              "profile": {"input": "RGB [0,1]; ImageNet normalization in graph", "opset": 17,
                          "runtime": ort.__version__, "single_tile_cpu_seconds": round(sample_seconds, 4),
                          "probability_min": float(actual.min()), "probability_max": float(actual.max()),
                          "max_probability_sum_delta": float(np.abs(actual.sum(axis=1) - 1).max()),
                          "max_abs_onnx_torch_delta": float(np.abs(actual - reference).max()),
                          "onnx_torch_argmax_match": float((actual.argmax(1) == reference.argmax(1)).mean())},
              "selected_training_epoch": checkpoint["validation"], "independent_spot_check": {}}

    both = torch.zeros((7, 7), dtype=torch.int64)
    model_selection = json.loads((ROOT / "val-sources.json").read_text(encoding="utf8"))
    selection_sha = {row["image"]["sha256"] for row in model_selection}
    for sample in official_samples:
        if sample["image"]["sha256"] in selection_sha:
            raise RuntimeError("Independent audit sample overlaps model selection samples")
        region = sample["scene"].lower()
        predicted, histogram = evaluate_full_tile(session, ROOT / sample["image"]["file"],
                                                  ROOT / sample["mask"]["file"])
        result["independent_spot_check"][region] = {"provenance": sample, "metrics": metrics(histogram)}
        both.add_(histogram)
        Image.fromarray(predicted.astype(np.uint8), mode="L").save(ROOT / f"{region}-unetformer-prediction.png")
    result["independent_spot_check"]["combined"] = metrics(both)
    result["path"] = out_path.name
    result["bytes"] = test_file.stat().st_size
    result["sha256"] = sha256(test_file.read_bytes()).hexdigest()
    if not check_existing:
        test_file.replace(out_path)
    (ROOT / "unetformer-onnx-result.json").write_text(json.dumps(result, indent=2), encoding="utf8")
    print(json.dumps(result, indent=2), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, default=ROOT / "unetformer-local-best.pth")
    parser.add_argument("--out", type=Path, default=ROOT / "unetformer-loveda.onnx")
    parser.add_argument("--check-existing", action="store_true", help="Validate the specified ONNX without exporting again.")
    args = parser.parse_args()
    main(args.weights, args.out, args.check_existing)
