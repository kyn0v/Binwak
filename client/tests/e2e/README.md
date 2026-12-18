# E2E 测试（uni-automator）

基于 uni-app 官方 `@dcloudio/uni-automator`，驱动**真实运行时**做端到端测试：
mp-weixin 走微信开发者工具，h5 走无头浏览器。`program` / `uni` 由测试环境注入为全局对象。

## 目录

- `helpers.ts` — 共享步骤（`TAB_INDEX`、注入 V2 cache fixture、进主页、切 tab、截图）
- `home.e2e.ts` — 主壳冒烟（落主页、V2 2-tab / 可选 3-tab、卡片标题、N×N 网格、切「我的」tab）
- `interactions.e2e.ts` — 交互（格子打卡弹层、编辑模式与格子直编/灵感词、拍立得导出与角落印记开关、完成格子触发 Bingo 弹窗）
- `plaza.e2e.ts` — 广场布局回归（受 `ENABLE_PLAZA` 控制：V2 默认跳过，开启广场后自动启用）
- `visual.e2e.ts` — 主 tab 视觉回归（`tab-plaza` 受 `ENABLE_PLAZA` 控制）
- `*.e2e.ts` — 测试用例（jest 语法）

### V2 特性与驱动交互要点

- **V2 默认 2-tab 布局（`ENABLE_PLAZA = false`）**：底栏仅渲染「挑战 (`0`)」和「我的 (`1`)」两个 tab；
  `helpers.ts` 导出的 `TAB_INDEX` 会随 `ENABLE_PLAZA` 自动切换索引（关闭时 `{ index: 0, profile: 1 }`，
  开启时 `{ index: 0, plaza: 1, profile: 2 }`）。`plaza.e2e.ts` 与 `visual.e2e.ts` 中的广场用例会在
  `ENABLE_PLAZA = false` 时自动 skip。
- **打卡与 Bingo 触发**：V2 点击格子直接弹出 `CellCheckinModal`（`.sheet`），点击 `.action-secondary`
  （「✓ 无图直接打勾」）即可完成打卡，不再依赖原生 `ActionSheet`。`seedBingoReadyBoard()` 预置
  `binwak-v2-cache/guest` 为“第一行差一格成线”，点第 4 格并点击打勾按钮即触发 `.bingo-overlay`。
- mp-weixin automator 对动态绑定的 `#id` 选择器不可靠，优先用 `.class` + 索引（如 `page.$$('.cell')[3]`）。

## 运行

### 微信小程序（mp-weixin）

前置条件（一次性）：
1. 微信开发者工具 → **设置 → 安全设置 → 开启「服务端口」**
2. IDE 已扫码登录

> ⚠️ 若 shell 设了全局代理（`HTTP_PROXY`/`ALL_PROXY` 等，常见于 V2Ray），automator 连本地
> IDE 的 `127.0.0.1:9420` 会被代理劫持而**卡在 `RUNS` 不动**。`test:e2e:*` 脚本已内置
> `NO_PROXY=127.0.0.1,localhost` 并清空代理变量来规避；若仍卡，手动开 IDE 导入对应产物
> 目录后再跑。

> ⚠️ `jest.e2e.config.js` 用 `teardown: 'disconnect'` 跑完**故意留着 IDE**，因此实例会一直占着
> 自动化端口 `9420`；下次 `launch: true` 起的第二个实例绑不上 9420 会再次**卡在 `RUNS`**（崩溃/
> 中断的运行也会留下同样的残留）。`pretest:e2e:mp`（`node tests/e2e/free-port.js 9420`）会在每次
> 运行前自动 `cli quit` 关掉整个 DevTools 并兜底 SIGKILL 仍占 9420 的进程，自动打破死锁——一般无需
> 手动清理。改了 `mp-weixin.port` 记得同步该脚本参数。

**这套 e2e 只在本地手动跑**（CI 只跑单元测试 + 生产构建，不含本套件）。

每次运行（**无需先手动 build**）：

```bash
npm run test:e2e:mp       # automator 自己编译并启动 DevTools 自动化跑用例
```

