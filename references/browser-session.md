# 浏览器调用与宿主适配

## 通用契约

先读当前 Agent 返回的浏览器/Site tools API 文档。以本聊天、用户允许的浏览器和当前页面为边界，依次完成：

```text
发现浏览器和标签页 → 绑定实际目标 → 发现页面工具和输入 schema
→ 用本次完整工具名调用 → 核对业务结果与页面
```

`fetchTools()`、`tools.call()` 是某些宿主的公开接口名称，不要求所有 Agent 都实现同名 API。宿主以独立工具暴露 Site tools 时使用它实际提供的发现/调用方式；不要虚构一个通用浏览器 SDK。

- 仅用文档明确公开的标签页元数据、工具定义、截图和调用接口。宿主的普通 HTTP/MCP 工具不自动等同于页面 Site tools。
- 浏览器/标签页 ID 和动态工具后缀来自本次发现。执行环境重置后重建失效的变量与工具对象；浏览器仍连接时不换控制通道或接管别的聊天的页面。
- 打开/绑定超时后先列出现有标签页。若宿主文档提供不附带完整 AX/DOM 抓取的轻量 `tabs.get`，可在同一浏览器中使用它；原生 UI 读取受限不代表 Site tools 必然不可用。明确权限/会话拒绝仍需遵守。
- 绑定、发现和审批调用拆成短执行。一次尽量只派发一个 Site tool；工具目录只需读取一次，不反复输出所有 schema。
- 不盲等 networkidle。CAD 页面可能持续轮询，按页面已加载、URL 稳定和实际工具调用判断；已有正确页面不反复 goto。
- 采用宿主合适的超时预算。工具 timeout 可能只控制 execute，不包含审批和桥接等待；外层执行预算过短会反复销毁本来可用的环境。不要靠并发多次审批或极短 timeout 加速。

## 使用 Codex 时的可选示例

以下仅在本次宿主文档支持对应 API 时适用，不是本 Skill 的依赖，也不能照抄其他聊天的数字 ID。

```js
// 首次调用/环境重置时，按宿主要求先单独执行允许的入口并阅读返回文档。
// const browser = await cua.getBrowser({ id: 本次发现的内置浏览器ID });

// 后续执行：从真实列表选定 CAD 页，再取得轻量句柄。
// const tabs = await browser.tabs.list();
// const tab = await browser.tabs.get(本次选定的标签页ID);
// const webmcp = await tab.capabilities.get('webmcp');
// const tools = await webmcp.fetchTools();
// nodeRepl.write(tools.description());
```

使用刚发现的完整名称、输入 schema 和工具对象进行调用。导航后替换对象与名称。遵守该宿主的页面保留、截图、手动接管和浏览器活动完成约定。

## 可选 JavaScript 辅助模块

只有宿主明确支持加载本地 ESM，且公开接口与下面的契约相符时，才使用 [辅助模块](../scripts/webmcp-session.mjs)。不能使用模块时直接执行 Skill 的通用流程，不在终端里替代浏览器连接。

0.3.0 调整了辅助模块调用方式：不再内部重试、重新发现或等待。需要注入 `expectedOrigin`、`resolveTab()`；后者只定位本任务的同一页面，不创建替代页。可选 `waitForReady(tab)` 只用于必要导航等待；`onEvent` 接收脱敏内存事件，不自动上传或落盘。运行环境需支持标准 Web Crypto、TextEncoder 和 structuredClone。

```js
const session = createCadWebMcpSession({
  expectedOrigin: selectedOrigin,
  resolveTab: async () => browser.tabs.get(chosenTabId),
  maxReadAttempts: 4
});
await session.discover(); // 阅读返回的实际定义，再选择操作。
```

它针对具有 `tab.url()`、`tab.capabilities.get('webmcp')`、`fetchTools()`、公开 JSON `description()` 和 `call(name,input,options)` 的宿主。目录不兼容或来源歧义会停止；不会探查宿主私有字段、调用页面原生 executeTool、直接 HTTP 或重新注册网站工具。

### 分开预留、发现和调用

