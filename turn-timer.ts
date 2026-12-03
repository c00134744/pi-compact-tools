/**
 * Task and thinking timers.
 *
 * - One line under the last reply counts the task:
 *
 *     已执行 59s
 *
 * - The hidden thinking row counts its own elapsed time and keeps the final
 *   value:
 *
 *     Thinking... 12s
 *
 *   Only the newest assistant row is touched while a run is live, so earlier
 *   rows never all show the same number.
 *
 * - Thinking time is stored on the assistant message itself (`thinkingMs`), so
 *   reopening a session restores each row's own number instead of losing it.
 *
 * "Task" is one user request: `agent_start` until `agent_settled`, so retries,
 * compaction and queued follow-ups stay inside the same timing. Thinking time
 * comes from the assistant stream's `thinking_start` / `thinking_end` events.
 *
 * Cost model — this ticks once per second in a live transcript:
 *
 * - Only five events are handled; tool events are ignored entirely.
 * - The status component is created once per session; a tick only replaces its
 *   text and requests a render, so Pi never rebuilds the widget tree.
 * - Nothing is written when the rendered text did not change.
 * - The thinking label is written only while a thinking span runs (and once when
 *   it ends). It goes through the newest message component, never through
 *   `ctx.ui.setHiddenThinkingLabel`, which would rewrite every row at once.
 * - Restoring history happens once per session, on a short bounded retry while
 *   Pi builds the transcript, and only writes rows that carry a stored value.
 * - Handlers are synchronous and return early: `message_update` fires once per
 *   streamed token and only two of its types touch state.
 * - The 1s ticker exists only while a task runs and is cleared when it settles.
 */
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Text, type TUI } from '@earendil-works/pi-tui';

const WIDGET_KEY = 'pi-turn-timer';
const TICK_MS = 1000;
/** Pi's default label for hidden thinking rows. */
const THINKING_LABEL = 'Thinking...';
const MAX_TREE_DEPTH = 12;
/** Assistant messages carry their own thinking time under this field. */
const THINKING_FIELD = 'thinkingMs';
/** Bounded retry while Pi assembles the transcript after a session loads. */
const RESTORE_ATTEMPTS = 12;
const RESTORE_DELAY_MS = 400;

interface ThinkingRow {
  setHiddenThinkingLabel(label: string | undefined): void;
  lastMessage?: { [THINKING_FIELD]?: number };
}