> 💡 配置用 `compile: true`：automator 会自己跑 `dev:mp-weixin` 从源码新鲜编译，因此**不需要**
> 提前 `npm run build:mp-weixin`，改完代码直接跑即可。
>
> 🔑 **为什么必须 `compile: true`**：早期用过 `compile: false` + 预构建产物，但普通
> `uni build -p mp-weixin` **不会注入** automator 运行时 hook `wx.$$initRuntimeAutomator`，
> 导致每次都报 `wx.$$initRuntimeAutomator not exists`（运行时找不到该方法）。让 automator
> 自己编译才会注入这个 hook 并正确挂到 `wx` 上。若哪天又见到这个报错，先确认 config 仍是
> `compile: true`，并清掉 DevTools 编译缓存
> （`~/Library/Application Support/微信开发者工具/<profile>/WeappCache/WeappCompileCache/*`）。
>
> ⚠️ 另外 DevTools 首次被自动化控制时可能弹「信任项目 / 允许自动化」3 秒确认框，来不及点会导致
> 运行时起不来。可在 `cli auto` 传 `--trust-project` 跳过，或保持 IDE 已授权状态。

CLI 路径默认 `/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，
可用环境变量覆盖：`WX_CLI_PATH=/path/to/cli npm run test:e2e:mp`。

### H5

```bash
npm run build              # 构建 H5
# 在 dist/build/h5 起静态服务（默认端口 8847），例如：
#   (cd dist/build/h5 && python3 -m http.server 8847)
npm run test:e2e:h5
```

可用 `H5_URL` 覆盖站点地址。

## 写用例要点

- 选择器用 `page.$('.cls')` / `page.$$('.cls')`，文本用 `el.text()`，点击 `el.tap()`。
- 进主页统一用 `gotoMain()`（内部已 seed `binwak-onboarded` 并 `reLaunch`）。
- 切 tab 用 `switchTab(page, TAB_INDEX.xxx)`（V2 默认 2-tab：`index = 0`, `profile = 1`；开启 `ENABLE_PLAZA` 后 `plaza = 1`, `profile = 2`），走真实点击。
- mp-weixin 不支持跨组件选择器；`reLaunch` 后需 `waitFor` 留足渲染时间。
- 文件名用 `*.e2e.ts`，与 Vitest 单元测试（`*.test.ts`）天然隔离，互不影响。

## 配置

- `jest.e2e.config.js` — jest + uni-automator 环境/teardown、平台参数、babel 转译
- `babel.config.e2e.js` — 仅 E2E 用的 TS 转译（项目是 TS6，ts-jest@27 不兼容，故用 babel）
- `setup.image.js` — 注册 jest-image-snapshot 的 `toMatchImageSnapshot` 匹配器

## 视觉回归测试（visual regression）

`visual.e2e.ts` 对已启用的主 tab 截图并与基准图做**像素比对**（jest-image-snapshot）。
V2 默认 `ENABLE_PLAZA = false`，仅校验 `tab-home` 与 `tab-profile` 两张基准图；开启 `ENABLE_PLAZA = true` 时自动纳入 `tab-plaza`。

- 基准图：`tests/e2e/__image_snapshots__/tab-*.png`，**已提交**入库。
- 比对失败时会在 `__diff_output__/` 生成差异图（已 gitignore，仅本地查看）。
- 容差：`helpers.ts` 的 `imageSnapshotOptions`（SSIM + 2% 阈值）吸收抗锯齿差异。

更新基准（首次，或确认 V2 UI 改动符合预期后）：

```bash
UPDATE_SNAPSHOTS=1 npm run test:e2e:mp -- visual.e2e
# 或直接使用 Jest 的 -u 参数：
npm run test:e2e:mp -- visual.e2e -u
```

日常回归（与基准比对，不加环境变量 / `-u`）：

```bash
npm run test:e2e:mp -- visual.e2e
```

**数据稳定性**：视觉用例在进入主页前调用 `seedFixtures()`，清掉本地鉴权与出箱键并向
`binwak-v2-cache/guest` 注入一组**固定的 V2 读缓存数据**（确定的卡片标题、4×4 棋盘内容/完成态、
昵称、主题、角落印记开关）。因此基准图**完全自包含、可复现**，不依赖后端数据或当前日期。

开启 `ENABLE_PLAZA = true` 后，广场（plaza）列表来自 `/api/templates`，在离线测试运行时取不到数据，
视觉用例会在切到广场前调用 `mockPlazaTemplates()` 返回固定的 `PLAZA_TEMPLATES_FIXTURE`，截图后在
`finally` 中调用 `restorePlazaTemplates()` 还原。改动 mock 数据或广场布局后，同样使用
`UPDATE_SNAPSHOTS=1` 重新生成 `tab-plaza.png` 基准图。

