# 【负责人 B】mmseg 组合配置:官方 _base_ 继承,组合即训练(几乎零代码)
# 前置: pip install mmsegmentation(OpenMMLab 官方, Apache-2.0)
# 参考: github.com/open-mmlab/mmsegmentation configs/_base_/datasets/loveda.py
#       + configs/convnext/convnext-base_upernet_... 的模型段
_base_ = [
    '../_base_/datasets/loveda.py',   # 需把 mmseg 仓库的 _base_ 目录相对路径补齐
    '../_base_/default_runtime.py',
]
# TODO(B): crop_size 512->768; num_classes=7; ignore_index=255
# 注意类别映射: mmseg 输出 0..6 -> SQL class_id 1..7
