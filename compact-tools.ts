/**
 * Compact tool calls.
 *
 * Every tool call collapses to a single line: status icon, tool name, a short
 * argument summary and the duration. Output is only shown when the row is
 * expanded (`app.tools.expand`), so a long transcript stays scannable.
 *
 * Registered through `pi.registerToolRenderer`, which resolves renderers for
 * every tool — built-in, MCP and custom — including tools that are not
 * registered yet, so nothing falls back to the tall default box.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Container, Text, truncateToWidth, type Component } from '@earendil-works/pi-tui';

/** Argument fields that best describe a call, in priority order. */
const PRIMARY_ARG_KEYS = [
  'command',
  'file_path',
  'path',
  'pattern',
  'query',
  'url',
  'code',
  'task',
  'name',
  'prompt',
  'input',
];

const SUMMARY_MAX_CHARS = 160;
const EXPANDED_ARGS_MAX_LINES = 12;
const EXPANDED_OUTPUT_MAX_LINES = 200;

interface ThemeLike {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/** Single-line component: never wraps, always truncates to the viewport width. */
class OneLine implements Component {
  private value: string;

  constructor(value = '') {
    this.value = value;
  }

  setText(value: string): void {
    this.value = value;
  }

  render(width: number): readonly string[] {
    return [truncateToWidth(this.value, Math.max(1, width))];
  }

  invalidate(): void {}
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value;
}

/** First non-empty line of a possibly multi-line value, marked as truncated. */
function headLine(value: string): string {
  const lines = value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) return '';
  const first = singleLine(lines[0] ?? '');
  return lines.length > 1 ? `${first} …` : first;
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** One-line description of what a call is doing, from its arguments. */
function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== 'object') return '';
  const record = args as Record<string, unknown>;
  for (const key of PRIMARY_ARG_KEYS) {
    const value = pickString(record[key]);
    if (value) return headLine(value);
  }
  for (const value of Object.values(record)) {
    const text = pickString(value);
    if (text) return headLine(text);
  }
  return '';
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m${seconds}s`;
}

/** Text blocks of a tool result, with a marker for attached images. */
function resultText(result: any): string {
  const content = Array.isArray(result?.content) ? result.content : [];
  const texts: string[] = [];
  let images = 0;
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
    else if (block?.type === 'image') images += 1;
  }
  const text = texts.join('\n');
  if (images === 0) return text;
  return `${text ? `${text}\n` : ''}[${images} image${images === 1 ? '' : 's'}]`;
}

function clip(text: string, max: number): string[] {
  const lines = text.split('\n');
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max), `… (${lines.length - max} more lines)`];
}

function formatArgs(args: unknown, theme: ThemeLike): string {
  let body: string;
  try {
    body = JSON.stringify(args, null, 2) ?? String(args);
  } catch {
    body = String(args);
  }
  return clip(body, EXPANDED_ARGS_MAX_LINES)
    .map((line) => `  ${theme.fg('muted', line)}`)
    .join('\n');
}

function formatOutput(text: string, theme: ThemeLike): string {
  if (!text) return '';
  return clip(text, EXPANDED_OUTPUT_MAX_LINES)
    .map((line) => `  ${theme.fg('toolOutput', line)}`)
    .join('\n');
}

function statusIcon(theme: ThemeLike, context: any): string {
  if (context.isError) return theme.fg('error', '✗');
  if (context.isPartial) return theme.fg('warning', '…');
  return theme.fg('success', '✓');
}

function callLine(toolName: string, args: unknown, theme: ThemeLike, context: any): string {
  let line = `${statusIcon(theme, context)} ${theme.fg('toolTitle', theme.bold(toolName))}`;
  const summary = summarizeArgs(args);
  if (summary) line += ` ${theme.fg('dim', shorten(summary, SUMMARY_MAX_CHARS))}`;
  if (typeof context.durationMs === 'number') {
    line += ` ${theme.fg('muted', formatDuration(context.durationMs))}`;
  }
  return line;
}

export default function (pi: ExtensionAPI) {
  pi.registerToolRenderer((toolName) => ({
    renderShell: 'self',
    renderCall(args: any, theme: any, context: any) {
      const palette = theme as ThemeLike;
      const line = callLine(toolName, args, palette, context);

      if (context.expanded) {
        const component =
          context.lastComponent instanceof Text ? context.lastComponent : new Text('', 0, 0);
        component.setText(`${line}\n${formatArgs(args, palette)}`);
        return component;
      }
      const row = context.lastComponent instanceof OneLine ? context.lastComponent : new OneLine();
      row.setText(line);
      return row;
    },
    renderResult(result: any, options: any, theme: any, context: any): Component {
      const palette = theme as ThemeLike;
      const text = resultText(result);

      if (options.expanded) {
        const component =
          context.lastComponent instanceof Text ? context.lastComponent : new Text('', 0, 0);
        component.setText(formatOutput(text, palette));
        return component;
      }

      if (!options.isPartial && result?.isError) {
        const row = context.lastComponent instanceof OneLine ? context.lastComponent : new OneLine();
        const first = singleLine(text) || 'tool call failed';
        row.setText(`  ${palette.fg('error', shorten(first, SUMMARY_MAX_CHARS))}`);
        return row;
      }

      // Successful and in-flight results stay hidden: the call line carries the status.
      const empty = context.lastComponent instanceof Container ? context.lastComponent : new Container();
      if (empty.children.length > 0) empty.clear();
      return empty;
    },
  }));
}
