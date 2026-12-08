# 软件课设前端

小组的调查、审核与归档工作台。完整系统的部署步骤见[根目录说明](../README.md)。地图和统计使用 React、Leaflet、ECharts，与 Java 后端通过同源的 `/api/v1` 通信。[小组 AI Studio 原项目](https://ai.studio/apps/7feef4dc-a1f9-4e29-8cb4-42aad6047268)

## 连接本地后端开发

1. 准备 Node.js 22（建议 22.12 或以上）。在仓库根目录按根 README 配置 `.env`，再执行 `docker compose up -d --build --wait db redis backend worker inference`。如果 Docker 前端已占用 3000 端口，先执行 `docker compose stop frontend`。
2. 进入 `frontend`。Windows PowerShell 执行 `Copy-Item .env.example .env.local`；其他终端执行 `cp .env.example .env.local`。检查 `VITE_USE_MOCK=false`。
3. 依次执行 `npm ci` 和 `npm run dev`，打开 [本地工作台](http://127.0.0.1:3000)。Vite 将 API 和进度 WebSocket 转发到本机 8000 端口。联调时通过页面注册，或使用后端演示账号。
4. 提交前运行 `npm run lint` 做 TypeScript 类型检查，然后运行 `npm run build`。

只演示前端时，可在 `.env.local` 设置 `VITE_USE_MOCK=true` 并重新启动 Vite。该模式使用浏览器端模拟数据。完整 Compose 启动默认连接 Java 后端；后端的 `MODEL_VARIANT=mock` 单独控制分割服务，任务、图斑、审核与导出仍通过真实后端。两种本地启动方式都无需 Gemini 密钥。
