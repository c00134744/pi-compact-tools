# pi-compact-tools

Pi draws every tool call as its own padded box: a `read` is four rows, a test run is twenty. This extension shrinks each call to one line and puts the task's elapsed time under the last reply.

![pi-compact-tools in a real session](images/screenshot.png)

In that screenshot each `✓` / `✗` line is one tool call, `Thinking... 8s` is the row that is thinking right now, and `已执行 56s` is the task timer.

## Install

```bash
pi install git:github.com/wangtianque/pi-compact-tools
```

Or drop `compact-tools.ts` and `turn-timer.ts` into `~/.pi/agent/extensions/` and restart Pi (or run `/reload`).

To remove it, delete the files or `pi remove pi-compact-tools`. Nothing else in Pi is patched.

## What you see

Collapsed, a call is one line: a status mark, the tool name, the first meaningful argument, and how long it took.

```
✓ read src/app.ts 420ms
✓ powershell npm test -- --watch=false 2.1s
✗ read missing.txt 80ms
```

A failed call adds one line with the first line of the error. Everything else stays hidden until you press the expand key (`app.tools.expand`): then you get the arguments (up to 12 lines) and the output (up to 200 lines, with a `… (N more lines)` tail).

`Thinking... 12s` belongs to the row that is thinking; when thinking stops, that row keeps its final number. The number is stored on the assistant message itself, so reopening the session restores each row's own value (only for messages recorded after this extension was installed). `已执行 59s` sits under the last reply and counts the whole task — one user request, from the moment the agent starts until Pi settles, so retries and compaction stay inside it. Both stop when the run ends.

## How

`pi.registerToolRenderer` resolves renderers for every tool, including MCP tools and ones registered later, so this takes over all of them and returns `renderShell: "self"`. That shell is what removes the padded success/failure box behind each call; the renderer itself returns a single-line component that truncates to the viewport width.

Pi still puts one blank line before each tool row. That spacing belongs to the transcript layout, so it stays.

## Cost

This ticks once a second in a live transcript, so it avoids the obvious waste:

- The status component is created once per session; a tick only replaces its text and asks for a render. Pi never rebuilds the widget tree.
- Nothing is written when the rendered text did not change — repeating events inside the same second cost nothing.
- Thinking time comes from the stream's `thinking_start` / `thinking_end` events. The label is written on the newest message component only, never through `ctx.ui.setHiddenThinkingLabel`, which would rewrite every thinking row in the transcript at once. If that component cannot be found (a future Pi layout), the countdown is skipped rather than shown in the wrong place.
- The ticker only exists while a task runs, and tool events are not subscribed at all.

## 中文

Pi 默认把每次工具调用画成一个带留白的背景块：读个文件四行，跑个测试二十行。这个扩展把每次调用压成一行，并在最后一条回答下面显示当前任务已执行的时间。

上面的截图就是实际效果：每个 `✓` / `✗` 行是一次工具调用，`Thinking... 8s` 是正在思考的那一行，`已执行 56s` 是任务计时。

- 折叠状态：状态、工具名、关键参数、耗时，一行。失败时多一行错误首行。
- 按 Pi 的展开键（`app.tools.expand`）看完整参数（12 行内）和输出（200 行内）。
- `Thinking... 12s` 只出现在正在思考的那一条上，停止后保留最终秒数，而且这个秒数存在消息里，重进会话也能按各自的值得回来（仅限装了扩展之后产生的消息）；`已执行 59s` 在最后一条回答下面，按"一次提问到 Pi 完全结束"计时。

安装：

```bash
pi install git:github.com/wangtianque/pi-compact-tools
```

或者把 `compact-tools.ts`、`turn-timer.ts` 放进 `~/.pi/agent/extensions/`，重启 Pi 或执行 `/reload`。

## Community

Shared in the [LINUX DO](https://linux.do) community (开发调优, tag 开源推广).

## License

MIT
