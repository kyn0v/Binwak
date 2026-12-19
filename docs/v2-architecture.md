# Binwak V2 架构与演进规格

> 本文是 Wave 1–4 重构与开发的唯一事实来源（Single Source of Truth）。一切数据模型、接口契约、客户端同步与删减决策均以此为准。

## 执行状态

| Wave | PR | 状态 | 范围 |
|---|---|---|---|
| Wave 0 | #202 | 已合并 | 清理 `webhooks` 与基线收敛 |
| Wave 1 | #209 | 已合并 | V2 Schema、迁移（`0002_v2_schema.sql`）、共享契约与 `ENABLE_PLAZA` |
| Wave 2 | #210 | 已合并 | 后端 V2 服务、客户端 Platform 适配层与 Read Cache + Bounded Outbox |
| Wave 3 | #211 | 已合并 | UI 拆解、短笔记/地点打卡、灵感词包、UGC 配图、P2P 分享与拍立得导出 |
| Wave 4 | #212 / #213 | 已合并 | 本机 Admin CLI、废弃表/路由下线（`0003_drop_legacy_tables.sql`）、微信开发者工具 E2E 验收与 `mp-weixin` 运行时修复 |
| V2 加固 | #214–#218 | 已合并 | 本地私有照片路径签名下载与 `shareToken`、生产审核 fail-closed 与孤儿配图 GC（`gc-media`）、有状态 Refresh Token 轮换与注销、Outbox 4xx 防队头阻塞与 Store 作用域释放、V1 遗留类型/开关清理 |

---

## 1. 产品意图与第一性原理

### 核心闭环
选择或创建 **N×N（3×3–6×6）** 城市漫步 Bingo 卡 → 离线或在线完成打卡（勾选项 / 拍照 / 短笔记 / 可选地点名）→ 达成 Bingo → 导出干净的**拍立得风格图片**，或通过**点对点卡片分享**发给好友直接开玩。

### 账号与形态现实
- **当前阶段**：个人主体微信小程序（受个人类目与 UGC 审核约束，重轻量、工具感、点对点社交）。
- **未来目标**：App Store 原生/跨端应用（核心逻辑与平台能力解耦，未来接入 Apple Sign-In 与系统分享）。
- **可插拔广场（`ENABLE_PLAZA`）**：公开 UGC 模板广场通过 feature flag `ENABLE_PLAZA` 控制开关，延后至下一阶段单独评估审核策略（GitHub Issue #201）。广场模板与点对点分享卡片**共用同一套不可变 `Template` 快照模型**，不做两套数据结构。
- **零创始人瓶颈的 UGC 配图**：任意用户可为自己创建/分享的格子上传配图（`illustration_key`），服务端上传即走内容安全审核（`imgSecCheck` / 审核网关），不依赖管理员后台代传或按词匹配。

### 明确删减项（KISS）
| 删减项 | 现状与处理 | V2 替代方案 |
|---|---|---|
| `webhooks` 表与路由 | Wave 0 已清理 | 无（YAGNI） |
| `word_banks` 个人词库表与词库管理页 | 删除表、API 与独立页面 | 内置只读主题词包 + 格子直编 + 轻量「🎲 灵感词 / 随机填满」选择器 |
| `illustrations(word, user_id)` 按词匹配表与跨用户文件拷贝 | 删除表、API 与拷贝逻辑 | 格子级只读 `illustration_key`（随 `Template` 快照引用，不复制文件） |
| `local \| cloud` 双模式图片存储切换 | 删除 `users.image_storage` 与设置项 | 统一「离线本地拍摄缓存 → Outbox 自动上传云端」 |
| 剪贴板分享码（`shareCode.ts`） | 删除编解码与粘贴导入 | 统一为微信点对点分享卡片（`onShareAppMessage`）+ 拍立得导出（可开关的极简小程序码） |
| 冗余字段与死文件 | 删除 `boards.is_active`、`boards.published_template_id`，以及 `TabBar.vue`、`PublishTemplatePanel.vue`、`handDrawnStyle.ts` | 当前选中 Board 由客户端会话态记住；模板关系仅保留单向溯源 `source_template_id` |
| HTTP 管理后台接口（`/api/admin`） | Wave 4 移除 `/api/admin` 路由、管理员 JWT/密码配置及 Nginx admin 特殊转发 | 极简本机服务端 CLI（`stats` / `hide-template` / `delete-user`），底层复用 `deleteUserCascade` 领域服务（兼顾未来 App Store 用户自助注销账号合规） |

