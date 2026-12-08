/**
 * The adapter contract. An adapter turns one kind of design source into a Faithful spec; it
 * never compares anything. Adding a format is one file that implements this — the verifier,
 * the guards, the CLI and the MCP tools do not change.
 *
 * `sniff` looks at the name and the first bytes and says how sure it is that it can read the
 * source. The registry asks every adapter and takes the most confident, so a `.html` file that
 * is really a Claude Design template goes to the reader that understands it, not to the
 * generic HTML one — by content, never by extension alone.
 */
import type { FaithfulSpec, Screen, Viewport } from '@faithful/spec';

export interface SourceInput {
  /** File path or URL, as given. */
  path: string;
  isUrl: boolean;
  /** First 64KB, for sniffing. Empty for a URL. */
  head: string;
}

export interface Sniff {
  /** e.g. `claude-design/dc@1`. */
  format: string;
  /** 0–1. */
  confidence: number;
}

export interface RenderTarget {
  url?: string;
  html?: string;
  /** Where relative URLs in `html` resolve from. */
  baseDir?: string;
  /** Where root-absolute URLs (`/assets/x.png`) resolve from: the site the design belongs to. */
  siteRoot?: string;
  /** Script to run before the page's own (a runtime shim). */
  initScript?: string;
  /** Wait for this JS expression to be truthy before capturing. */
  readyWhen?: string;
  /** A JS expression evaluated after capture; its JSON value comes back as `probe`. */
  probe?: string;
  /** Bring the page to the state being compared, after it loads (see `parseSteps`). */
  steps?: Step[];
  /** Read only inside the first element this selector matches; boxes are relative to it. */
  scope?: string;
  /** A Playwright storage-state file (cookies, localStorage): a signed-in build. */
  storageState?: string;
}

/**
 * One action that brings a page to the state a design shows, after BackstopJS's scenario
 * steps and Playwright's actions. A prototype that switches screens by `#hash`, a tab that has
 * to be clicked, a panel that appears once data has loaded.
 */
export type Step = { hash: string } | { click: string } | { hover: string } | { wait: string } | { waitMs: number };

export class StepError extends Error {
  override readonly name = 'StepError';
}

/**
 * Parse `#teach/today; click: a[data-tab=plan]; wait: .tc2-tabs; wait: 300` into steps.
 * A bare `#…` is a hash; `wait:` takes a selector or a number of milliseconds (≤ 10 000).
 * Anything else is an error that names the step, never silently skipped: a state that was
 * not reached compares the wrong screen and every finding after it is noise.
 */
export function parseSteps(src: string | undefined): Step[] {
  if (!src?.trim()) return [];
  return src
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x): Step => {
      if (x.startsWith('#')) return { hash: x };
      const m = /^(hash|click|hover|wait)\s*:\s*(.+)$/i.exec(x);
      if (!m) throw new StepError(`bad step "${x}": use #hash, click:<css>, hover:<css> or wait:<css|ms>`);
      const verb = (m[1] as string).toLowerCase();
      const arg = (m[2] as string).trim();
      if (verb === 'hash') return { hash: arg.startsWith('#') ? arg : `#${arg}` };
      if (verb === 'click') return { click: arg };
      if (verb === 'hover') return { hover: arg };
      if (/^\d+$/.test(arg)) {
        const ms = Number(arg);
        if (ms > 10_000) throw new StepError(`wait:${arg} is over 10 seconds; wait for a selector instead`);
        return { waitMs: ms };
      }
      return { wait: arg };
    });
}

/** The steps as one short line, for the report. */
export const describeSteps = (steps: Step[] | undefined, scope?: string): string =>
  [
    ...(steps ?? []).map((s) =>
      'hash' in s
        ? s.hash
        : 'click' in s
          ? `click ${s.click}`
          : 'hover' in s
            ? `hover ${s.hover}`
            : 'wait' in s
              ? `wait ${s.wait}`
              : `wait ${s.waitMs}ms`,
    ),
    ...(scope ? [`in ${scope}`] : []),
  ].join(' › ');

export type Rendered = Screen & { probe?: unknown };

export interface ReadContext {
  viewports: Viewport[];
  /** Render a page and extract its elements. Supplied by @faithful/browser. */
  render(target: RenderTarget, viewport: Viewport, screenId: string): Promise<Rendered>;
  readFile(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  warn(message: string): void;
}

export interface Adapter {
  name: string;
  version: string;
  /** Formats it reads, for `faithful formats`. */
  describes: string;
  sniff(input: SourceInput): Sniff | null;
  read(input: SourceInput, ctx: ReadContext): Promise<FaithfulSpec>;
}

export function pickAdapter(adapters: Adapter[], input: SourceInput): { adapter: Adapter; sniff: Sniff } | null {
  let best: { adapter: Adapter; sniff: Sniff } | null = null;
  for (const a of adapters) {
    let s: Sniff | null = null;
    try {
      s = a.sniff(input);
    } catch {
      s = null; // a reader that cannot even sniff is not the reader for this
    }
    if (s && s.confidence > 0 && (!best || s.confidence > best.sniff.confidence)) best = { adapter: a, sniff: s };
  }
  return best;
}
