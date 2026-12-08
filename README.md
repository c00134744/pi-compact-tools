# pi-compact-tools

Pi draws every tool call as its own padded box: a `read` is four rows, a test run is twenty. This extension shrinks each call to one line and writes that call's own duration at the end of the line.

![pi-compact-tools in a real session](images/screenshot.png)

In that screenshot each `✓` / `✗` line is one tool call with its duration, and `Thinking... 8s` is the row that is thinking right now.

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

`Thinking... 12s` belongs to the row that is thinking; when thinking stops, that row keeps its final number. The number is stored on the assistant message itself, so reopening the session restores each row's own value (only for messages recorded after this extension was installed).

There is no task total under the last reply. open-tui already reports how long the whole turn has been running, so a second counter for the same thing only gives two numbers that can disagree; the timers here stay on the thing that took the time — one call, or one thinking block.

## How

`pi.registerToolRenderer` resolves renderers for every tool, including MCP tools and ones registered later, so this takes over all of them and returns `renderShell: "self"`. That shell is what removes the padded success/failure box behind each call; the renderer itself returns a single-line component that truncates to the viewport width.

Pi still puts one blank line before each tool row. That spacing belongs to the transcript layout, so it stays.

## Cost

This ticks once a second, and only while a thinking block runs:

- No line is drawn for the widget that gives the extension its handle on the transcript: the widget slot holds an empty container, so the area above the editor looks untouched. A host that cannot hand over a transcript (Pi Web passes a terminal-only stub) gets the slot withdrawn in the same turn, so no empty card appears there either.
- Nothing is written when the label text did not change — repeating events inside the same second cost nothing.
- Thinking time comes from the stream's `thinking_start` / `thinking_end` events. The label is written on the newest message component only, never through `ctx.ui.setHiddenThinkingLabel`, which would rewrite every thinking row in the transcript at once. If that component cannot be found (a future Pi layout), the countdown is skipped rather than shown in the wrong place.
- The ticker exists only between `thinking_start` and `thinking_end`, and tool events are not subscribed at all.

## 中文

Pi 默认把每次工具调用画成一个带留白的背景块：读个文件四行，跑个测试二十行。这个扩展把每次调用压成一行，并在这一行末尾写上这次调用花了多久。

上面的截图就是实际效果：每个 `✓` / `✗` 行是一次工具调用及其耗时，`Thinking... 8s` 是正在思考的那一行。

- 折叠状态：状态、工具名、关键参数、耗时，一行。失败时多一行错误首行。
- 按 Pi 的展开键（`app.tools.expand`）看完整参数（12 行内）和输出（200 行内）。
- `Thinking... 12s` 只出现在正在思考的那一条上，停止后保留最终秒数，而且这个秒数存在消息里，重进会话也能按各自的值得回来（仅限装了扩展之后产生的消息）。
- 最后一条回答下面不再有 `已执行 59s` 这类总计时：open-tui 已经在显示整轮的时间，同一个东西两个计数器只会出现两个不同的数字。这里的计时只跟着真正花掉时间的东西走 —— 一次调用，或一次思考。
- 在 pi-web 上什么都不画：那边拿不到可以遍历的对话树（只给一个终端尺寸的代理对象），也不支持改写行内标签，所以这个扩展会把占位的 widget 当场撤回，不会在左下角留下空卡片。

安装：

```bash
pi install git:github.com/wangtianque/pi-compact-tools
```

或者把 `compact-tools.ts`、`turn-timer.ts` 放进 `~/.pi/agent/extensions/`，重启 Pi 或执行 `/reload`。

## Community

Shared in the [LINUX DO](https://linux.do) community (开发调优, tag 开源推广).

## License

MIT
