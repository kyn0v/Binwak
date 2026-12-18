# AGENTS.md

面向 AI agent 与开发者的仓库地图。**README 只讲项目是什么与创作背景；具体怎么开发、怎么跑、代码在哪，看这里。**

## 这是什么

微信小程序版"城市漫步 Bingo 打卡"。采用 **Server-Truth + Bounded Outbox** 架构：
**uni-app (Vue 3)** 前端 + **Express / SQLite** 后端。原 HTTP `/api/admin` 已退役，管理能力统一收口为纯本机服务端 Admin CLI（`npm --prefix server run admin -- stats | list-users | delete-user <id> | list-templates | hide-template <id> | pin-template <id>`），彻底消除 HTTP 管理接口攻击面。

## 技术栈

| 层 | 技术 |
|----|------|
| 客户端 | uni-app, Vue 3, TypeScript, Vite, Vitest, uni-automator (E2E) |
| 服务端 | Express, SQLite, TypeScript, tsx, Vitest |
| 部署 | PM2, Nginx, rsync, GitHub Actions |

环境要求：Node.js 26（见 `.nvmrc`）；微信开发者工具（预览 `mp-weixin` 构建产物）。

## 目录结构

```
.
├── client/          # uni-app 小程序前端
│   ├── src/         # platform / services / stores / pages / components / config / utils / static
│   └── tests/       # Vitest 单元测试 + e2e/（uni-automator）
├── server/          # Express + SQLite 后端（含本机 Admin CLI）
│   └── src/         # app.ts / cli / routes / services / db / middleware / utils
├── shared/          # 前后端共享契约（types.ts / constants.ts）
├── docs/            # 架构与演进文档（v2-architecture.md）
├── deploy/          # PM2 / Nginx 配置、release.sh、setup.sh
├── scripts/         # dev-local.sh、reset-local.sh、deploy-server.sh
└── .github/         # CI workflows、copilot-instructions、skills、agents
```

## 架构要点：Server-Truth + Bounded Outbox

V2 摒弃旧版双状态互相回灌模型，改为**服务端单一事实源 + 客户端受限出箱队列**（详见 [docs/v2-architecture.md](docs/v2-architecture.md)）：

- **服务端（Single Source of Truth）**：SQLite `server/data/bingo.db`（及对象存储）是所有 Board、Cell 与媒体文件的唯一权威状态。
- **客户端读缓存与受限出箱队列（WeChat Storage）**：由 `client/src/stores/readCache.ts`、`outbox.ts`、`appStore.ts` 管理。离线/弱网写入先乐观更新并持久化至 Bounded Outbox，联网后串行冲刷到服务端；拉取服务端数据后以服务端集合对账，自动清理已删除 Board 的本地缓存与孤立临时文件。

想回到"全新第一次启动"仍需按顺序清空服务端库与客户端 Storage（避免残留登录态或未冲刷 Outbox）——见
[dev skill](.github/skills/dev/SKILL.md)。

## 常用命令

根 `package.json` 提供聚合脚本：

| 命令 | 作用 |
|------|------|
| `npm run install:all` | 安装 client / server 全部依赖 |
| `npm run server:dev` | 起后端（持久库 `server/data/bingo.db`） |
| `npm run client:dev` | 构建小程序到 `client/dist/dev/mp-weixin` |
| `npm run dev:local` | 一条命令：起后端 + 客户端 watch 构建 + 打开微信开发者工具 |
| `npm run reset:local` | 重置本地服务端数据库 |
| `npm run type-check` | 前后端 TypeScript 类型检查 |
| `npm run test:all` | 运行服务端、客户端及运维脚本全部单元测试 |
| `npm run test:ops` | 运行 `scripts/tests/` 运维脚本测试 |

测试与本机管理 CLI：

```bash
npm --prefix server run test          # 后端单元测试
npm --prefix client run test          # 前端单元测试
npm --prefix client run test:e2e:mp   # 小程序 E2E（仅本地手动，需开发者工具）
npm --prefix server run admin -- help # 本机 Admin CLI 帮助（stats / list-users / delete-user / list-templates / hide-template / pin-template）
```

> 本地开发、`dev:fresh` 干净库、可视化 QA、重置到全新首启的完整步骤见
> **[dev skill](.github/skills/dev/SKILL.md)**。

## 贡献流程

克隆、建 issue、开分支、起 PR、申请合并的完整步骤见 **[CONTRIBUTING.md](CONTRIBUTING.md)**。

## CI/CD

| Workflow | 触发条件 | 动作 |
|----------|----------|------|
| Server | push main (`server/`, `shared/`, `deploy/`) | 测试 → 构建 → rsync 至远端 → PM2 重启 |
| Client | push main (`client/`, `shared/`) | 测试 → 构建 → 上传至微信 |

## Agent 须知

- **行为铁律 / 命令护栏**：见 [.github/copilot-instructions.md](.github/copilot-instructions.md)（自动加载）。
- **专职 Agent**（`/agent` 选用，见 `.github/agents/`）：
  - [designer](.github/agents/designer/AGENTS.md) — 前端设计：为 `client`（小程序）撰写实现级 UI 规格，或对 PR 前端改动做证据驱动的可视化审查
  - [engineer](.github/agents/engineer/AGENTS.md) — 跨 `client`/`server` 实现功能、修 bug、开 PR
  - [reviewer](.github/agents/reviewer/AGENTS.md) — 用 thermo-nuclear 双维度 rubric 审查 PR、提交 inline 评论；`MODE: ci` 下盯 CI 检查
  - [coordinator](.github/agents/coordinator/AGENTS.md) — 编排 issue → PR 全流程：依次调度 designer/engineer/reviewer，自己不写代码、不评审、不合并
- **可调用技能**：
  - [dev](.github/skills/dev/SKILL.md) — 本地开发、干净库、可视化 QA、重置首启
  - [e2e](.github/skills/e2e/SKILL.md) — 用 uni-automator 驱动微信开发者工具做真机截图/E2E 验证的踩坑手册
  - `/thermos`、`/thermo-nuclear-review`、`/thermo-nuclear-code-quality-review` — 代码审查（见 `.github/skills/`）
