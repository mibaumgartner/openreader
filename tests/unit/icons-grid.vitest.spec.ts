import { describe, expect, test } from 'vitest';
import { iconsGridStyle, maxColumnsForIconGrid } from '../../src/components/doclist/views/iconsGrid';

describe('icons grid layout', () => {
  test('calculates max columns from width and icon size', () => {
    expect(maxColumnsForIconGrid('md', 136)).toBe(1);
    expect(maxColumnsForIconGrid('md', 300)).toBe(2);
    expect(maxColumnsForIconGrid('md', 1000)).toBe(6);
  });

  test('uses auto-fit by default when single-row suppression is off', () => {
    const style = iconsGridStyle('md', 4);
    expect(style.gridTemplateColumns).toContain('repeat(auto-fit');
    expect(style.gridTemplateColumns).toContain('1fr');
    expect(style.justifyContent).toBeUndefined();
  });

  test('disables stretch when single-row suppression is on', () => {
    const style = iconsGridStyle('md', 4, { suppressSingleRowStretch: true });
    expect(style.gridTemplateColumns).toContain('repeat(auto-fill');
    expect(style.gridTemplateColumns).not.toContain('1fr');
    expect(style.justifyContent).toBe('start');
  });

  test('uses balanced full-width columns on compact phone viewports even with few items', () => {
    const phoneMd = iconsGridStyle('md', 2, { suppressSingleRowStretch: true, gridWidthPx: 366 });
    expect(phoneMd.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))');
    expect(phoneMd.justifyContent).toBeUndefined();

    const phoneSm = iconsGridStyle('sm', 2, { suppressSingleRowStretch: true, gridWidthPx: 366 });
    expect(phoneSm.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');

    const phoneXl = iconsGridStyle('xl', 2, { suppressSingleRowStretch: true, gridWidthPx: 366 });
    expect(phoneXl.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))');

    // Wide screens keep desktop single-row non-stretch behavior.
    const desktopMd = iconsGridStyle('md', 2, { suppressSingleRowStretch: true, gridWidthPx: 1000 });
    expect(desktopMd.gridTemplateColumns).toContain('repeat(auto-fill');
    expect(desktopMd.justifyContent).toBe('start');
  });
});
