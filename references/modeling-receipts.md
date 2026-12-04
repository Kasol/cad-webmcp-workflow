# 建模与任务回执

## 从实际能力出发

capabilities 的 createKinds/appendKinds 表示可接收类型，不保证每种类型都有示例或本轮已经验收。使用 plan_help 的实际输入、单位和引用；明确缺能力时说明限制，不擅自开写权限、不把简化轴坯当成完整螺纹。

建模前保留操作、origin、唯一 commandId、名称、已知 target、是否已提交。分阶段还保留每阶段特征 ID、revision 和节奏。精确输入保留在本地会话，同一命令不换输入；检查点不能只在易失 REPL 变量中。

| 操作 | 原 commandId | 结果不明时查询 |
| --- | --- | --- |
| create_model | plan.commandId | create_status({commandId}) |
| create_sketch | commandId | create_status({commandId}) |
| build | plan.commandId | build_status({commandId,target})，原 target 不变 |
| import_step（若开放） | commandId | create_status({commandId})，按实际 schema |
| export | commandId | export_status({commandId,target})；已知 exportId 时优先用它 |

参数以当前工具为准，不能同时传互斥的 commandId/exportId。显式 target 是三个精确 ID，不混淆源模型与新建结果。

用户要求继续已有模型时，先用 page_context/snapshot 确认授权目标、版本和特征/实体基线，直接使用实际支持的追加或编辑接口。只有明确要求新建/另存模型才使用 create_model；不能为了适配示例把已有模型任务变成新建任务。

## 正常提交与状态

- 若支持 defer，优先异步提交，查询状态到明确 succeeded/failed。accepted、running、queued、submitting 和工具未抛异常都不是完成。
- 状态查询是只读，可按恢复策略有界重试；任务正常返回 running 时按宿主节奏继续轮询并告知用户，不能在一次执行里阻塞等待整个任务。长时间无进展应报告并保留回执，不因此重提交。
- 明确成功后进行几何/页面验收；明确失败后报告原错误、已提交前缀或恢复文档，不假定整个阶段已回滚。
- 响应必须有该操作所需的有效业务字段；缺字段或格式异常时不标记成功。使用可选辅助模块时，状态查询同样先 prepareStatus 并保存检查点，再单独发现、调用 status，详见 [浏览器调用](browser-session.md)。

## 写入结果不明

工具抛超时、stale、断线或环境重置后，保守视为可能已执行；`ok:false` 配合 WEBMCP_CREATE_UNKNOWN、WEBMCP_COMMIT_UNKNOWN 或 WEBMCP_EXPORT_UNKNOWN 也属于结果不明，不是已证明没提交。

先恢复原入口的只读状态查询。状态查不到可能来自服务重启、内存回执淘汰、身份/目标变化或请求没到达，不能区分为“肯定未提交”。按已知 target 的 snapshot、原计划的 feature IDs、revision 和已知文档链接核对；有精确名称且用户允许检索时只查本次名称。用户禁止读取其他文档时保持该边界。

不能确认就暂停该写入，给出原 commandId、已知 target/链接、真实错误与重复风险。不自动新建替代文档、不在另一个 origin 重交、不用新 commandId 掩盖重复创建。

build 回执可能仅在 worker 内存中保存，刷新页面或重启客户端不保证找回回执。模型提交和回执寿命不同。失败阶段的已提交前缀核对后，对剩余修复使用新计划、新 commandId 和当前 expectedRevision。

## 视图发布

阶段 build 的 result.publication 与建模结果分开检查：sent 表示服务端已发送，no-viewer 表示没有活动查看者，failed/unavailable 表示发布失败或缺少发布能力。它们不自动否定已提交模型，也不证明浏览器已渲染。看真实画布、特征树和零件数，不盲重交。

## 导出与成品验收

导出受理/URL 不等于文件已下载。跟踪 export_status，核对格式、源版本、文件名、大小和可用哈希；按用户授权经浏览器下载并确认目标。GLB/STL 网格不保留原生特征，STEP 静态导入不等于从零完成原生草图特征建模。

snapshot、geometry、measure 验证同一 revision 下的实体、尺寸、特征；版本变化时重新读，不能用旧面/边引用测新模型。包围盒不代表所有内部尺寸、孔深、倒角都通过。preview_image 与真实编辑页面分别检查，图像看不清或工具无法量化的项目明确注明。

一次性模型可先用显式 target 验收，再打开成品；分阶段新建模型首阶段就打开，已有模型沿用正确页面，并保持后续可见。导航后重新发现工具、调用 page_context 核对 target，并确认实际页面加载。保留成品页和选定 origin 的链接。
