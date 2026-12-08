import { compareScreens, DEFAULT_CONFIG } from '@faithful/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Renderer } from '../src/index.js';

let r: Renderer;
beforeAll(async () => {
  r = await Renderer.launch();
}, 60_000);
afterAll(async () => {
  await r?.close();
});

const vp = { width: 800, height: 600 };
const page = (body: string, css = '') =>
  `<!doctype html><html><head><style>body{margin:0;font:16px/24px sans-serif;color:#10292c}${css}</style></head><body>${body}</body></html>`;

describe('capture', () => {
  it('reads text as blocks, with the box of the glyphs', async () => {
    const s = await r.capture(
      { html: page('<h1 style="margin:0;font-size:32px;line-height:40px">Save <b>now</b></h1><p>Second</p>') },
      vp,
      's',
    );
    const texts = s.elements.filter((e) => e.kind === 'text');
    expect(texts.map((t) => t.text)).toEqual(['Save now', 'Second']);
    const h = texts[0];
    expect(h?.box?.w).toBeLessThan(400); // the words, not the 800px block
    expect(h?.style?.fontSize).toBe(32);
    expect(h?.style?.fontWeight).toBe(700);
    expect(h?.style?.lineHeight).toBe(40);
  });

  it('reads only the words a reader is shown, not those of a hidden child', async () => {
    const s = await r.capture(
      {
        html: page(
          '<p>Progress saved<span hidden> · Start over</span><span style="display:none"> (draft)</span><span style="visibility:hidden"> x</span></p>',
        ),
      },
      vp,
      's',
    );
    expect(s.elements.filter((e) => e.kind === 'text').map((t) => t.text)).toEqual(['Progress saved']);
  });

  it('reads a control once, by its label, and marks it interactive', async () => {
    const s = await r.capture(
      {
        html: page(
          '<button style="padding:12px 20px;border:0;background:#237b22;color:#fff;border-radius:999px">Vote <span>now</span></button><a href="#x" aria-label="Close"><svg width="16" height="16"></svg></a>',
        ),
      },
      vp,
      's',
    );
    const c = s.elements.filter((e) => e.kind === 'control');
    expect(c.map((x) => x.text)).toEqual(['Vote now', 'Close']);
    expect(c.every((x) => x.interactive)).toBe(true);
    expect(c[0]?.style?.background).toBe('rgb(35, 123, 34)');
    expect(s.elements.filter((e) => e.kind === 'text')).toEqual([]);
  });

  it('reads painted surfaces as boxes and skips invisible things', async () => {
    const s = await r.capture(
      {
        html: page(
          '<div class="card" style="width:200px;height:100px;background:#fff;border:1px solid #ddd;border-radius:12px"></div><div style="opacity:0"><p>ghost</p></div><p hidden>hidden</p><div style="visibility:hidden">vis</div>',
        ),
      },
      vp,
      's',
    );
    const box = s.elements.find((e) => e.kind === 'box');
    expect(box?.style).toMatchObject({ background: 'rgb(255, 255, 255)', borderWidth: 1, radius: 12 });
    expect(s.elements.some((e) => e.text === 'ghost' || e.text === 'hidden' || e.text === 'vis')).toBe(false);
  });

  it('names elements by a short CSS path that finds exactly one element', async () => {
    const s = await r.capture(
      { html: page('<ul class="list"><li>One</li><li>Two</li></ul><p id="lede">Lede</p>') },
      vp,
      's',
    );
    const ids = s.elements.map((e) => e.id);
    expect(ids).toContain('#lede');
    expect(ids.some((i) => i.includes('li:nth-of-type(2)'))).toBe(true);
  });

  it('reports a design font that did not load as the face actually drawn', async () => {
    const html = page(
      '<p style="font-family:\'Faithful Missing Face\', serif">Fallback</p>',
      "@font-face{font-family:'Faithful Missing Face';src:url(data:font/woff2;base64,AAAA) format('woff2')}",
    );
    const s = await r.capture({ html }, vp, 's');
    const p = s.elements.find((e) => e.text === 'Fallback');
    expect(p?.style?.renderedFont).toBeDefined();
    expect(p?.style?.renderedFont?.toLowerCase()).not.toContain('faithful missing face');
    const res = compareScreens(s, s, DEFAULT_CONFIG);
    expect(res.findings.some((f) => f.kind === 'font-family' && f.detail.includes('did not load'))).toBe(true);
  });

  it('a page compared with itself passes with 100', async () => {
    const html = page(
      '<header style="height:64px;background:#fbfbfa"><h1 style="margin:0">Title</h1></header><main><p>Body copy</p><button>Go</button></main>',
      'button{min-height:44px}',
    );
    const a = await r.capture({ html }, vp, 'a');
    const b = await r.capture({ html }, vp, 'b');
    const res = compareScreens(a, b, DEFAULT_CONFIG);
    expect(res.findings.filter((f) => f.kind !== 'target')).toEqual([]);
    expect(res.score).toBe(100);
  });

  it('finds a changed colour, a moved button and changed copy between two real renders', async () => {
    const d = page(
      '<h1 style="margin:16px;color:#10292c">Pick your plan</h1><p style="margin:16px">Cancel any time</p><button style="margin:16px;padding:12px 24px">Start trial</button>',
    );
    const b = page(
      '<h1 style="margin:16px;color:#2f6f3a">Pick your plan</h1><p style="margin:16px">Cancel anytime</p><button style="margin:16px 16px 16px 120px;padding:12px 24px">Start trial</button>',
    );
    const res = compareScreens(
      await r.capture({ html: d }, vp, 'd'),
      await r.capture({ html: b }, vp, 'b'),
      DEFAULT_CONFIG,
    );
    const kinds = res.findings.map((f) => f.kind).sort();
    expect(kinds).toEqual(['color', 'position', 'text']);
  });
});