/** Stored thinking time per assistant message, in session order. */
function readStoredThinking(ctx: ExtensionContext): number[] {
  const stored: number[] = [];
  try {
    for (const entry of ctx.sessionManager.getEntries()) {
      const record = entry as {
        type?: string;
        message?: { role?: string; [THINKING_FIELD]?: number };
      };
      if (record.type !== 'message' || record.message?.role !== 'assistant') continue;
      const ms = record.message[THINKING_FIELD];
      stored.push(typeof ms === 'number' && ms > 0 ? ms : 0);
    }
  } catch {
    return [];
  }
  return stored;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${rest}s`;
  if (minutes < 60) return `${minutes}m${String(rest).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

/**
 * Newest assistant message component in the tree. Walking from the end finds the
 * streaming (or just finished) row first and usually stops after a few nodes.
 */
function findNewestThinkingRow(node: unknown, depth = 0): ThinkingRow | undefined {
  if (!node || depth > MAX_TREE_DEPTH) return undefined;
  try {
    const candidate = node as ThinkingRow & { children?: unknown };
    if (typeof candidate.setHiddenThinkingLabel === 'function') return candidate;
    const children = candidate.children;
    if (!Array.isArray(children)) return undefined;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const found = findNewestThinkingRow(children[index], depth + 1);
      if (found) return found;
    }
  } catch {
    // A component tree we cannot read is not worth failing the session over.
  }
  return undefined;
}

/** Every assistant message component, in transcript order. */
function collectThinkingRows(node: unknown, out: ThinkingRow[], depth = 0): void {
  if (!node || depth > MAX_TREE_DEPTH) return;
  try {
    const candidate = node as ThinkingRow & { children?: unknown };
    if (typeof candidate.setHiddenThinkingLabel === 'function') {
      out.push(candidate);
      return;
    }
    const children = candidate.children;
    if (!Array.isArray(children)) return;
    for (const child of children) collectThinkingRows(child, out, depth + 1);
  } catch {
    // Same as above: a layout we cannot read simply loses the restore.
  }
}

export default function (pi: ExtensionAPI) {
  let ctxRef: ExtensionContext | undefined;
  /** Start of the current task, undefined until the first run begins. */
  let startedAt: number | undefined;
  /** Start of the thinking span in progress, if any. */
  let thinkingStartedAt: number | undefined;
  /** Thinking time of the assistant message currently streaming. */
  let messageThinkingMs = 0;
  /** True once Pi will not continue automatically, so the next run starts a new task. */
  let settled = true;
  /** Frozen duration of the finished task, so the summary stops counting. */
  let taskElapsedMs = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  /** Widget component, reused for the whole session instead of being rebuilt per tick. */
  let line: Text | undefined;
  let widgetTui: TUI | undefined;
  /** Last line handed to the component, so unchanged ticks stay free. */
  let rendered = '';
  /** The assistant row whose thinking label we own, and the last label written. */
  let activeRow: ThinkingRow | undefined;
  let activeLabel = '';
  /** History restore state. */
  let restored = false;
  let restoreAttempts = 0;

  const stopTicker = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  /** Create the widget component once; it is what gives us the component tree. */
  const ensureWidget = (ctx: ExtensionContext): void => {
    if (line !== undefined) return;
    ctx.ui.setWidget(WIDGET_KEY, (tui) => {
      widgetTui = tui;
      line = new Text('', 1, 0);
      return line;
    });
  };

  const writeTaskLine = (ctx: ExtensionContext, text: string): void => {
    ensureWidget(ctx);
    if (line === undefined) return;
    if (text === rendered) return;
    rendered = text;
    line.setText(text);
    widgetTui?.requestRender();
  };

  /** Write the countdown on the newest assistant row only. */
  const writeThinkingLabel = (text: string): void => {
    if (widgetTui === undefined) return;
    const row = findNewestThinkingRow(widgetTui);
    if (row === undefined) return;
    if (row !== activeRow) {
      activeRow = row;
      activeLabel = '';
    }
    if (text === activeLabel) return;
    activeLabel = text;
    try {
      row.setHiddenThinkingLabel(text);
    } catch {
      activeRow = undefined;
      activeLabel = '';
    }
  };

  /** Put each stored thinking duration back on its own row after a session loads. */
  const restoreHistory = (): void => {
    if (restored || widgetTui === undefined) return;
    const rows: ThinkingRow[] = [];
    collectThinkingRows(widgetTui, rows);
    if (rows.length === 0) return;
    // Rows rebuilt from the session already carry the field; after `/reload` the
    // components are reused, so fall back to the session entries in that case.
    const fromSession = ctxRef === undefined ? [] : readStoredThinking(ctxRef);
    const aligned = fromSession.length === rows.length ? fromSession : [];
    rows.forEach((row, index) => {
      const onRow = row.lastMessage?.[THINKING_FIELD];
      const ms = typeof onRow === 'number' ? onRow : aligned[index];
      if (typeof ms !== 'number' || ms <= 0) return;
      try {
        row.setHiddenThinkingLabel(`${THINKING_LABEL} ${formatElapsed(ms)}`);
      } catch {
        // Ignore a single row that refuses the label.
      }
    });
    restored = true;
  };

  const scheduleRestore = (): void => {
    if (restored) return;
    restoreAttempts = 1;
    const attempt = (): void => {
      restoreHistory();
      if (restored || restoreAttempts >= RESTORE_ATTEMPTS) return;
      restoreAttempts += 1;
      setTimeout(attempt, RESTORE_DELAY_MS).unref?.();
    };
    setTimeout(attempt, RESTORE_DELAY_MS).unref?.();
  };

  const paint = (running: boolean): void => {
    const ctx = ctxRef;
    if (!ctx?.hasUI || startedAt === undefined) return;
    const now = Date.now();
    writeTaskLine(
      ctx,
      ctx.ui.theme.fg('dim', `已执行 ${formatElapsed(running ? now - startedAt : taskElapsedMs)}`),
    );

    // The row that is currently thinking carries its live countdown.
    if (thinkingStartedAt !== undefined) {
      writeThinkingLabel(`${THINKING_LABEL} ${formatElapsed(now - thinkingStartedAt)}`);
    }
  };

  const startTicker = (): void => {
    stopTicker();
    timer = setInterval(() => paint(true), TICK_MS);
    (timer as { unref?: () => void }).unref?.();
  };

  /** Close the thinking span in progress and account for it. */
  const closeThinkingSpan = (): number | undefined => {
    if (thinkingStartedAt === undefined) return undefined;
    const span = Date.now() - thinkingStartedAt;
    thinkingStartedAt = undefined;
    messageThinkingMs += span;
    return span;
  };

  pi.on('session_start', (_event, ctx) => {
    ctxRef = ctx;
    startedAt = undefined;
    settled = true;
    thinkingStartedAt = undefined;
    messageThinkingMs = 0;
    rendered = '';
    activeRow = undefined;
    activeLabel = '';
    line = undefined;
    widgetTui = undefined;
    restored = false;
    restoreAttempts = 0;
    stopTicker();
    if (!ctx.hasUI) return;
    ctx.ui.setWidget(WIDGET_KEY, undefined);
    // Grab the component tree now so stored thinking times can be restored.
    ensureWidget(ctx);
    scheduleRestore();
  });

  pi.on('agent_start', (_event, ctx) => {
    ctxRef = ctx;
    if (settled) {
      // A new task: reset the counters.
      startedAt = Date.now();
      thinkingStartedAt = undefined;
      messageThinkingMs = 0;
      taskElapsedMs = 0;
      settled = false;
      rendered = '';
    }
    paint(true);
    startTicker();
  });

  pi.on('message_start', (event) => {
    const message = (event as { message?: { role?: string } }).message;
    if (message?.role === 'assistant') messageThinkingMs = 0;
  });

  pi.on('message_update', (event, ctx) => {
    // Fires once per streamed token: read one field and leave for everything else.
    const type = (event as { assistantMessageEvent?: { type?: string } }).assistantMessageEvent?.type;
    if (type === 'thinking_start') {
      if (thinkingStartedAt !== undefined) return;
      thinkingStartedAt = Date.now();
      ctxRef = ctx;
      paint(true);
      return;
    }
    if (type === 'thinking_end') {
      if (thinkingStartedAt === undefined) return;
      ctxRef = ctx;
      const span = closeThinkingSpan();
      if (span !== undefined) writeThinkingLabel(`${THINKING_LABEL} ${formatElapsed(span)}`);
    }
  });

  pi.on('message_end', (event) => {
    const message = (event as { message?: { role?: string } }).message;
    if (message?.role !== 'assistant') return;
    const thinkingMs = Math.round(messageThinkingMs);
    messageThinkingMs = 0;
    if (thinkingMs <= 0) return;
    // Stored on the message itself, so reopening the session restores the row.
    return {
      message: { ...(message as object), [THINKING_FIELD]: thinkingMs },
    } as { message: typeof message };
  });

  pi.on('agent_settled', (event, ctx) => {
    if (settled) return;
    ctxRef = ctx;
    const span = closeThinkingSpan();
    if (span !== undefined) writeThinkingLabel(`${THINKING_LABEL} ${formatElapsed(span)}`);
    taskElapsedMs = startedAt !== undefined ? Date.now() - startedAt : 0;
    settled = true;
    stopTicker();
    paint(false);
  });

  pi.on('session_shutdown', () => {
    stopTicker();
    line = undefined;
    widgetTui = undefined;
    activeRow = undefined;
    activeLabel = '';
  });
}
