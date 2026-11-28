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
- [ ] M2c 比分图
  - 对局每步评分采集与曲线展示（复用分析流）
  - 验收：曲线与引擎分数一致，走子实时更新

## M3 开局库

- [ ] OBK/XQB 本地库读取与选招策略（含库延迟、脱谱步数）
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

已完成：M0、M1a、M1b、M2a、M2b。
进行中：无。
下一步：M2c（比分图），随后 M3。
