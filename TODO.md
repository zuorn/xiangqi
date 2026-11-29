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
  - 侧栏底部「局势图」Canvas 曲线：rank-1 评分按红方视角采集（将杀 ±(30000−步数)），Y 轴按当前对局最大评分自适应刻度（1/2/5×10^k，空局默认 ±900；2026-11-29 调整，不再固定 ±333/±900/±9999），悬停显示步数与分数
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

- [x] M4a 棋谱内核 + PGN 读写 2026-11-29（本轮不含 UI）
  - `xq-core::notation::cn_to_step`：中文记谱反解（前/中/后、一二三四五、ASCII→全角、按兵种落点），与 `XiangqiUtils.translateCnMove` 对齐
  - `xq-formats::manual`：`ManualRecord`/`ChessManual` 树模型；PGN 解析（标签、备注、步数、结果、无 FEN 补初始 FEN、` r `→` w `）；中文模式主链反解、ICCS 模式 DFS 全树翻译
  - 编码探测 UTF-8→GBK→ISO-8859-1（BOM 优先且保留 BOM 字符，复刻 Java 怪癖）；写出固定标签序、`null` 元数据、`\r\n`、UTF-8
  - Java fixtures：`tools/fixture-gen/PgnFixtureGen.java`（最小 ChessBoard 桩规避 JavaFX 初始化）+ `manual.json`、7 个 PGN 样本；BOM 样本记录 Java NPE，Rust 侧安全跳过非法记谱
  - 验收：`cargo test --workspace` 80 项全绿（含 PGN 差分 4 项：cnMoves、逐文件树/保存文本、BOM 安全解析、分支只写主链）；`npm run build` 绿
- [x] M4b1 打开与回放 2026-11-29（只读）
  - 后端 `manual_open`（主链视图：元数据、FEN、节点 id/mv/cn/remark；主链含无法解析着法返回 `unparsed_moves`）与 `manual_position`（按着法序列回放局面，非法着法/送将报错）
  - 侧栏「棋谱」面板：打开 PGN、主链着法列表（步号/中文/备注）、首/上/下/末与点击回放、当前步高亮与自动滚动；回放时棋盘只读、自动对弈停止、引擎分析同步当前局面、开局库面板临时收起
  - 验收：`cargo test --workspace` 86 项全绿（`tchess` 新增 5 项：主链解析、BOM 拒绝、初始/黑先回放、非法与送将）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口点选夹具 PGN 回放留待人工核对
- [x] M4b2a 记谱 + 保存 PGN 2026-11-29
  - `xq-formats::manual::build_linear`：起始 FEN + 着法序列重建主链，中文记谱按走子前局面生成；Tauri `manual_save` 写出 PGN（临时文件回读测试）
  - 侧栏「棋谱」当前对局行：步数、未保存/已保存、保存/另存为（自动补 `.pgn` 扩展名）；重新开始重置记录
  - 浏览棋谱时快照原对局（局面、历史、比分、引擎执子），关闭后恢复；浏览期间不记录当前对局
  - 验收：`cargo test --workspace` 91 项（90 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口保存/读回待人工核对
- [x] M4b2a 补充：棋谱两列着法表 2026-11-29
  - 回放与当前对局统一为「行号 | 红方 | 黑方」两列网格，顶部「开始」行；红方着法红色加粗，当前步描边高亮（对局取最后一步）
  - 新增 Tauri `manual_annotate`（复用 `build_linear` 主链中文记谱）为对局历史生成逐步记谱；`historyVersion` 驱动刷新，回放浏览期间不刷新
  - 验收：`cargo test --workspace` 94 项（93 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；真实窗口布局留待人工核对
- [x] M4b3 界面重构：工具栏 / 导航条 / 引擎双侧 2026-11-29
  - 顶部 `tool-buttons-container tool-buttons-container--labels` 工具栏：新局、导入、保存/另存为、引擎执红/执黑、分析、立即出着（图标+文字、激活/禁用态）；侧栏与棋谱面板中的同类按钮移除
  - 棋盘下方导航条：局面标签（当前对局步数 / 第 X / Y 步）与首/上/下/末按钮，打开棋谱后可用
  - 引擎由单一 `engineSide` 改为 `engineRed` / `engineBlack` 双开关，可同时开启（单引擎自对弈）；窗口默认高度 860 → 960、最小 900
  - 验收：`cargo test --workspace` 94 项（93 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 启动无运行时错误；内置浏览器 + IPC 桩核对工具栏/导航条/双侧同时激活；真实引擎自对弈与完整窗口布局留待人工核对
