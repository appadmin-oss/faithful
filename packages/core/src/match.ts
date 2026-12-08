/**
 * Pair design elements with built ones.
 *
 * Text pairs by WHAT IT SAYS first and where it is second, because copy is the most stable
 * identity an element has: a heading that moved is still the heading. Everything else pairs by
 * where it is, what kind it is and how big it is. Pairing is a minimum-cost assignment, so
 * one element can never be claimed twice and an early element cannot steal a later one's
 * match. Text that was split across elements or joined into one is recognised rather than
 * reported as one thing missing and two things extra.
 */
import type { DesignElement, Viewport } from '@faithful/spec';
import { assign } from './assign.js';
import { centre, iou } from './geometry.js';
import { dice, normalizeText } from './text.js';

export interface Pair {
  d: DesignElement;
  b: DesignElement;
  /** 0 (identical) to 1. */
  cost: number;
}

export interface MatchResult {
  pairs: Pair[];
  splits: Array<{ d: DesignElement; parts: DesignElement[] }>;
  merges: Array<{ b: DesignElement; parts: DesignElement[] }>;
  missing: DesignElement[];
  extra: DesignElement[];
}

/** Below this similarity two texts are not the same text, however close they sit. */
export const TEXT_MIN_SIMILARITY = 0.5;
/** Below this similarity, text more than a screen away is not the same text. */
export const LOOSE_FAR_SIMILARITY = 0.8;
/** Above this cost two boxes are not the same box. */
export const BOX_MAX_COST = 0.6;
/** Above this many candidates the O(n³) solver gives way to a greedy pass. */
const SOLVER_LIMIT = 350;
const FORBIDDEN = 1e6;

const hasText = (e: DesignElement): boolean => !!e.text && normalizeText(e.text).length > 0;

function distance(a: DesignElement, b: DesignElement, diag: number): number {
  if (!a.box || !b.box) return 0;
  const p = centre(a.box);
  const q = centre(b.box);
  return Math.min(1, Math.hypot(p.x - q.x, p.y - q.y) / diag);
}

function solve(
  rows: DesignElement[],
  cols: DesignElement[],
  cost: (r: DesignElement, c: DesignElement) => number,
  max: number,
): Array<[number, number, number]> {
  if (!rows.length || !cols.length) return [];
  const m = rows.map((r) =>
    cols.map((c) => {
      const v = cost(r, c);
      return v > max ? FORBIDDEN : v;
    }),
  );
  const out: Array<[number, number, number]> = [];
  if (rows.length * cols.length <= SOLVER_LIMIT * SOLVER_LIMIT) {
    assign(m).forEach((j, i) => {
      const v = j >= 0 ? (m[i]?.[j] ?? FORBIDDEN) : FORBIDDEN;
      if (v < FORBIDDEN) out.push([i, j, v]);
    });
    return out;
  }
  // Greedy fallback for very large pages: cheapest pairs first.
  const all: Array<[number, number, number]> = [];
  for (const [i, row] of m.entries()) {
    for (const [j, v] of row.entries()) if (v < FORBIDDEN) all.push([i, j, v]);
  }
  all.sort((x, y) => x[2] - y[2]);
  const ri = new Set<number>();
  const ci = new Set<number>();
  for (const t of all) {
    if (ri.has(t[0]) || ci.has(t[1])) continue;
    ri.add(t[0]);
    ci.add(t[1]);
    out.push(t);
  }
  return out;
}

function pairUp(
  ds: DesignElement[],
  bs: DesignElement[],
  cost: (r: DesignElement, c: DesignElement) => number,
  max: number,
) {
  const pairs: Pair[] = [];
  const usedD = new Set<number>();
  const usedB = new Set<number>();
  for (const [i, j, v] of solve(ds, bs, cost, max)) {
    pairs.push({ d: ds[i] as DesignElement, b: bs[j] as DesignElement, cost: v });
    usedD.add(i);
    usedB.add(j);
  }
  return { pairs, restD: ds.filter((_, i) => !usedD.has(i)), restB: bs.filter((_, j) => !usedB.has(j)) };
}

/** Find unmatched texts that are made of several unmatched texts on the other side. */
function composites(wholes: DesignElement[], parts: DesignElement[]) {
  const found: Array<{ whole: DesignElement; parts: DesignElement[] }> = [];
  const taken = new Set<DesignElement>();
  for (const w of wholes) {
    const wt = normalizeText(w.text ?? '').toLowerCase();
    if (wt.length < 4) continue;
    const inside = parts.filter((p) => {
      if (taken.has(p)) return false;
      const pt = normalizeText(p.text ?? '').toLowerCase();
      return pt.length >= 2 && pt.length < wt.length && wt.includes(pt);
    });
    const covered = inside.reduce((n, p) => n + normalizeText(p.text ?? '').length, 0);
    if (inside.length >= 2 && covered >= 0.8 * wt.length) {
      for (const p of inside) taken.add(p);
      found.push({ whole: w, parts: inside });
    }
  }
  return found;
}

