"""Fit the authors' GeoSeg UNetFormer to this local LoveDA training subset."""

import argparse
from collections import OrderedDict
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import random
import sys
from time import perf_counter

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader


ROOT = Path(__file__).resolve().parent
AUTHOR_SRC = ROOT.parent / "paper-models" / "landcover"
SOURCE_FILE = Path(os.environ.get("GEOSEG_UNETFORMER_SOURCE", str(AUTHOR_SRC / "UNetFormer.py")))
SOURCE_SHA = "b20244bc02c345f7a9948d920fab02ba6f3605ea055400805cb58c0feeecaa7a"
TILE = 512
N_CLASSES = 7
SEED = 3109
MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)
CLASS_NAMES = ["background", "building", "road", "water", "barren", "forest", "agricultural"]


def load_network(imagenet=False):
    if hashlib.sha256(SOURCE_FILE.read_bytes()).hexdigest() != SOURCE_SHA:
        raise RuntimeError("GeoSeg UNetFormer source digest differs from the verified authors' code")
    sys.path.insert(0, str(AUTHOR_SRC / "python"))
    spec = spec_from_file_location("author_geoseg_unetformer", SOURCE_FILE)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    model = module.UNetFormer(backbone_name="resnet18", pretrained=False, num_classes=N_CLASSES)
    if imagenet:
        initial = ROOT / "resnet18-f37072fd.pth"
        digest = hashlib.sha256(initial.read_bytes()).hexdigest()
        if not digest.startswith("f37072fd"):
            raise RuntimeError("TorchVision ImageNet weights failed the expected hash prefix")
        state = torch.load(initial, map_location="cpu", weights_only=True)
        # timm removes the classification head from the original ResNet18.
        model.backbone.load_state_dict(OrderedDict((k, v) for k, v in state.items()
                                                  if not k.startswith("fc.")), strict=True)
    return model


