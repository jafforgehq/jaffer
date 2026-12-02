import { describe, expect, it } from 'vitest';
import { THEMES, resolveTheme, windowOpacity, xtermTheme } from '../src/renderer/themes';

const base = { theme: 'nord', lightTheme: 'jaffer-light', systemDark: true, hour: 12 };

describe('resolveTheme: which theme is on, from the setting, macOS appearance and the hour (pure)', () => {
  it('off: always the chosen theme', () => {
    for (const hour of [0, 7, 12, 19]) for (const systemDark of [true, false]) expect(resolveTheme({ ...base, autoTheme: 'off', systemDark, hour }).id).toBe('nord');
  });

  it('system: the chosen theme in dark mode, the light theme in light mode', () => {
    expect(resolveTheme({ ...base, autoTheme: 'system', systemDark: true }).id).toBe('nord');
    expect(resolveTheme({ ...base, autoTheme: 'system', systemDark: false }).id).toBe('jaffer-light');
    expect(resolveTheme({ ...base, autoTheme: 'system', systemDark: false, hour: 2 }).id).toBe('jaffer-light'); // (the hour does not matter)
  });

  it('time: the light theme from 07:00 to 18:59, the chosen theme otherwise (the hour is 0..23)', () => {
    const at = (hour: number) => resolveTheme({ ...base, autoTheme: 'time', hour }).id;
    expect(at(0)).toBe('nord');
    expect(at(6)).toBe('nord'); // 06:59
    expect(at(7)).toBe('jaffer-light'); // 07:00
    expect(at(12)).toBe('jaffer-light');
    expect(at(18)).toBe('jaffer-light'); // 18:59
    expect(at(19)).toBe('nord'); // 19:00
    expect(at(23)).toBe('nord');
    expect(at(Number.NaN)).toBe('nord');
    expect(resolveTheme({ ...base, autoTheme: 'time', systemDark: false, hour: 3 }).id).toBe('nord'); // (macOS does not matter)
  });

  it('an unknown theme id falls back to the first theme, an unknown mode to off', () => {
    expect(resolveTheme({ ...base, autoTheme: 'system', systemDark: false, lightTheme: 'nope' }).id).toBe('jaffer-dark');
    expect(resolveTheme({ ...base, autoTheme: 'off', theme: 'nope' }).id).toBe('jaffer-dark');
    expect(resolveTheme({ ...base, autoTheme: 'sunset', systemDark: false, hour: 12 }).id).toBe('nord');
  });
});

describe('the HUD look is one more theme (1.8.0)', () => {
  it('is Jaffer HUD: dark, cyan on near-black', () => {
    const t = THEMES.find((x) => x.id === 'jaffer-hud');
    expect(t).toMatchObject({ name: 'Jaffer HUD', dark: true, accent: '#5ee6ff' });
    expect(t!.term.background).toBe('#070d14');
  });
});

describe('the glass themes (1.9.0): Aurora, Glass and Ember', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

  it('are three dark themes with their names, ids and accents, after the others', () => {
    expect(THEMES.slice(-3).map((t) => [t.id, t.name, t.dark])).toEqual([['aurora', 'Aurora', true], ['glass', 'Glass', true], ['ember', 'Ember', true]]);
    expect(THEMES).toHaveLength(15);
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(15);
  });

  it('are readable: text 7:1 against the background, the accent and every ANSI colour 4.5:1, and the accent is a colour the terminal does not use as its background', () => {
    for (const t of THEMES.slice(-3)) {
      const bg = t.term.background;
      expect(ratio(t.term.foreground, bg), `${t.id} text`).toBeGreaterThanOrEqual(7);
      expect(ratio(t.accent, bg), `${t.id} accent`).toBeGreaterThanOrEqual(4.5);
      for (const k of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan'] as const) expect(ratio(t.term[k] as string, bg), `${t.id} ${k}`).toBeGreaterThanOrEqual(4.5);
      expect(t.accent.toLowerCase()).not.toBe(bg.toLowerCase());
    }
  });
});

describe('windowOpacity: the slider counts only while the window blurs what is behind it', () => {
  it('blur off (or anything but true) means opaque, blur on the slider', () => {
    expect(windowOpacity({ opacity: 0.8, blur: true })).toBe(0.8);
    expect(windowOpacity({ opacity: 0.8, blur: false })).toBe(1);
  });
});

describe('xtermTheme: the search ruler on the right edge has no bright border line', () => {
  it('every theme, at every opacity, makes the overview ruler border fully transparent', () => {
    for (const t of THEMES) for (const o of [1, 0.96, 0.6]) {
      const b = xtermTheme(t, o).overviewRulerBorder ?? '';
      expect(b, `${t.id} at ${o}`).toMatch(/^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)$/);
    }
  });
});