- [x] M4b4 自适应界面 / 设置弹窗 / 更名 RCHESS 2026-11-29
  - 布局按 xiangqiai.com 自适应：棋盘 Canvas 随窗口等比缩放（ResizeObserver，`min(宽比, 高比, 1)`），侧栏超高滚动，任何窗口尺寸下面板互不遮挡
  - 局势图移到棋盘下方导航条之下（高度 112px）；导航条四按钮居中，仅回放棋谱时显示局面标签，当前对局不再显示步数
  - 引擎「思考方式/数值/路数」与开局库设置改为右上角按钮打开的模态弹窗；引擎固定时间默认 5000ms → 1000ms
  - 棋谱面板去掉当局步数与「尚无着法」占位；软件更名 RCHESS（页面标题、窗口标题、productName），窗口最小 980×720
  - 验收：`cargo test --workspace` 94 项（93 通过 + 1 忽略）；`npm run build` 绿；`npm run tauri dev` 窗口标题 RCHESS；内置浏览器 + IPC 桩在 1000×790、约 797×773、742×720 视口下 DOM 包围盒两两求交为 0，两个设置弹窗显示/关闭正常；最小窗口人工核对待做
- [x] M4b5 导航条贴边 / 等距按钮 / 侧栏可拖拽调宽 2026-11-29
  - 棋盘在剩余空间内底部对齐，导航条距棋盘下缘固定 6px、宽度始终等于棋盘缩放宽度（`--board-w`），不会再出现棋盘与导航条之间的大段空白
  - 首/上/下/末按钮改为 `space-evenly` 占满导航条（参考 xiangqiai 布局）；回放步数「第 X / Y 步」从导航条移到棋谱面板标题行
  - 棋盘列与侧栏之间新增拖拽分隔条：侧栏宽度 264–560px 可调（窗口过窄时按可用宽度夹取），松手写入 `localStorage["ui.sideWidth"]`，下次启动恢复
  - 验收：`npm run build` 绿；内置浏览器 + IPC 桩：导航条与棋盘同宽且间距 6px，四个按钮中心等距（42px），拖拽 344→464、上限 560、下限 264、松手清除拖动态并持久化；棋谱标题行显示「第 2 / 3 步」；真实窗口拖拽手感留待人工核对
- [x] M4b6 棋盘贴顶 / 局势图自适应与纵向可调 / 右侧面板纵向可调 2026-11-29
  - 棋盘紧贴工具栏下方（列内自上而下排列，空白不再出现在棋盘上方）；`fit()` 可用高度 = 列高 − 导航条 − 分隔条 − 间隙 − `--chart-h` 预留，缩放上限 1→2，画布后备缓冲按缩放×DPR 重建保持清晰
  - 局势图默认 `flex: 1 1 80px` 填满窗口剩余高度（棋盘到上限后空白留在局势图下方）；新增棋盘/局势图之间的横向分隔条，高度 80–列高−240 可拖，持久化 `ui.chartHeight`
  - 右侧新增两条横向分隔条：引擎（≥200）与棋谱（≥120，展开时隐藏）；开局库自适应剩余高度；持久化 `ui.engineHeight` / `ui.manualHeight`，手动高度时棋谱列表解除 168px 上限
  - 验收：`npm run build` 绿；内置浏览器 + IPC 桩（1146×987）：棋盘顶距工具栏 8px、导航条距棋盘 6px、局势图底=窗口底；拖拽局势图 80→280、钳制 80/630，引擎 336→456、棋谱 67→147，刷新后恢复，控制台无错误；真实窗口手感留待人工核对
- [x] M4b7 走棋音效 2026-11-29
  - 复用 Java `sound/*.wav`（click/move/capture/check/win）复制到 `web/public/assets/sound/`；`services/sound.ts` 用 Web Audio 懒加载解码播放，资源缺失或无音频设备时静默
  - 触发时机对齐 Java `ChessBoard`：选子/换选 click；走后按 绝杀 win > 将军 check > 吃子 capture > 走子 move；送将拦截（self_check）check；引擎与连线走子同走 `game.play()` 自动发声
  - 工具栏末尾新增「音效/静音」开关（喇叭图标随状态变化），持久化 `localStorage["ui.sound"]`，默认开启；再次开启时播放试听音
  - WebView2 加固（修「仍无声音」）：首个 pointerdown/keydown 手势即解锁 `AudioContext` 并预载；播放时若上下文 suspended 则等待 `resume()` 后再 start；Web Audio 失败回退 `HTMLAudioElement`；`tauri.conf.json` 增加 `additionalBrowserArgs`（`--autoplay-policy=no-user-gesture-required` 并保留 Tauri 默认 disable-features）
  - 验收：`npm run build` 绿；内置浏览器资源 200、5 个 wav 均可解码（73/173/308/571/2910ms）、开关切换与持久化正确、14 个按钮无溢出、控制台无错误；真实窗口听感留待人工核对