以下代码块分别在独立执行中运行，不合并为一个重试循环。`保留(...)` 表示宿主支持的任务检查点输出/记录方式，不是模块 API；它必须能在 REPL 被重置后找回，不能仅赋值到同一个 REPL 变量。检查点只由模块返回，不自动写磁盘或上传。

```js
const reservation = await session.prepareRead('cad.page_context', {});
// 保留(reservation.checkpoint)，再进行任何浏览器异步操作。
```

```js
// 初次发现、导航或恢复需要；快照仍有效时可省略。
const definitions = await session.discover();
// 阅读当前实际定义。
```

```js
try {
  const context = await session.read('cad.page_context', {});
  // 保留有效结果及 session.checkpoint()。
} catch (error) {
  // 保留 session.checkpoint()、error.code 和脱敏的错误摘要。
  // 依据下述决策结束本次执行，不在此 catch 内循环。
}
```

每次 read 最多派发一次，不隐式 discover；没预留报 READ_NOT_PREPARED，没快照报 DISCOVERY_REQUIRED。首次先查看目录可以直接 discover；已选定只读操作后的发现/恢复则先预留，使发现失败也计入预算。prepareRead 重复预留同一请求不重复扣次，改变输入不能消费旧预留。

READ_RECOVERY_REQUIRED 表示可在后续执行中恢复：保留 checkpoint、attemptsUsed、attemptsRemaining 和 retryAfterMs，调用方单独等待建议时间，再 prepareRead → 必要 discover → read。默认总计 4 次预留，包含中断/发现失败；退避提示约 1、2、4 秒，模块不 sleep，也没有 waitBeforeRetry 回调。READ_RECOVERY_EXHAUSTED 就停止；明确拒绝、会话归属、业务错误或 INVALID_READ_RESPONSE 不当作瞬时超时重试。响应有效才记录 read.succeeded；不能将空值或缺少必要字段的对象作为握手成功。

### 显式刷新与重置

只有调用方已确认无未保存编辑、无运行中或未知结果写入时，才注入 `refreshReadContext({tab,operation,reason})`，通过宿主公开 reload，安全完成返回 true，否则 false。持续 stale 至少两次、且仍有只读预算时，可单独执行 `prepareRefresh(operation,input)` 并保留返回 checkpoint；下一次执行 `refreshRead(operation,input)`。模块不自动刷新、不顺带发现或调用工具。预留时已消费唯一刷新标记，即使回调拒绝或环境中断也不自动再刷。随后用剩余预算重新预留、发现、调用。

恢复实例时传入 `recoveryCheckpoint`，同时保留原 expectedOrigin 和 resolveTab。未完成预留视为已消费，不复用旧 ticket；原链上限、已用次数、刷新标记和写入回执随检查点恢复，新实例请求更多次数也不扩大原预算。invalidate、普通重绑、其他探针成功均不清除失败链。

只有实际客户端更新/重启完成、用户明确要求再试或真正的新任务，才调用 `resetReadRecovery(operation,input,reason)`，reason 分别为 CLIENT_UPDATED、USER_REQUESTED、NEW_TASK，并记录外部依据；不可自行用 NEW_TASK 绕过同一故障预算。它不清除写入回执。

### 提交与状态

`submit()` 支持 create_model、create_sketch、build、export，使用已发现目录，不自动改计划、添加 defer 或重放。build/export 要求显式 target。提交前先在任务记录保留原输入、origin、commandId/target；随后一次执行 submit。未知结果抛 UNKNOWN_WRITE_OUTCOME，保留 receipt 和 checkpoint，不再次 submit。未决写入阻止刷新和下一笔提交。

状态查询也分步：`prepareStatus(receipt)` 后保留 checkpoint；必要时单独 discover；然后单独 `status(receipt)`。使用原回执，不换 origin/target/commandId。有效终态才结算，running 继续按宿主节奏查询，业务失败仍需调用方报告。环境重置后用 recoveryCheckpoint 或精确原 receipt 恢复状态；检查点含输入哈希、不含完整计划，不代替原计划记录。诊断事件不含原始响应；异常 cause/result 仍需手动脱敏。

cad.open_document 属于导航，按实际 Site tool 调用后 invalidate 并重新 discover。模块不能替宿主保证外层审批时限；仍需根据宿主文档安排预算，不能一次捆绑多个审批请求。