class TilePairs(Dataset):
    def __init__(self, split, train, available=False):
        path = ROOT / f"{split}-sources.json"
        if path.exists() and not available:
            self.rows = json.loads(path.read_text(encoding="utf-8"))
        else:
            self.rows = []
            for folder in sorted((ROOT / split).glob("*")):
                for image in sorted(folder.glob("*-image.png")):
                    mask = image.with_name(image.name.replace("-image.png", "-mask.png"))
                    if mask.is_file():
                        self.rows.append({"image": {"file": image}, "mask": {"file": mask},
                                          "scene": folder.name})
        self.train = train
        if not self.rows:
            raise RuntimeError(f"Missing LoveDA pairs for {split}")

    def __len__(self):
        return len(self.rows) * 4

    def __getitem__(self, i):
        row = self.rows[i // 4]
        with Image.open(ROOT / row["image"]["file"]) as source, Image.open(ROOT / row["mask"]["file"]) as truth:
            span_x = source.width - TILE
            span_y = source.height - TILE
            x = min(span_x, (i % 2) * TILE)
            y = min(span_y, ((i % 4) // 2) * TILE)
            if self.train:
                x = max(0, min(span_x, x + random.randint(-128, 128)))
                y = max(0, min(span_y, y + random.randint(-128, 128)))
            box = (x, y, x + TILE, y + TILE)
            image = np.array(source.crop(box).convert("RGB"), dtype=np.uint8)
            mask = np.array(truth.crop(box), dtype=np.uint8)

        if self.train:
            rotations = random.randint(0, 3)
            image = np.rot90(image, rotations)
            mask = np.rot90(mask, rotations)
            if random.random() < 0.5:
                image = np.fliplr(image)
                mask = np.fliplr(mask)

        # LoveDA 0 is padding; map unmodified original labels 1..7 to 0..6.
        if np.any(mask > N_CLASSES):
            raise RuntimeError("Unexpected label in original LoveDA PNG")
        return torch.from_numpy(image.transpose(2, 0, 1).copy()), torch.from_numpy(mask.copy())


def update_stats(histogram, prediction, target):
    valid = target >= 0
    counts = torch.bincount(target[valid] * N_CLASSES + prediction[valid], minlength=N_CLASSES ** 2)
    histogram.add_(counts.reshape(N_CLASSES, N_CLASSES))


def metrics(histogram):
    histogram = histogram.cpu().numpy()
    intersection = np.diag(histogram)
    union = histogram.sum(0) + histogram.sum(1) - intersection
    present = union > 0
    scores = intersection[present] / union[present]
    return {"mIoU": round(float(np.mean(scores)), 6), "pixels": int(histogram.sum()),
            "accuracy": round(float(intersection.sum() / histogram.sum()), 6),
            "class_iou": {CLASS_NAMES[index]: round(float(intersection[index] / union[index]), 6)
                          for index in range(N_CLASSES) if present[index]},
            "class_true_pixels": {name: int(count) for name, count in zip(CLASS_NAMES, histogram.sum(1))}}


def loss_for(logits, aux, labels, weights):
    valid = labels >= 0
    main_ce = F.cross_entropy(logits, labels, weight=weights, ignore_index=-1)
    target = F.one_hot(labels.clamp_min(0), num_classes=N_CLASSES).permute(0, 3, 1, 2) * valid[:, None]
    probs = logits.float().softmax(dim=1) * valid[:, None]
    numerator = 2 * (probs * target).sum(dim=(0, 2, 3))
    denominator = (probs + target).sum(dim=(0, 2, 3))
    dice = 1 - ((numerator + 1) / (denominator + 1)).mean()
    aux_ce = F.cross_entropy(aux, labels, weight=weights, ignore_index=-1)
    return main_ce + 0.35 * dice + 0.4 * aux_ce


def run(args):
    torch.manual_seed(SEED)
    random.seed(SEED)
    torch.set_num_threads(4)
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA required for this local training experiment")
    torch.set_float32_matmul_precision("high")
    device = torch.device("cuda")
    mean = torch.tensor(MEAN, device=device).view(1, 3, 1, 1)
    std = torch.tensor(STD, device=device).view(1, 3, 1, 1)
    weights = torch.tensor([0.7, 1.15, 1.5, 1.1, 1.45, 1.0, 0.85], device=device)
    model = load_network(imagenet=not args.resume).to(device)
    optimizer = torch.optim.AdamW([{"params": model.backbone.parameters(), "lr": 2e-4},
                                   {"params": model.decoder.parameters(), "lr": 7e-4}],
                                  weight_decay=0.01)
    if args.resume:
        state = torch.load(ROOT / args.resume, map_location="cpu", weights_only=True)
        model.load_state_dict(state["state_dict"], strict=True)
    history = []
    best = -1
    started = perf_counter()
    for epoch in range(args.epochs):
        train = TilePairs("train", train=True, available=args.available)
        val = TilePairs("val", train=False, available=args.available)
        train_loader = DataLoader(train, batch_size=args.batch, shuffle=True, num_workers=0)
        val_loader = DataLoader(val, batch_size=args.batch, shuffle=False, num_workers=0)
        model.train()
        loss_sum = torch.zeros((), device=device)
        print(f"epoch {epoch + 1}: {len(train.rows)} Train, {len(val.rows)} Val, {len(train_loader)} steps",
              flush=True)
        for step, (image, labels) in enumerate(train_loader, 1):
            image = (image.to(device, non_blocking=True).float() / 255 - mean) / std
            labels = labels.to(device, dtype=torch.long) - 1
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logits, aux = model(image)
                loss = loss_for(logits, aux, labels, weights)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            loss_sum.add_(loss.detach())
            if step % 20 == 0:
                print(f"training {step}/{len(train_loader)} loss={loss_sum.item() / step:.3f} "
                      f"elapsed={perf_counter() - started:.1f}s", flush=True)
        model.eval()
        histogram = torch.zeros((N_CLASSES, N_CLASSES), dtype=torch.int64, device=device)
        with torch.inference_mode():
            for image, labels in val_loader:
                image = (image.to(device, non_blocking=True).float() / 255 - mean) / std
                labels = labels.to(device, dtype=torch.long) - 1
                logits = model(image)
                update_stats(histogram, logits.argmax(dim=1), labels)
        record = {"epoch": epoch + 1, "seconds": round(perf_counter() - started, 2),
                  "train_tiles": len(train.rows), "val_tiles": len(val.rows), "training_loss": loss_sum.item() / step,
                  "metrics": metrics(histogram)}
        history.append(record)
        print(json.dumps(record), flush=True)
        stats = {"initialization": "TorchVision ImageNet1K V1 ResNet18",
                 "architecture_source_sha256": SOURCE_SHA, "seed": SEED, "history": history}
        (ROOT / "unetformer-training-log.json").write_text(json.dumps(stats, indent=2), encoding="utf8")
        score = record["metrics"]["mIoU"]
        if score > best:
            best = score
            temporary = ROOT / "unetformer-local-best.part"
            torch.save({"state_dict": model.state_dict(), "validation": record}, temporary)
            temporary.replace(ROOT / "unetformer-local-best.pth")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--epochs", type=int, default=6)
    parser.add_argument("--batch", type=int, default=4)
    parser.add_argument("--available", action="store_true", help="Train on files present during concurrent downloads.")
    parser.add_argument("--resume", help="Warm start from a previously trained local state dict.")
    run(parser.parse_args())