describe('capture: the style text is drawn in', () => {
  it('reads the colour, size and weight of what draws the glyphs, not of the block around them', async () => {
    // Found in a real build: a meta line whose words all sat in an accent span read as the
    // paragraph's muted grey, so a wrong colour on screen compared as right.
    const s = await r.capture(
      {
        html: page(
          '<p style="color:#777;font-size:14px;margin:0"><span style="color:#e2650f;font-weight:700;font-size:16px">Tue 8 Dec · 4:00 PM</span></p>',
        ),
      },
      vp,
      's',
    );
    const t = s.elements.find((e) => e.kind === 'text' && e.text === 'Tue 8 Dec · 4:00 PM');
    expect(t?.style?.color).toBe('rgb(226, 101, 15)');
    expect(t?.style?.fontWeight).toBe(700);
    expect(t?.style?.fontSize).toBe(16);
  });

  it('keeps the block style when most of the words are its own', async () => {
    const s = await r.capture(
      {
        html: page(
          '<p style="color:#777;margin:0">Due on <b style="color:#000">Friday</b> before the class starts</p>',
        ),
      },
      vp,
      's',
    );
    const t = s.elements.find((e) => e.kind === 'text' && /Due on/.test(e.text ?? ''));
    expect(t?.style?.color).toBe('rgb(119, 119, 119)');
  });
});