---

## 2. 极简数据模型（SQLite V2 Schema 与向后兼容迁移）

### V2 核心表结构

```sql
-- 1. 用户表（未来 App Store 阶段按需新增 auth_identities 表或 provider 列接入 Apple Sign-In，当下不过度设计）
CREATE TABLE users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  openid     TEXT    NOT NULL UNIQUE,
  nickname   TEXT    DEFAULT NULL UNIQUE,
  kind       TEXT    NOT NULL DEFAULT 'wechat', -- 'wechat' | 'system'
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 2. 用户的 Bingo 卡片
CREATE TABLE boards (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_template_id INTEGER DEFAULT NULL REFERENCES templates(id) ON DELETE SET NULL,
  title              TEXT    NOT NULL DEFAULT 'Binwak',
  grid_size          INTEGER NOT NULL DEFAULT 5 CHECK (grid_size BETWEEN 3 AND 6),
  theme              TEXT    NOT NULL DEFAULT 'mono',
  is_favorite        INTEGER NOT NULL DEFAULT 0,
  created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 3. 卡片格子（打卡记录直接内聚在格子上）
CREATE TABLE cells (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id         INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  title            TEXT    NOT NULL DEFAULT '',
  illustration_key TEXT    NOT NULL DEFAULT '', -- 只读配图存储 key
  completed        INTEGER NOT NULL DEFAULT 0,
  completed_at     DATETIME DEFAULT NULL,
  photo_key        TEXT    NOT NULL DEFAULT '', -- 私有打卡照存储 key
  note             TEXT    NOT NULL DEFAULT '', -- 打卡短笔记
  location_name    TEXT    NOT NULL DEFAULT '', -- 可选地点名（纯文本，非强制定位）
  UNIQUE(board_id, position)
);

-- 4. 不可变模板快照（点对点分享与广场复用同一模型）
CREATE TABLE templates (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          TEXT    NOT NULL,
  description    TEXT    NOT NULL DEFAULT '',
  grid_size      INTEGER NOT NULL CHECK (grid_size BETWEEN 3 AND 6),
  category       TEXT    NOT NULL DEFAULT 'creative',
  visibility     TEXT    NOT NULL DEFAULT 'unlisted', -- 'unlisted'（点对点分享）| 'public'（广场公开）
  is_pinned      INTEGER NOT NULL DEFAULT 0,
  favorite_count INTEGER NOT NULL DEFAULT 0,
  use_count      INTEGER NOT NULL DEFAULT 0,
  status         TEXT    NOT NULL DEFAULT 'active',   -- 'active' | 'hidden' | 'deleted'
  created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 5. 模板格子快照
CREATE TABLE template_cells (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id      INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  title            TEXT    NOT NULL DEFAULT '',
  illustration_key TEXT    NOT NULL DEFAULT '',
  UNIQUE(template_id, position)
);

-- 6. 广场互动统计（仅 ENABLE_PLAZA 开启或复用计数时写入）
-- template_favorites(id, user_id, template_id, created_at, UNIQUE(user_id, template_id))
-- template_uses(id, user_id, template_id, created_at, UNIQUE(user_id, template_id))
```

### 关键领域不变量
- **取消打卡 / 删除照片**：置 `photo_key = ''`、`completed = 0`、`completed_at = NULL`，并立即删除不再被任何行引用的私有打卡照片文件；`note` / `location_name` 按需保留或清空由接口显式传入，`illustration_key` 保持不变。
- **点对点分享 vs 广场**：用户点击分享时，服务端将当前 Board 的 `title / grid_size / cells(position, title, illustration_key)` 固化为一条 `visibility = 'unlisted'` 的 `templates` 快照，返回 `templateId` 写入微信分享路径；开启 `ENABLE_PLAZA` 后，广场列表仅查询 `visibility = 'public' AND status = 'active'`。
- **配图生命周期**：`illustration_key` 可同时被 `cells` 与 `template_cells` 引用，仅当两表引用计数均归零时才可物理回收。

