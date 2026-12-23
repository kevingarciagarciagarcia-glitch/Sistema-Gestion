import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTheme, DEFAULT_THEME, THEMES } from '../src/screenTheme.js';
import { lightenForContrast, screenBrand, DARK_CARD } from '../src/brandTheme.js';
import { contrast } from '../src/pdfTheme.js';

test('normalizeTheme acepta solo los temas conocidos', () => {
  for (const t of THEMES) assert.equal(normalizeTheme(t.key), t.key);
  assert.equal(DEFAULT_THEME, 'claro');
  assert.equal(normalizeTheme(undefined), DEFAULT_THEME);
  assert.equal(normalizeTheme('rosa'), DEFAULT_THEME);
  assert.equal(normalizeTheme(''), DEFAULT_THEME);
});

test('lightenForContrast aclara los colores oscuros del logo hasta poder leerse sobre la tarjeta oscura', () => {
  for (const color of ['#1e3a8a', '#000000', '#b91c1c', '#14532d']) {
    const out = lightenForContrast(color);
    assert.match(out, /^#[0-9a-f]{6}$/i);
    assert.ok(contrast(out, DARK_CARD) >= 4.5, `${color} → ${out}`);
  }
});

test('lightenForContrast deja igual un color que ya se lee bien', () => {
  assert.equal(lightenForContrast('#fbbf24').toLowerCase(), '#fbbf24');
});

test('screenBrand entrega los colores del logo y sus versiones para modo oscuro', () => {
  const b = screenBrand({ primary: '#1e3a8a', accent: '#f59e0b' });
  assert.equal(b.primary, '#1e3a8a');
  assert.equal(b.accent, '#f59e0b');
  assert.ok(contrast(b.primaryOnDark, DARK_CARD) >= 4.5);
  assert.ok(contrast(b.accentOnDark, DARK_CARD) >= 4.5);
});
