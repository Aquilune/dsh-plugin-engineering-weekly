# DSH 开发工作流 · 使用与演示

三个包独立安装。只整理科研进展时，安装 engineering-weekly 即可。另两个是事件监听插件，启用后对当前 DSH 配置中的工具调用生效，无须询问模型是否调用它们。

## 安装与停用

在源码根目录执行 npm.cmd ci --ignore-scripts、npm.cmd test、npm.cmd run pack:release，随后按需选用下列命令。安装包在 release 下。每次安装完成后按桌面插件页提示重载，开启新对话。停用时在桌面插件页禁用对应组件并重载。

~~~powershell
dsh plugin --profile desktop add (Resolve-Path .\release\dsh-plugin-engineering-weekly-0.5.0.tgz).Path
dsh plugin --profile desktop add (Resolve-Path .\release\dsh-plugin-code-review-assistant-0.2.0.tgz).Path
dsh plugin --profile desktop add (Resolve-Path .\release\dsh-plugin-git-guardian-0.2.0.tgz).Path
~~~

## 代码评审助手

需求：在 DSH 成功写入代码后提供额外检查，减少忘记复核的情况。支持 edit、write、str_replace_editor 等带单个 file_path 或 path 的编辑操作。只对 Git 工作区内受支持的源文件生效；上限 256 KiB。忽略未变文件、读取、失败、仓库外路径和常见生成目录。编辑器外部保存、任意 Shell 写入和没有单一文件路径的补丁不在监听范围。

1. 用 npm.cmd run demo:history 创建一次性演示仓库。将输出的仓库路径设为 DSH 的项目目录。
2. 发送：「请使用 edit 工具，在 ShippingService.ts 将包邮判断的 >= 99 改为 > 99，先不要提交。请展示编辑工具返回的检查建议。」
3. 预期编辑返回保留原结果，追加「代码复核」、边界用例提示及历史备忘。有可见的 subagent 工具时，还会派发一项只读评审请求，结论由 DSH 后续通知。无可用服务时保留本地分析。真实评审会使用模型额度，模型自行读取目标文件；不把原始 Diff 保存到本地记忆。可在组件配置中设 agentTool: false 只用本地规则，或指定兼容 subagent 的工具名。
4. 以编辑当日为周期再次生成周报，可在「DSH 编辑记录」看到工具、文件、内容摘要和派发状态。编辑记录代表工具观察到的变化，不能证明某人或 AI 编写了整份文件。将已核实结论另写「已审查 提交号：结论」。
5. 工作区与索引的差异可能含编辑前已有的修改。只读是派发给模型的任务要求，子智能体的真实权限取决于 DSH 配置。不会让标记为 subagent 的会话继续递归派发评审。

## Git Guardian

需求：把常见 Git 操作的提醒和限制固定在 DSH 执行链里。默认保护 main、master、production、release 和 release/ 前缀分支。可在组件配置中设置 protectedBranches 字符串数组替换默认精确名称。无法判明目标的复合提交按拒绝处理。推送和普通合并请求 DSH 单次审批；没有审批服务时不放行。常见测试、检查、构建命令失败时追加暂缓合并提示。

执行编辑和受支持的命令工具前，在可识别的本地 Git 工作区尽力记录 HEAD、分支、git status --short 和工具名，不含文件内容，不能用于还原工程。非 Git 目录、无法访问的目录或写入失败时可能没有快照。历史目录位于用户目录下 .dsh-engineering/<仓库分支散列>/，其中 snapshots 存放状态、reviews 存放编辑摘要；可用绝对路径环境变量 DSH_ENGINEERING_HOME 更改根目录。各组件独立写入，周报的 off 模式只控制周报自己的读写。停止相关组件后可以删除对应目录清除记忆。

在源码根目录先执行 `npm.cmd run build`，再运行 `node --test test/e2e/workflow.test.js`。测试向真实 DSH 工具服务注册模拟 pwsh 和 edit 工具，使用本地临时仓库，验证主分支提交、目标不明确的提交、未确认推送及合并无法到达工具体，开发分支提交到达工具体，失败检查附加提示。不会执行真实推送。

作用范围是 DSH 已识别的常见工具与命令文本。它不是系统级 Git hook，无法统一管控 IDE、外部终端、脚本内部操作、别名和动态拼接命令；复杂命令可能误判。仓库服务端的分支保护仍独立生效。