### 生产库 `bingo.db` 安全迁移策略（`0002_v2_schema.sql`）
1. **迁移前备份**：发布脚本先执行 `sqlite3 bingo.db ".backup bingo.db.pre-v2.bak"`，确保可原子回滚。
2. **外键与事务控制**：`migrate.ts` 在事务内执行 SQLite 标准重建表（12-step copy-table）迁移；因 SQLite 不允许在事务内切换 `PRAGMA foreign_keys`，在执行 `0002` 前由 runner 设置 `PRAGMA foreign_keys = OFF`、事务内重建并迁移数据、提交前校验 `PRAGMA foreign_key_check` 返回空集，再恢复 `PRAGMA foreign_keys = ON`。
3. **无损字段映射**：
   - `users`：重建移除 `image_storage`，保留全部 `id, openid, nickname, kind, created_at, updated_at`。
   - `templates`：新增 `visibility TEXT NOT NULL DEFAULT 'public'`（历史广场模板保持 `'public'`，新建 P2P 快照由代码显式写 `'unlisted'`）。
   - `template_cells`：重建将 `image_path` 迁移为 `illustration_key`。
   - `boards`：重建新增 `source_template_id = NULL`，移除 `is_active`、`published_template_id`。
   - `cells`：重建将 `image_name` → `photo_key`、`illustration_path` → `illustration_key`，新增 `note = ''`、`location_name = ''`，完整保留历史照片 key、配图 key、打卡状态与 `completed_at`。
4. **废弃表清理时机**：`webhooks` 在 Wave 0 / `0002` 移除；`word_banks` 与 `illustrations` 仅在 Wave 1–2 代码彻底移除读写引用、且预演迁移校验行数与外键均通过后，在迁移收尾（或独立 `0003_drop_legacy_tables.sql`）安全 `DROP TABLE IF EXISTS`。

---

## 3. 同步与存储架构（Server-Truth + Bounded Outbox）

摒弃「双状态互相回灌」的旧模型，改为**服务端单一事实源 + 客户端受限出箱队列**：

- **服务端（Single Source of Truth）**：所有 Board、Cell 与媒体文件最终状态以 `bingo.db` 和云端存储为准。
- **客户端读缓存（Read Cache）**：
  - 按 `userId` 命名空间分桶存储紧凑的 Board/Cell 快照，**彻底删除 `recovery` 重复备份存储**。
  - 每次拉取服务端列表或详情后，按服务端集合对账：立即清理已删除 Board 的本地缓存与孤立临时图片文件。
- **受限出箱队列（Bounded Outbox）**：
  - 记录离线/弱网下的用户变更：`cell.update`（标题/笔记/地点/勾选）、`cell.uploadPhoto`（本地临时路径 → 上传换取 `photo_key` → 绑定格子）、`cell.unmark`（清照片并取消打卡）、`board.meta`（标题/收藏）。
  - **执行特性**：UI 立即乐观更新（离线零阻塞）；持久化到 `platform.storage` 防杀进程丢失；联网后按序串行冲刷（单飞锁防并发乱序），同一格子连续文本编辑可合并（coalesce），队列容量与重试次数设上限（超出提示用户手动重试，不无限膨胀）。
  - **收尾清理**：`cell.uploadPhoto` 成功后以服务端返回覆盖读缓存，并立即删除对应本地临时图片；取消打卡时若队列中仍有未发出的同格上传任务则直接撤销。

---

## 4. App Store 就绪边界（Platform Boundary）

通过严格的依赖方向隔离微信小程序耦合，保证未来迁移 iOS / 跨端时复用核心代码：

```
client/src/
├── pages/ & components/     # 视图层（只读 stores，调用 actions）
├── stores/                  # 平台无关：状态管理、Read Cache、Bounded Outbox
├── services/api/            # 平台无关：HTTP 封装、Token 刷新、强类型接口
├── platform/                # 薄适配层（对外仅暴露 TS 接口）
│   ├── index.ts             # 接口定义：storage / auth / media / share / canvas
│   └── mp-weixin/           # 微信小程序实现（唯一允许调用 wx.* / uni.* 的底层目录）
└── shared/（仓根）           # 平台无关：DTO 类型、预设词包、Bingo 连线纯函数
```