describe('capture: states and regions', () => {
  // A one-page prototype: the screen shown depends on the hash, like a design that holds
  // every screen behind a view switcher.
  const spa = page(
    `<aside style="position:fixed;left:0;top:0;width:200px;height:600px;background:#eee">Menu</aside>
     <main id="main" style="margin-left:240px;padding-top:30px"></main>
     <script>
       const draw = () => { document.getElementById('main').innerHTML = location.hash === '#b'
         ? '<h1 style="margin:0">Screen B</h1><button id="more">More</button>'
         : '<h1 style="margin:0">Screen A</h1>'; };
       addEventListener('hashchange', draw); draw();
       document.addEventListener('click', (e) => { if (e.target.id === 'more')
         document.getElementById('main').insertAdjacentHTML('beforeend', '<p class="late">Opened</p>'); });
     </script>`,
  );

  it('reaches the screen named by the steps before reading', async () => {
    const s = await r.capture({ html: spa, steps: [{ hash: '#b' }, { click: '#more' }, { wait: '.late' }] }, vp, 's');
    const t = s.elements.filter((e) => e.kind === 'text').map((e) => e.text);
    expect(t).toContain('Screen B');
    expect(t).toContain('Opened');
    expect(t).not.toContain('Screen A');
  });

  it('reads only the region, with boxes relative to it', async () => {
    const s = await r.capture({ html: spa, scope: '#main' }, vp, 's');
    const t = s.elements.filter((e) => e.kind === 'text');
    expect(t.map((e) => e.text)).toEqual(['Screen A']);
    // The same heading read from the whole page sits 240px further right: the region's
    // own left edge. Boxes are measured from the region, not the page.
    const whole = await r.capture({ html: spa }, vp, 's');
    const h = whole.elements.find((e) => e.kind === 'text' && e.text === 'Screen A');
    expect(t[0]?.box?.x).toBeCloseTo((h?.box?.x ?? 0) - 240, 0);
    expect(t[0]?.box?.y).toBeCloseTo(h?.box?.y ?? -1, 0);
    expect(whole.elements.some((e) => e.kind === 'text' && e.text === 'Menu')).toBe(true);
  });

  it('reads a scrolling region whole: content below its fold, and the height it scrolls to', async () => {
    const shell = page(
      `<aside style="position:fixed;left:0;top:0;width:256px;height:100%">Menu</aside>
       <div class="scroll" style="position:fixed;left:256px;top:56px;right:0;bottom:0;overflow:auto">
         <div style="height:1500px;background:#f6f1ea"><p style="margin:0;padding-top:1400px">Far down</p></div>
       </div>`,
    );
    const s = await r.capture({ html: shell, scope: '.scroll' }, vp, 's');
    expect(s.elements.some((e) => e.kind === 'text' && e.text === 'Far down')).toBe(true);
    expect(s.pageHeight).toBeGreaterThanOrEqual(1500);
    expect(s.pageWidth).toBe(vp.width - 256);
  });

  it('reports the ground a transparent region shows, so cells on grey and on white differ', async () => {
    const on = (bg: string) =>
      page(
        `<div id="m" style="padding:20px"><div style="width:80px;height:80px;background:#f7f6f3"></div></div>`,
        `body{background:${bg}}`,
      );
    const grey = await r.capture({ html: on('#f1f3f6'), scope: '#m' }, vp, 's');
    const white = await r.capture({ html: on('#ffffff'), scope: '#m' }, vp, 's');
    const ground = (x: typeof grey) => x.elements.find((e) => e.id.endsWith('(ground)'))?.style?.background;
    expect(ground(grey)).toBe('rgb(241, 243, 246)');
    expect(ground(white)).toBe('rgb(255, 255, 255)');
  });

  it('stops, naming the step, when a step cannot be done', async () => {
    await expect(r.capture({ html: spa, steps: [{ click: '#nope' }] }, vp, 's', { timeoutMs: 1500 })).rejects.toThrow(
      'step 1 (click #nope) failed: nothing on the page matches "#nope"',
    );
    // Present but hidden: a state the earlier steps did not reach, not a wrong selector.
    await expect(
      r.capture({ html: page('<p hidden class="later">x</p>'), steps: [{ wait: '.later' }] }, vp, 's', {
        timeoutMs: 1500,
      }),
    ).rejects.toThrow('step 1 (wait .later) failed: ".later" matches 1 element, none visible and ready in time');
  });

  it('stops when the region does not exist, rather than comparing an empty page', async () => {
    await expect(r.capture({ html: spa, scope: '#absent' }, vp, 's')).rejects.toThrow(/matches nothing/);
  });
});
