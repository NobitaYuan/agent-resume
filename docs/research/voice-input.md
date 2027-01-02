# AgentResume 语音输入调研

**建议先做可编辑的中文听写。** 比如用户说「参考刚才的复盘，把第二个项目缩到三行，保留 P95 从 2.4 秒降到 0.6 秒」，文字先出现在原输入框中。用户可以核对指标、补选附件，再发给 Codex 或 Claude Code。听写本身不创建简历，也不写入 `resume.json`。

本文只记录方案，未接入录音、下载模型或测量识别效果。两份参考仓库的 Git 更新超时，以下结合官方在线文档和可核对的源码版本。T3 Code 的本地参考版本为 `c9992461`，Orca 的本地参考版本为 `fd450c0c`，所引 Orca 关键实现已与上游 `deda6bb1` 核对。

## 两个项目怎么兼容不同 Agent

| 项目 | 从录音到发送 | 对 AgentResume 的启发 |
| --- | --- | --- |
| [T3 Code 语音说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/voice-input.md) | 默认把听写结果插入草稿。本机识别按需下载模型，也可单独配置云端转写。另有原声消息模式，Codex CLI 需要所选模型支持音频，ACP 需要对端声明相应能力。 | 共享文本输入即可覆盖两个 Agent。若未来需要保留原声，再按连接和模型能力判断。详见[输入框与草稿绑定](https://github.com/pingdotgg/t3code/blob/c9992461e0b3eed76e9eaf8eaf6427793cede059/apps/web/src/components/chat/ChatComposer.tsx#L2424-L2498)。 |
| [Orca 语音设置](https://orca.dev/docs/settings#voice) | 开始前记录输入目标，识别完成后写回。支持本机、云端及兼容的转写服务。额外的 AI 整理默认关闭，单独征得同意。 | 用户切换简历时，迟到的转写不能进入另一份简历。详见[录音目标](https://github.com/stablyai/orca/blob/deda6bb150bcd5d0e3a1d5f155bb7c3c84b660d6/src/renderer/src/components/dictation/DictationController.tsx#L227-L254)和[识别服务选择](https://github.com/stablyai/orca/blob/deda6bb150bcd5d0e3a1d5f155bb7c3c84b660d6/src/main/speech/stt-session-start.ts#L93-L111)。 |

## 建议的接入位置

- [首页首发](../../src/app/app/dashboard/resumes/DesktopFirstTurn.tsx)和[工作台对话](../../src/components/agent/AgentPanel.tsx)共用 [AgentComposer](../../src/components/agent/AgentComposer.tsx)。麦克风放在发送键旁，点击开始，再点停止，Esc 取消。停止后保留光标和可撤销的文本修改，由用户确认发送。首版先不改表单、简历正文编辑器和两个 Agent 的通信协议。
- 开始时绑定首页草稿，或工作台的简历 ID、会话 ID 和光标位置。用户继续键入时更新插入位置，保留手动内容。切换会话后只允许结果回到来源草稿。原目标已经发送或删除时展示可取回的转写，避免覆盖新草稿。
- 推荐先验证 Windows x64。渲染侧按需申请麦克风权限，独立进程做本地识别，原始音频仅在内存中短暂保留。结束、取消或窗口关闭时释放设备。无权限、模型缺失、识别失败都保留已有输入。可参考 T3 的[采集](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/speech/browserPcmCapture.ts)与[独立识别进程](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/speech/native.ts)。
- 当用户选云端转写时，单独说明声音将发往哪里、是否需要密钥。不要假设登录 Codex 或 Claude Code 就获得了云端语音接口的权限。本地识别完成后，用户主动发送的文字和附件仍按所选 Agent 的设置处理。

## 中文候选和验证方式

先对比 Qwen3-ASR 0.6B 和 SenseVoice Small。[Orca 推荐逻辑](https://github.com/stablyai/orca/blob/deda6bb150bcd5d0e3a1d5f155bb7c3c84b660d6/src/shared/speech/models/speech-model-suggestion.ts#L50-L66)在支持相应语言时会优先考虑前者。T3 Code 记录的两个 Q8 GGUF 文件分别约为 [850 MB](https://github.com/pingdotgg/t3code/blob/c9992461e0b3eed76e9eaf8eaf6427793cede059/apps/server/src/speech/catalog.json#L669-L679) 和 [253 MB](https://github.com/pingdotgg/t3code/blob/c9992461e0b3eed76e9eaf8eaf6427793cede059/apps/server/src/speech/catalog.json#L1189-L1200)。这些数字只是文件大小。正式选择前核对来源和分发条件，用同一批虚构中文经历比较中英文技术名词、时间区间、百分比和数字的误识别，记录冷启动、停止后等待时间和内存占用。

同时覆盖录音时切换简历、停止后立即切换 Agent、断开麦克风、同时打字和取消。两种 Agent 都应只收到用户确认过的同一份文本，原始声音不进入对话历史或简历素材目录。
