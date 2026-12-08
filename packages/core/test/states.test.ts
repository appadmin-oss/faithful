import { describe, expect, it } from 'vitest';
import {
  compareScreens,
  DEFAULT_CONFIG,
  describeSteps,
  isPageFrame,
  parseSteps,
  resolveConfig,
  StepError,
} from '../src/index.js';
import { box, screen, text } from './helpers.js';

describe('parseSteps', () => {
  it('reads a hash, clicks, hovers and waits, in order', () => {
    expect(parseSteps('#teach/today; click: a[data-tab="plan"]; hover:.row; wait: .ready; wait: 300')).toEqual([
      { hash: '#teach/today' },
      { click: 'a[data-tab="plan"]' },
      { hover: '.row' },
      { wait: '.ready' },
      { waitMs: 300 },
    ]);
    expect(parseSteps('hash: home')).toEqual([{ hash: '#home' }]);
    expect(parseSteps(undefined)).toEqual([]);
    expect(parseSteps('  ')).toEqual([]);
  });

  it('refuses a step it does not know instead of skipping it', () => {
    expect(() => parseSteps('#a; tap: .b')).toThrow(StepError);
    expect(() => parseSteps('wait: 60000')).toThrow(/over 10 seconds/);
  });

  it('describes the steps in one line for the report', () => {
    expect(describeSteps(parseSteps('#a; click: .b; wait: 50'), 'main')).toBe('#a › click .b › wait 50ms › in main');
  });
});

describe('match: layout', () => {
  // Sample data in the design, live data in the build: same slots, different words.
  const d = screen([
    text('h', 'Piano 1 · Wednesday', 40, 40, 300, 40, { fontSize: 32 }),
    text('m', 'Wed 9 Dec · 16:00 · Room 2', 40, 90, 240, 20, { fontSize: 14 }),
    box('card', 40, 140, 600, 120),
  ]);
  const b = screen([
    text('h', 'Grade 2 Theory', 40, 40, 230, 40, { fontSize: 32 }),
    text('m', 'Sat 12 Dec · 10:00 · Studio A', 40, 90, 255, 20, { fontSize: 14 }),
    box('card', 40, 140, 600, 120),
  ]);

  it('strict mode reports the different words (the default is unchanged)', () => {
    const r = compareScreens(d, b, DEFAULT_CONFIG);
    expect(r.findings.some((f) => f.kind === 'missing' || f.kind === 'text')).toBe(true);
  });

  it('pairs text by slot and does not compare the words', () => {
    const cfg = resolveConfig({ match: 'layout' });
    const r = compareScreens(d, b, cfg);
    const act = r.findings.filter((f) => f.severity !== 'info');
    expect(act).toEqual([]);
  });

  it('still catches a slot drawn at the wrong size or colour', () => {
    const cfg = resolveConfig({ match: 'layout' });
    const bad = screen([
      text('h', 'Grade 2 Theory', 40, 40, 230, 40, { fontSize: 24, color: '#b03a2e' }),
      text('m', 'Sat 12 Dec · 10:00 · Studio A', 40, 90, 255, 20, { fontSize: 14 }),
      box('card', 40, 140, 600, 120),
    ]);
    const kinds = compareScreens(d, bad, cfg).findings.map((f) => f.kind);
    expect(kinds).toContain('font-size');
    expect(kinds).toContain('color');
  });

  it('still reports a slot the build does not have', () => {
    const cfg = resolveConfig({ match: 'layout' });
    const short = screen([
      text('h', 'Grade 2 Theory', 40, 40, 230, 40, { fontSize: 32 }),
      box('card', 40, 140, 600, 120),
    ]);
    expect(compareScreens(d, short, cfg).findings.some((f) => f.kind === 'missing')).toBe(true);
  });

  it('refuses an unknown match level', () => {
    expect(() => resolveConfig({ match: 'loose' })).toThrow(/strict" or "layout/);
  });
});

describe('a scoped screen', () => {
  it("judges the page's frame against the region read, not the viewport", () => {
    // A content pane 1184px wide beside a 256px menu: its background box is the frame.
    const s = screen([box('pane', 0, 0, 1184, 844), text('h', 'Today', 24, 24, 120, 30)]);
    s.viewport = { width: 1440, height: 900 };
    const frame = s.elements[0];
    if (!frame) throw new Error('fixture');
    expect(isPageFrame(frame, s)).toBe(false);
    s.pageWidth = 1184;
    s.pageHeight = 844;
    expect(isPageFrame(frame, s)).toBe(true);
  });

  it('a short region is its own page: its ground is a frame though the viewport is taller', () => {
    const s = screen([box('ground', 0, 0, 500, 95), text('h', 'Choose your plan', 40, 40, 200, 30)]);
    s.viewport = { width: 800, height: 600 };
    s.pageWidth = 500;
    s.pageHeight = 95;
    const g = s.elements[0];
    if (!g) throw new Error('fixture');
    expect(isPageFrame(g, s)).toBe(true);
  });
});

