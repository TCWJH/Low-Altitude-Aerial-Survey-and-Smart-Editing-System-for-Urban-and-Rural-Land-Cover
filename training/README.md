# 训练侧(负责人 B)
1. 下载 LoveDA(~6GB): mmseg 官方文档有 Zenodo wget 命令;`tools/convert_datasets/loveda.py` 整理
2. 组合配置 configs/loveda_convnext_base_upernet_768.py(见上)
3. 训练产物 .pth 放仓库根 models/ 目录(compose 挂载 /app/models)
4. 没有现成 ConvNeXt-B+UPerNet 的 LoveDA 权重 -> 先用官方 SegFormer/UPerNet 权重联调,再换
