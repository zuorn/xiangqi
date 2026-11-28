# TCHESS Tauri 迁移 TODO

> 约定：每完成一项把 `[ ]` 改为 `[x]`，并写清验证方式；详细实现记录见 `docs/superpowers/plans/`。
> 权威性：`src/main/java` 与 `pom.xml` 只读，Java 行为是验收基准；规则/记谱只存在于 `xq-core`。

## 全局门槛（每个里程碑收尾时复核）

- `cargo test --workspace` 全绿（含 Java 差分 fixtures）
- `npm run build`（vue-tsc + vite）通过
- `npm run tauri dev` 真实窗口验证；涉及引擎时关闭应用后无残留进程
- 不执行 git commit / push（由项目所有者提交）

## M0 脚手架 ✅ 2026-11-29

- [x] Tauri 2 + Vue 3 + TS + Vite 工作区（`crates/xq-core`、`src-tauri`、`web`），单实例窗口
- 验收：`npm run tauri dev` 起窗口；`cargo check --workspace`、`npm run build` 通过

## M1 规则与棋盘 ✅ 2026-11-29

- [x] M1a `xq-core` 规则内核（走子生成/合法性/将军/将死/中文记谱）+ Java 差分 fixtures
- [x] M1b Canvas 棋盘渲染与鼠标走子（选中、最近一步、送将拦截、将死、重新开始）
- 验收：差分测试全绿；人工双面完整对弈可走完；界面与 Java 版棋盘一致（截图核对）

## M2 引擎

- [x] M2a 引擎管理 + 实时分析 2026-11-29
  - UCI/UCCI 探测、配置持久化（`engines.json`）、添加/删除/切换
  - 实时 `info` 流：深度/分数/NPS/时间/MultiPV/中文 PV；棋盘最佳着法箭头
  - 验收：Pikafish 真机 3 路分析、走子自动重分析、停止/退出无残留进程
- [x] M2b 自动对弈 + 思考设置 2026-11-29
  - 引擎执红/执黑，`bestmove` 驱动自动走子；思考模式：固定时间/固定深度/固定节点/无限（立即走子）
  - 验收：Pikafish 真机多回合人机对弈至将死；四种思考模式生效；轮引擎时棋盘锁定、停手可控、分析↔对弈切换无错招
- [x] M2c 比分图 2026-11-29
  - 侧栏底部「局势图」Canvas 曲线：rank-1 评分按红方视角采集（将杀 ±(30000−步数)），Java 三段坐标（±333/±900/±9999），悬停显示步数与分数
  - 验收：曲线数值与引擎第 1 路一致（黑走取反已核对）；走子实时更新；重开清空；点击跳转留待 M4 棋谱树

## M3 开局库

- [x] M3a 本地库完整对等 2026-11-29
  - `crates/xq-formats`：XQB（私有位图 key + 镜像）、冰河 OBK（自研 bhobk 读取器）、PF 三种本地库；Zobrist/vmove 逐位对齐 Java
  - 四种选招策略（最佳分数/最佳胜率/正分随机/全随机）；各库先排序再按库序拼接；脱谱即停查本地库
  - Tauri `books.json` 持久化与 `book_*` 命令；`engine_analyze` 查库快速通道（库延迟、脱谱步数、无限分析不取库招、停止/重开可取消待发库招）
  - 侧栏「开局库」面板：启用开关、添加/移除、策略/脱谱/延迟设置、库招列表、双击走子
  - 验收：`cargo test -p xq-formats` Java 差分 5 项全绿（Zobrist、vmove、XQB key、逐库结果、合并顺序）；真实窗口待下列人工清单
- [ ] PGN 开局库
- [ ] 云库（可选，网络不可用时降级）
- 验收：相同局面下库招与 Java 版一致（差分脚本核对）

## M4 棋谱

- [ ] PGN 读写（含中文数字/ASCII 数字变体）
- [ ] XQF、CBR、TXQ 读写
- [ ] 棋谱树/回放/自动保存
- 验收：Java 版样本全部可读；保存文件用 Java 版可读回

## M5 识别与连线

- [ ] 图片识局（YOLO + 模板匹配）
- [ ] 截屏 + 前台/后台连线自动走棋
- 验收：常见平台自动走棋稳定

## M6 发布

- [ ] NSIS 安装包 / 便携包
- [ ] 自动更新与使用文档
- 验收：可替换旧版发布

## 当前状态

已完成：M0、M1a、M1b、M2a、M2b、M2c、M3a。
进行中：无。
下一步：M3 人工窗口核对（可选夹具见 `crates/xq-formats/tests/fixtures/`），随后 M4；PGN 库/云库按需再开。