describe('match: layout pairs at least what strict pairs', () => {
  it('a heading whose words are close but which MOVED is the same heading in both modes', () => {
    // Strict pairs these by their words and reports the move; layout must not lose the pair
    // just because the slot moved — it would then report a heading missing AND one extra.
    const d = screen([text('h', 'Good evening, Adaeze', 32, 26, 276, 39, { fontSize: 32 })]);
    const b = screen([text('h', 'Good evening, Ada', 32, 600, 230, 39, { fontSize: 32 })]);
    const strict = compareScreens(d, b, DEFAULT_CONFIG).findings.map((f) => f.kind);
    const layout = compareScreens(d, b, resolveConfig({ match: 'layout' })).findings.map((f) => f.kind);
    expect(strict).not.toContain('missing');
    expect(layout).not.toContain('missing');
    expect(layout).not.toContain('extra');
    expect(layout).not.toContain('text');
  });

  it('pairs by words even across the page, where a slot that moved that far is not a slot', () => {
    const d = screen([text('h', 'Good evening, Adaeze', 32, 26, 276, 39, { fontSize: 32 })]);
    const b = screen([text('h', 'Good evening, Ada', 900, 700, 230, 39, { fontSize: 32 })]);
    const kinds = compareScreens(d, b, resolveConfig({ match: 'layout' })).findings.map((f) => f.kind);
    expect(kinds).not.toContain('missing');
  });
});

describe('match: layout does not force unrelated slots together', () => {
  // Each pair below was made on a real run (a design's Today against a build's older Home) and
  // then reported as wrong colour, size and weight — findings about a pairing, not a build.
  const cfg = resolveConfig({ match: 'layout' });
  const kinds = (d: ReturnType<typeof screen>, b: ReturnType<typeof screen>) =>
    compareScreens(d, b, cfg).findings.map((f) => f.kind);

  it('a line of text is not the avatar initial beside it', () => {
    const d = screen([text('a', 'Hand-ins 2 of 5', 560, 91, 127, 18, { fontSize: 14 })]);
    const b = screen([text('b', 'AO', 560, 91, 52, 52, { fontSize: 15, fontWeight: 700 })]);
    expect(kinds(d, b).sort()).toEqual(['extra', 'missing']);
  });

  it('a 30px heading is not the 15px meta line under it', () => {
    const d = screen([text('a', 'Piano 1 · Wednesday', 52, 91, 234, 37, { fontSize: 30 })]);
    const b = screen([text('b', '4:00 PM WAT · Piano 1 · 6 students', 52, 95, 498, 20, { fontSize: 15 })]);
    expect(kinds(d, b).sort()).toEqual(['extra', 'missing']);
  });

  it('one type-scale step apart is one slot with a size finding; two steps is two slots', () => {
    const d = screen([text('a', 'Wed 9 Dec · 16:00', 52, 190, 187, 20, { fontSize: 16 })]);
    const oneStep = screen([text('b', 'Sat 12 Dec · 10:00', 52, 190, 200, 20, { fontSize: 20 })]);
    const twoSteps = screen([text('b', 'Scales & sight-reading', 52, 190, 200, 20, { fontSize: 25 })]);
    expect(kinds(d, oneStep)).toContain('font-size');
    expect(kinds(d, oneStep)).not.toContain('missing');
    expect(kinds(d, twoSteps).sort()).toEqual(['extra', 'missing']);
  });

  it('a slot whose words wrap to more lines is still the slot: in layout mode, length is data', () => {
    // Measured on a phone: the design's job row wraps to three lines of sample text, the
    // build's to two of live text. Same place, same type size; only the words differ.
    const d = screen([
      text('a', 'Log Theory Grade 3 · Wed 25 What was covered', 16, 471, 358, 109, { fontSize: 15, lineHeight: 20 }),
    ]);
    const b = screen([text('b', '2 performances to mark', 16, 471, 358, 68, { fontSize: 15, lineHeight: 20 })]);
    expect(kinds(d, b)).not.toContain('missing');
  });

  it('two texts of one size on opposite sides of the page are not one slot', () => {
    const d = screen([text('a', 'This week', 40, 40, 90, 24, { fontSize: 20 })]);
    const b = screen([text('b', 'Earnings', 1100, 700, 90, 24, { fontSize: 20 })]);
    expect(kinds(d, b).sort()).toEqual(['extra', 'missing']);
  });
});
