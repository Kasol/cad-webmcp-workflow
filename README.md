# CAD WebMCP Workflow

供支持 **Site tools / WebMCP** 的 Agent 使用的自然语言 CAD Skill。输入可为文字描述、三视图、参考图片或混合资料；用户可指定全部/部分阶段，也可由 Agent 根据结构与依赖自行拆分。包含团队局域网接入、按需证书准备、工具发现、超时/stale 恢复、提交状态与分阶段画布展示。核心指令不依赖 Codex，仓库中的 OpenAI 元数据和 Codex API 示例只是可选宿主适配。

## 安装与自动触发

仓库根目录就是 Skill 目录，目录名为 `cad-webmcp-workflow`。按所用 Agent 的 Skill 安装方式复制/克隆到它支持的技能目录，并确认 Agent 已加载；分发时排除 `.git`、`.local` 和运行产物。不要覆盖同名已有 Skill。

支持标准 SKILL.md 的客户端读取 name/description；不保证所有 Agent 都支持相同的目录、自动发现策略或 `$skill-name` 语法。Codex 可安装到其个人 skills 目录；其他 Agent 遵从自身文档。`agents/openai.yaml` 不要求其他客户端识别。

description 已覆盖 CAD/cad、WebMCP/webmcp、三维/3D 建模、草图、零件、分阶段/逐步展示等语义。关键字提高相关性，不能强制宿主命中；只出现“统计建模”“训练模型”不应调用本 Skill。无法自动命中时，在宿主支持的方式中明确选择或提及本 Skill。

典型请求：

```text
用 CAD/WebMCP 创建一个外径24、内径13、厚2.5毫米的垫圈。
用 Site tools 分阶段建一个简化赛车，每阶段完成后停5秒。
逐步建模：先底盘，再轮子，最后车盖；每阶段等我说【继续】。
检查当前 CAD 页面为什么 fetchTools 后马上 stale，只读诊断不要建模。
```

明确调用示例（具体语法以宿主为准）：

```text
使用 cad-webmcp-workflow Skill。
先检查当前 CAD Site tools，再完成我授权的模型。
如果要分阶段展示，先问清连续、间隔秒数或等我继续；
提交结果不明先查询原 commandId，不重复创建。
```

## 接入与节奏

[环境接入](references/environment.md) 集中维护两个团队入口和同一个 ZIP 的两个下载地址。首次使用时 Agent 自行判断可达入口；已有可用会话直接继续。只在明确证书/组件需求时按包内说明准备，系统安装和证书信任由用户手动完成。安装 Skill 本身不会安装证书、赋予审批权限或给不支持的 Agent 添加 Site tools。

新建分阶段模型首阶段创建并打开，后续通过同一 target 的 build 追加；继续已有模型则从第一阶段沿用授权 target，不额外创建文档。检查 build_status 和真实画布，并以现有实体数为验收基线。先确认宿主的可见页面/截图能力，不能观看时说明限制。节奏未给时问连续、间隔秒数或等用户【继续】；已给定就执行。长间隔分段等待，不承诺宿主不支持的后台自动续接。

只读临时失败默认最多 4 次预留尝试，包含首次、发现失败和中断尝试；每次执行只派发一个请求，不内部循环。持续旧快照在无未决写入/未保存编辑时可刷新一次，标记在刷新前保留；刷新、重绑或环境重置不重新计数。写入不自动重放。实际客户端更新/重启或用户明确干预后才显式开启新的恢复轮次，Skill 不能保证修复客户端内部缺陷。

## 内容与可选辅助模块

- [SKILL.md](SKILL.md)：通用入口、模式选择、发现、建模与恢复边界。
- [环境接入](references/environment.md)：首次/再次使用、入口、证书和客户端包。
- [浏览器调用](references/browser-session.md)：通用契约及可选 Codex API 示例。
- [模型输入分析](references/model-input.md)：描述、三视图、尺寸假设与关键歧义。
- [分阶段建模](references/staged-modeling.md)：用户指定/Agent 拆分阶段、节奏、检查点、同文档追加与继续指令。
- [回执](references/modeling-receipts.md)：创建/build/导出状态、未知结果和发布验收。
- [诊断](references/diagnostics.md)：重试、刷新、客户端更新与错误分层。
- [webmcp-session.mjs](scripts/webmcp-session.mjs)：可选的公开浏览器 API 辅助模块，不是浏览器驱动、HTTP 客户端或独立 MCP 服务。

辅助模块只在宿主支持本地 ESM、标准 Web Crypto 和它的公开接口契约时使用，否则遵循文字流程。**0.3.0 改为显式分步调用**：prepareRead 并保留 checkpoint → 单独 discover（必要时）→ 单次 read；状态用 prepareStatus → 必要发现 → status。重试由调用方依据剩余预算安排，不再内置退避等待或刷新。环境重置用 recoveryCheckpoint 恢复次数、刷新标记和写入回执；检查点留在可跨重置恢复的任务记录，不自动落盘。完整示例见 [浏览器调用](references/browser-session.md)。

## 验证与分发边界

Node.js 20 或更高版本可运行 `npm test`，`npm run validate` 检查该仓库支持的元数据格式与本地链接。模拟浏览器回归不代表每个 Agent 的实机 Site tools、证书安装和自动触发已验收。实际工具以当前页面为准。

不把运行日志、截图、客户端配置、CA 文件、凭据或用户模型纳入仓库。安装根证书及更新客户端依赖用户/管理员实际环境，本仓库不包含或自动执行这些安装步骤。