- [ ] M4b2b 备注编辑、分支树、自动保存（时间戳备份）
- [ ] XQF、CBR、TXQ 读写
- 验收：Java 版样本全部可读；保存文件用 Java 版可读回

## M5 识别与连线

- [x] M5a 图片识局（YOLO）2026-11-29
  - 新增 `crates/xq-recognition`：YOLO11 ONNX 预处理（640 等比 + 灰边）、类别阈值 0.5、分类 NMS 0.45、棋盘框棋子中心回归与逐子落格，公式逐条对齐 Java `Yolo11Model`/`Yolo5Model`
  - ONNX Runtime 采用 `ort` load-dynamic + api-19 加载本地 1.19.2 DLL；`npm run ort` 从 Maven jar 提取到 `target/ort`（不入库）；模型经 Tauri 资源映射复用 `src/main/resources/model/yolov11.onnx`
  - 新增 Tauri `recognize_image`（懒加载模型，线程 2）与工具栏「识局」按钮：选图片 → 识别 → 不合法时确认 → 载入局面；`tools/recognition-probe` 提供 Java 对拍探针与棋盘合成器
  - 验收：`cargo test -p xq-recognition` 5 项全绿、`cargo check --workspace` 通过、`npm run build` 绿；合成整盘图 Java/Rust 识别结果逐格一致（标准开局 FEN，valid=true）；天天象棋网页版真实截图识别留待人工核对
- [x] M5b 前台连线（截屏 + 点击 + 扫描自动走棋/观战）2026-11-29
  - 新增 `src-tauri/src/link`：逐行移植 Java `AbstractGraphLinker` 扫描循环（1s 重建/识别重试、思考中跳过、反向归一化、compareBoard 四分支配对、动画二次确认、2s/3s/5s 定时器）与 `ChessRecognizer.findBoardPosition` 外扩 0.8 格；11 项单测对齐 Java 语义
  - `link/win.rs`：BitBlt 抓屏、GetAsyncKeyState 拾取目标窗口、SetCursorPos + mouse_event 点击（物理像素）；Tauri 命令 `link_start`/`link_stop`/`link_config`/`link_update`，事件 `link://status|init|move`
  - 前端：工具栏「自动走子/观战分析」模式切换、「连线」「连线设置」，按钮组居中、去掉顶部标题/状态行；`LinkPanel` 弹窗（扫描/点击/走子/确认间隔、动画确认、混合识别默认勾选，持久化 `ui.linkSettings`/`ui.linkMode`）；`stores/link.ts` 管理状态机、按 reverse 设定引擎方、观战强制分析、失步换边重载与自动停止；新局/导入/识局时自动断开；引擎选择与「添加/删除」移入引擎设置弹窗
  - 棋盘翻转：工具栏「翻转」按钮（`game.flipped`，棋子/标记/箭头镜像而文字保持正向，点击坐标同步映射）；连线初始化按 `reverse` 自动翻转棋盘；引擎设置「思考」数值恒显示（默认 1000ms，无限思考时置灰）
  - 验收：`cargo test --workspace` 全绿（含 link 11 项）；`npm run build` 绿；天天象棋网页版真实连线留待人工核对
- [ ] M5c 模板混识 + 后台连线
- 验收：常见平台自动走棋稳定

## M6 发布

- [ ] NSIS 安装包 / 便携包
- [ ] 自动更新与使用文档
- 验收：可替换旧版发布

## 当前状态

已完成：M0、M1a、M1b、M2a、M2b、M2c、M3a、M4a、M4b1、M4b2a（含两列着法表补充）、M4b3、M4b4、M4b5、M4b6、M4b7、M5a、M5b。
进行中：无。
下一步：M5b 天天象棋网页版人工核对（自动走子 + 观战分析、窗口移动/缩放、停止路径）；M4b1/M4b2a/M4b3/M4b4/M4b5/M4b6/M3a 真实窗口人工核对（夹具见 `crates/xq-formats/tests/fixtures/`；M4b4/M4b5/M4b6 重点核对最小窗口 980×720、侧栏拖宽、局势图/右侧面板纵向拖拽手感，M4b7 核对音效听感）；M4b2b 备注编辑/分支/自动保存与 XQF/CBR/TXQ 待开；PGN 库/云库按需再开。
