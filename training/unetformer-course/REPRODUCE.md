# 复现 UNetFormer 七类地表覆盖模型

模型使用《ISPRS Journal of Photogrammetry and Remote Sensing》发表的 UNetFormer 架构，采用作者 GeoSeg 实现及 ResNet18 编码器。本课设从 TorchVision ImageNet-1K 权重初始化编码器，用官方 LoveDA 训练集的小样本重新训练七类模型。这里的验证结果对应本课设权重。 [UNetFormer 期刊论文](https://doi.org/10.1016/j.isprsjprs.2022.06.008) [GeoSeg 源码](https://github.com/WangLibo1995/GeoSeg/tree/4093c2bb2b77664ed53a1e665f86d556f3d8c615) [LoveDA 数据](https://zenodo.org/records/5706578)

| 组成 | 来源与验证 |
| --- | --- |
| UNetFormer 源码 | GeoSeg 提交 `4093c2bb2b77664ed53a1e665f86d556f3d8c615`，GPL-3.0，源码 SHA-256 `b20244bc02c345f7a9948d920fab02ba6f3605ea055400805cb58c0feeecaa7a` |
| ResNet18 初始化 | TorchVision ImageNet1K V1，SHA-256 `f37072fd47e89c5e827621c5baffa7500819f7896bbacec160b1a16c560e07ec` |
| 训练影像 | 官方 Train 各取城市与农村 40 景，固定种子 3109，训练 7 轮、每轮 160 步、512 像素方形裁片 |
| 选优影像 | 官方 Val 各取城市与农村 8 景，固定种子 5627，共 16,545,536 个有效像素 |
| 独立抽检 | 官方 Val 城市 3514 和农村 2522，共 2,097,152 个有效像素，均未用于训练和选优 |
| 已验 ONNX | `unetformer-loveda.onnx`，47,215,809 字节，SHA-256 `f5d673af536e4fb0291cf05c504efb40e4d47e4bd1bc2fc3af84bd895bcd9ec6` |

按影像路径排序后，在每个域内用预设种子进行无放回抽样。下载脚本分段读取原始 ZIP，通过条目 CRC 和字节长度检验图像，并在 JSON 中记录每张影像、标签的路径与 SHA-256。LoveDA 标签 0 作无效像素，原始标签 1–7 对应背景、建筑、道路、水体、裸地、林地、农田。

## Windows PowerShell

在 `fetch_inputs.py`、`train_unetformer.py` 和 `export_candidate.py` 所在目录运行。已在 Python 3.11、NVIDIA RTX 4060 Laptop 8 GB、CUDA 12.4 的环境完成训练及 CPU 导出验证。

```powershell
python -m venv .venv
$runPy = Join-Path $PWD '.venv/Scripts/python.exe'
& $runPy -m pip install torch==2.6.0 torchvision==0.21.0 --index-url https://download.pytorch.org/whl/cu124
& $runPy -m pip install numpy==1.26.4 pillow==11.1.0 requests==2.32.5 timm==1.0.15 einops==0.8.1 onnx==1.17.0 onnxruntime==1.28.0
$geoSegBase = 'https://raw.githubusercontent.com/WangLibo1995/GeoSeg/4093c2bb2b77664ed53a1e665f86d556f3d8c615'
Invoke-WebRequest "$geoSegBase/geoseg/models/UNetFormer.py" -OutFile './UNetFormer.py'
Invoke-WebRequest "$geoSegBase/LICENSE" -OutFile './GeoSeg-LICENSE'
$env:GEOSEG_UNETFORMER_SOURCE = (Resolve-Path -LiteralPath './UNetFormer.py').Path
& $runPy ./fetch_inputs.py imagenet
& $runPy ./fetch_inputs.py train --per-scene 40
& $runPy ./fetch_inputs.py val --per-scene 8
& $runPy ./fetch_inputs.py audit
& $runPy ./train_unetformer.py --epochs 7 --batch 2
& $runPy ./export_candidate.py
```

训练权重保存在 `unetformer-local-best.pth`。导出会验证 ONNX 模型、CPU 概率及两幅独立抽检图像，并写出模型文件和 `unetformer-onnx-result.json`。GPU 运算与驱动版本可能影响重新训练生成的检查点和指标。

## 实测检查

ONNX 输入 `rgb` 为 `[1,3,512,512]` 的 float32 原始 RGB，范围 0–1。图内执行 ImageNet 归一化。输出 `probabilities` 为 `[1,7,512,512]`，包含逐像素七类概率。真实城市裁片上 ONNX CPU 和原始 PyTorch 的像素类别完全一致，概率最大绝对误差为 7.16×10⁻⁷，概率和偏离 1 的最大值为 2.39×10⁻⁷。

16 景选优样本的七类 mIoU 为 39.87%，像素准确率为 60.05%。两景独立抽检的 mIoU 为 33.64%，像素准确率为 74.37%。林地在两景里没有真值标记，裸地 IoU 为 0。结果用于课设模型比较和人工图斑核查。