export interface MatchOptions {
  /**
   * `ignore`: the words are data, not design (sample data in the design, live data in the
   * build). Text that is not identical pairs by place, size and kind instead of by likeness,
   * and split/joined detection is off, because it reads the words.
   */
  copy?: 'compare' | 'ignore';
}

/** Above this cost, in `copy: 'ignore'`, two texts are not the same slot. */
export const SLOT_MAX_COST = 0.7;
/** In `copy: 'ignore'`, two texts whose heights or type sizes differ by more than this ratio
 *  are different slots. One step of a type scale up to 1.333 (ratio 0.75+) is a size FINDING
 *  within one slot; two steps even of 1.2 (0.69) is a different role — a title, not the meta
 *  line under it. */
export const SLOT_MIN_SHAPE = 0.74;

export function matchElements(
  design: DesignElement[],
  build: DesignElement[],
  viewport: Viewport,
  opts: MatchOptions = {},
): MatchResult {
  const ignoreCopy = opts.copy === 'ignore';
  const diag = Math.hypot(viewport.width, viewport.height) || 1;

  // 1. Text, and controls that carry a label: identity is the words. Identical text first —
  //    among copies of one string (a column of "Edit" buttons) position decides.
  const dT = design.filter(hasText);
  const bT = build.filter(hasText);
  const key = (e: DesignElement) => normalizeText(e.text ?? '').toLowerCase();
  const groups = new Map<string, { d: DesignElement[]; b: DesignElement[] }>();
  for (const d of dT) {
    const g = groups.get(key(d)) ?? { d: [], b: [] };
    g.d.push(d);
    groups.set(key(d), g);
  }
  for (const b of bT) groups.get(key(b))?.b.push(b);
  const pairs: Pair[] = [];
  const pairedD = new Set<DesignElement>();
  const pairedB = new Set<DesignElement>();
  for (const g of groups.values()) {
    if (!g.b.length) continue;
    for (const p of pairUp(g.d, g.b, (d, b) => distance(d, b, diag), 1).pairs) {
      pairs.push(p);
      pairedD.add(p.d);
      pairedB.add(p.b);
    }
  }
  let restD = dT.filter((d) => !pairedD.has(d));
  let restB = bT.filter((b) => !pairedB.has(b));

  // 2. Split and joined text, BEFORE fuzzy pairing — otherwise one half of a split heading
  //    pairs with the whole as a "wrong copy" and the other half reads as extra.
  const splits = (ignoreCopy ? [] : composites(restD, restB)).map((c) => ({ d: c.whole, parts: c.parts }));
  const splitParts = new Set(splits.flatMap((s) => s.parts));
  const splitWholes = new Set(splits.map((s) => s.d));
  restD = restD.filter((d) => !splitWholes.has(d));
  restB = restB.filter((b) => !splitParts.has(b));
  const merges = (ignoreCopy ? [] : composites(restB, restD)).map((c) => ({ b: c.whole, parts: c.parts }));
  const mergeParts = new Set(merges.flatMap((m) => m.parts));
  const mergeWholes = new Set(merges.map((m) => m.b));
  restD = restD.filter((d) => !mergeParts.has(d));
  restB = restB.filter((b) => !mergeWholes.has(b));

  // 3. Changed copy: similar words, near enough.
  const textCost = (d: DesignElement, b: DesignElement) => {
    const s = dice(d.text ?? '', b.text ?? '');
    if (s < TEXT_MIN_SIMILARITY) return FORBIDDEN;
    const far = distance(d, b, diag);
    /* Distance is capped at one screen diagonal, so a LOOSE likeness a whole page away cost
       barely more than one beside it: a removed photo caption, "Photo — crash programme class",
       was paired with a footer link reading "Crash Programme" five screens below and reported
       as wrong copy, wrong size and wrong colour on a link that was right. A loose match more
       than a screen away is two different texts; a close one (a moved section) still pairs. */
    if (far >= 1 && s < LOOSE_FAR_SIMILARITY) return FORBIDDEN;
    return 1 - s + 0.3 * far;
  };
  /* Layout mode: a slot is a slot whatever it says. "Piano 1 · Wednesday" in the design and
     "Grade 2 Theory" in the build are the same heading if they sit in the same place at the
     same size; what they say is the data. Distance dominates, so a column of rows pairs row
     by row rather than by length of text. */
  /* A slot is the same slot only when it is the same SHAPE of thing in about the same PLACE.
     Each refusal below was a pair a real run made — a 14px line with the 52px avatar initial
     beside it, a 30px heading with the 15px meta line under it, two same-size labels on
     opposite sides of the page — and then reported as wrong size, colour and weight: findings
     about the pairing, not about the build. Unpaired, they read as what they are: a slot the
     build lacks and one it added. */
  const slotCost = (d: DesignElement, b: DesignElement) => {
    if (!d.box || !b.box) return FORBIDDEN;
    const near = distance(d, b, diag) * 6;
    if (near >= 1) return FORBIDDEN; // more than a sixth of the screen away
    const hd = d.box.h;
    const hb = b.box.h;
    const hSim = Math.max(hd, hb) > 0 ? Math.min(hd, hb) / Math.max(hd, hb) : 1;
    const fd = d.style?.fontSize ?? 0;
    const fb = b.style?.fontSize ?? 0;
    const fSim = Math.max(fd, fb) > 0 ? Math.min(fd, fb) / Math.max(fd, fb) : 1;
    /* Height is the WORDS' doing when both fill one column and either wraps: a job row of
       three lines of sample text and one of two lines of live text are one slot (measured on
       a phone). Width must agree for that, which is what keeps a 14px line away from the
       52px avatar initial beside it. */
    const lines = (e: DesignElement, h: number) => h / (e.style?.lineHeight || (e.style?.fontSize ?? 16) * 1.3);
    const wd = d.box.w;
    const wb = b.box.w;
    const wSim = Math.max(wd, wb) > 0 ? Math.min(wd, wb) / Math.max(wd, wb) : 1;
    const wraps = wSim >= 0.9 && Math.max(lines(d, hd), lines(b, hb)) >= 1.8;
    if ((!wraps && hSim < SLOT_MIN_SHAPE) || fSim < SLOT_MIN_SHAPE) return FORBIDDEN;
    return 0.6 * near + 0.15 * (1 - hSim) + 0.15 * (1 - fSim) + 0.1 * (d.kind === b.kind ? 0 : 1);
  };
  /* Layout mode pairs at least what strict pairs: similar words first, anywhere on the page
     (the words are simply not reported), then what is left by slot. */
  const byWords = pairUp(restD, restB, textCost, 1.3);
  const t = ignoreCopy ? pairUp(byWords.restD, byWords.restB, slotCost, SLOT_MAX_COST) : byWords;
  if (ignoreCopy) pairs.push(...byWords.pairs);
  pairs.push(...t.pairs);
  const textMissing = t.restD;
  const textExtra = t.restB;

  // 4. Everything without words: by place, kind and size. Unlabelled text leftovers do not
  //    take part — a sentence that changed is a text finding, not a box.
  const dB = design.filter((e) => !hasText(e) && e.box);
  const bB = build.filter((e) => !hasText(e) && e.box);
  const boxCost = (d: DesignElement, b: DesignElement) => {
    if (!d.box || !b.box) return FORBIDDEN;
    const ad = d.box.w * d.box.h;
    const ab = b.box.w * b.box.h;
    const sizeSim = Math.max(ad, ab) > 0 ? Math.min(ad, ab) / Math.max(ad, ab) : 1;
    /* A tie-break, never a reason: two boxes nested with the same geometry (a wrapper and the
       section inside it) cost the same against either build box, so the pairing fell to array
       order and could cross — the wrapper's fill reported as the section's and the section's
       radius as the wrapper's, two errors on a correct build, appearing and vanishing between
       runs. Sharing a fill and a radius settles the tie; it is too small to beat geometry. */
    const same = (x?: string | number, y?: string | number) => (x ?? '') === (y ?? '');
    const look =
      (same(d.style?.background, b.style?.background) ? 0 : 0.006) +
      (same(d.style?.radius, b.style?.radius) ? 0 : 0.004);
    return (
      0.4 * (1 - iou(d.box, b.box)) +
      0.25 * (d.kind === b.kind ? 0 : 1) +
      0.2 * Math.min(1, distance(d, b, diag) * 4) +
      0.15 * (1 - sizeSim) +
      look
    );
  };
  const x = pairUp(dB, bB, boxCost, BOX_MAX_COST);

  return {
    pairs: [...pairs, ...x.pairs],
    splits,
    merges,
    missing: [...textMissing, ...x.restD],
    // Extra boxes are not reported: a build adds wrappers a design never draws. Extra text,
    // images and controls are.
    extra: [...textExtra, ...x.restB.filter((b) => b.kind !== 'box')],
  };
}
