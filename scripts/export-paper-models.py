#!/usr/bin/env python3
"""Export the course project's HRNet-W32 LoveDA or HD-Net WHU model for CPU inference."""

import argparse
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory


TILE_SHAPE = (1, 3, 512, 512)
MODEL_DIRECTORY = Path(__file__).resolve().parents[1] / "models"
SOURCES = {
    "hrnet": "ca34fee21641e6f079ec4653264112543ab54c712300ae31cce08c099e1a78ed",
    "hdnet": "64074c8b8fb9cf2ebeb7cdcc6331bd45a1c352721948eb82ea76a5fc8c05c903",
}
CHECKPOINTS = {
    "hrnet": "78da2253c853d6390651c7c62f761aad98220a270bc120b158790e38f17a5562",
    "hdnet": "f23a9390af828af490b127e0943d9ca24b98f7e7cbc38d6043d65dc3e7e0d84f",
}


def digest(path):
    content = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            content.update(block)
    return content.hexdigest()


def load_model_source(path, name):
    contents = path.read_bytes().replace(b"\r\n", b"\n")
    if sha256(contents).hexdigest() != SOURCES[name]:
        raise ValueError(f"Unexpected upstream source revision: {path}")
    spec = spec_from_file_location(f"paper_models_{name}", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def hrnet_model(source, torch):
    nn = torch.nn

    class LoveDAHRNet(nn.Module):
        def __init__(self):
            super().__init__()
            self.backbone = nn.Module()
            self.backbone.hrnet = source.hrnetv2_w32(pretrained=False, norm_eval=False, frozen_stages=-1)
            self.neck = nn.Module()
            self.neck.fuse_conv = nn.Sequential(nn.Conv2d(480, 480, 1), nn.BatchNorm2d(480), nn.ReLU(inplace=True))
            self.head = nn.Sequential(nn.Conv2d(480, 7, 1), nn.UpsamplingBilinear2d(scale_factor=4.0))
            self.register_buffer("_mean", torch.tensor([123.675, 116.28, 103.53]).reshape(1, 3, 1, 1) / 255,
                                 persistent=False)
            self.register_buffer("_std", torch.tensor([58.395, 57.12, 57.375]).reshape(1, 3, 1, 1) / 255,
                                 persistent=False)

        def forward(self, rgb):
            branches = self.backbone.hrnet((rgb - self._mean) / self._std)
            size = branches[0].shape[-2:]
            resized = [branches[0], *[nn.functional.interpolate(branch, size=size, mode="bilinear",
                                                                align_corners=True) for branch in branches[1:]]]
            logits = self.head(self.neck.fuse_conv(torch.cat(resized, dim=1)))
            return logits.softmax(dim=1)

    return LoveDAHRNet()


def hdnet_model(source, torch, state):
    nn = torch.nn
    network = source.HighResolutionDecoupledNet(base_channel=48, num_classes=1)
    network.load_state_dict(state, strict=True)

    class BuildingProbability(nn.Module):
        def __init__(self):
            super().__init__()
            self.network = network
            self.register_buffer("rgb_mean", torch.tensor([0.43526826, 0.44523221, 0.41307611]).view(1, 3, 1, 1))
            self.register_buffer("rgb_std", torch.tensor([0.20436029, 0.19237618, 0.20128716]).view(1, 3, 1, 1))

        def forward(self, image):
            segmentation_logits = self.network((image - self.rgb_mean) / self.rgb_std)[0]
            return segmentation_logits.sigmoid()

    return BuildingProbability()


def build_model(args, torch):
    if digest(args.checkpoint) != CHECKPOINTS[args.model]:
        raise ValueError(f"Unexpected official checkpoint SHA-256: {args.checkpoint}")
    state = torch.load(args.checkpoint, map_location="cpu", weights_only=True)
    if args.model == "hrnet":
        source = load_model_source(args.encoder, "hrnet")
        model = hrnet_model(source, torch)
        state = state.get("state_dict", state)
        model.load_state_dict({key.removeprefix("module."): value for key, value in state.items()}, strict=True)
        metadata = {
            "architecture": "HRNet-W32 + official LoveDA multi-resolution fusion",
            "publication": "10.1109/TPAMI.2020.2983686",
            "checkpoint_source": "https://drive.google.com/drive/folders/1xFn1d8a4Hv4il52hLCzjEy_TY31RdRtg",
            "class_order": "background,building,road,water,barren,forest,agriculture",
            "preprocessing": "float32 RGB in [0,1] in NCHW; ImageNet RGB mean/std applied inside model",
        }
        return model, "hrnet-w32-loveda.onnx", "rgb", "probabilities", 7, metadata
    source = load_model_source(args.checkout / "model" / "HDNet.py", "hdnet")
    return hdnet_model(source, torch, state), "hd-net-whu.onnx", "image", "building_probability", 1, None


def export(args):
    import numpy as np
    import onnx
    import onnxruntime as ort
    import torch

    torch.set_num_threads(4)
    torch.set_num_interop_threads(1)
    model, filename, input_name, output_name, channels, metadata = build_model(args, torch)
    model.eval()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    output = args.output_dir / filename
    with TemporaryDirectory(prefix="paper-export-", dir=args.output_dir) as staging:
        temporary = Path(staging) / filename
        sample = np.random.default_rng(941).random(TILE_SHAPE, dtype=np.float32)
        with torch.inference_mode():
            torch.onnx.export(model, torch.zeros(TILE_SHAPE), temporary, input_names=[input_name],
                              output_names=[output_name], opset_version=17, dynamo=False)
            expected = model(torch.from_numpy(sample)).numpy()
        if metadata:
            graph = onnx.load(temporary)
            onnx.helper.set_model_props(graph, metadata)
            onnx.save(graph, temporary)
        onnx.checker.check_model(str(temporary), full_check=True)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(str(temporary), sess_options=options, providers=["CPUExecutionProvider"])
        probabilities = session.run([output_name], {input_name: sample})[0]
        if probabilities.shape != (1, channels, 512, 512) or not np.all((0 <= probabilities) & (probabilities <= 1)):
            raise ValueError("ONNX output failed probability or shape verification")
        np.testing.assert_allclose(probabilities, expected, rtol=2e-3, atol=2e-4)
        if channels == 7:
            np.testing.assert_allclose(probabilities.sum(axis=1), 1, rtol=0, atol=1e-6)
        max_delta = float(np.abs(probabilities - expected).max())
        temporary.replace(output)
    print(f"{output}\nSHA-256 {digest(output)}\nMaximum PyTorch/ONNX CPU probability difference {max_delta:.3g}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    models = parser.add_subparsers(dest="model", required=True)
    hrnet = models.add_parser("hrnet", help="Export the seven LoveDA land-cover classes.")
    hrnet.add_argument("--encoder", type=Path, required=True, help="LoveDA's official base_hrnet/_hrnet.py file.")
    hdnet = models.add_parser("hdnet", help="Export WHU building foreground probabilities.")
    hdnet.add_argument("--checkout", type=Path, required=True, help="Root of the official pinned HD-Net checkout.")
    for model in (hrnet, hdnet):
        model.add_argument("--checkpoint", type=Path, required=True, help="Official downloaded PyTorch checkpoint.")
        model.add_argument("--output-dir", type=Path, default=MODEL_DIRECTORY, help="Directory for the exported ONNX.")
    args = parser.parse_args()
    try:
        export(args)
    except (OSError, ValueError, ImportError) as exc:
        parser.exit(1, f"Export failed: {exc}\n")


if __name__ == "__main__":
    main()