| 适配器 | 微信小程序当前实现 | 未来 App Store 替换点 |
|---|---|---|
| `storage` | `uni.getStorageSync` / 文件配额清理 | MMKV / SQLite / FileSystem |
| `auth` | `wx.login` → `/api/auth/login` | Apple Sign-In / OAuth |
| `media` | `chooseMedia` + 压缩 + `uploadFile` | 原生相册/相机 + HTTP multipart |
| `share` | `onShareAppMessage`（携带 `templateId`） | Universal Link + 系统分享面板 |
| `canvas` | 离屏 Canvas 2D 渲染拍立得并存相册 | 原生 CoreGraphics / Skia 渲染 |

**强制约束**：`shared/`、`client/src/services/api/`、`client/src/stores/` 禁止直接引用 `wx.*` 或 `uni.*`。

---

## 5. Wave 1–4 重构路线图与验收门禁

### Wave 1：Schema、迁移与共享契约
- **范围**：落地 `0002_v2_schema.sql` 与 `schema.sql` 对齐；升级 `migrate.ts` 支持外键安全重建迁移；重写 `shared/types.ts` V2 类型与内置只读主题词包；将 `ENABLE_TEMPLATE_PUBLISHING` 替换为 `ENABLE_PLAZA`（默认 `false`）。
- **门禁**：新增迁移测试——使用含真实数据的旧版 `bingo.db` 夹具执行迁移，验证行数零丢失、`photo_key`/`illustration_key`/`visibility` 映射准确、`PRAGMA foreign_key_check` 通过；`shared` 与 `server` 类型检查全绿。

### Wave 2：后端 V2 服务与客户端核心层（Platform + Outbox）
- **范围**：
  - 后端：适配 V2 Schema（支持 `note`、`location_name`、`visibility`、`source_template_id`）；新增 `illustration_key` 用户上传+内容审核接口；完善取消打卡私有照片物理清理与配图引用计数保护；下线 `word_banks`、`illustrations`、`image_storage` 路由与服务。
  - 客户端：建立 `client/src/platform/` 五大适配器；重写 `services/api/` 与 `stores/`（按账号 Read Cache + Bounded Outbox + 孤儿文件回收）。
- **门禁**：后端 Vitest 覆盖 V2 CRUD、unlisted/public 权限隔离、取消打卡删图、配图审核拦截；前端 Vitest 覆盖离线打卡/拍照/取消打卡/弱网重放/合并队列/缓存清理全场景。

### Wave 3：UI 拆解、新能力与历史包袱清理
- **范围**：拆解首页与卡片大组件；实现格子短笔记与地点名打卡弹层、「🎲 灵感词 / 随机填满」预设词包选择器、格子配图上传、点对点分享卡片（`unlisted` 模板直达创建）、拍立得导出（支持切换极简小程序码）；彻底删除 `shareCode.ts`、词库管理页、双存储模式设置及死文件（`TabBar.vue`、`PublishTemplatePanel.vue`、`handDrawnStyle.ts`）。
- **门禁**：`ENABLE_PLAZA=false` 时无广场入口与失效按钮；`ENABLE_PLAZA=true` 时可无报错展示公开模板；`client` 构建（`mp-weixin`）与单测全绿，代码检索确认无残留死代码引用。

### Wave 4：端到端验证、管理端收口与微信开发者工具实测
- **范围**：执行生产结构备份库迁移预演；落实已确认的 Admin 决策——移除 HTTP `/api/admin` 路由、管理员 JWT/密码配置及 Nginx admin 特殊配置，替换为极简本机服务端 CLI（`stats` / `hide-template` / `delete-user`），并沉淀可复用的 `deleteUserCascade` 领域服务（供 CLI 与未来 App Store 用户自助注销账号合规共用）；更新并运行 `client` 的 `uni-automator` E2E 套件（`npm --prefix client run test:e2e:mp`）；在微信开发者工具中完成核心闭环可视化 QA 与截图留档。
- **门禁**：
  1. `server` 与 `client` 全量单元测试通过。
  2. E2E 全链路绿灯：创建卡片 → 灵感词填满 → 离线拍照+笔记+地点打卡 → 恢复联网 Outbox 落库 → 达成 Bingo → 导出拍立得 → 点对点分享卡片导入 → 取消打卡验证服务端照片已清理。
  3. 视觉 QA 确认无布局错位、白屏或异常控制台报错。
