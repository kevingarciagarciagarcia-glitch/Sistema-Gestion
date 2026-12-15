import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { buildTheme, colorsFromLogo, contrast, documentColors, extractLogoColors, mix } from '../src/pdfTheme.js';

// Logo de prueba: franjas de colores sobre fondo blanco. parts: [[color, cantidad de píxeles], ...]
function logo(parts, { width = 100, alpha = 255 } = {}) {
  const pixels = [];
  parts.forEach(([hex, count]) => {
    const n = Number.parseInt(hex.slice(1), 16);
    for (let i = 0; i < count; i += 1) pixels.push((n >> 16) & 255, (n >> 8) & 255, n & 255, alpha);
  });
  while ((pixels.length / 4) % width) pixels.push(255, 255, 255, 255);
  return { data: Uint8Array.from(pixels), width, height: pixels.length / 4 / width };
}

test('the most used color of the logo is the main one; a different hue is the secondary', () => {
  const img = logo([['#ffffff', 5000], ['#0b7a3e', 3000], ['#f39c12', 800], ['#222222', 300]]);
  const colors = extractLogoColors(img.data, img.width, img.height);
  assert.equal(colors.primary, '#0b7a3e');
  assert.equal(colors.accent, '#f39c12');
});

test('white background, transparency and similar shades are not separate colors', () => {
  const img = logo([['#c0392b', 2000], ['#c84438', 400], ['#ffffff', 9000]]);
  assert.deepEqual(extractLogoColors(img.data, img.width, img.height), { primary: '#c0392b', accent: null });
  const transparent = logo([['#0000ff', 500]], { alpha: 0 });
  assert.equal(extractLogoColors(transparent.data, transparent.width, transparent.height), null);
});

test('black and white logo uses its dark gray', () => {
  const img = logo([['#ffffff', 4000], ['#1a1a1a', 1500], ['#9e9e9e', 300]]);
  assert.deepEqual(extractLogoColors(img.data, img.width, img.height), { primary: '#1a1a1a', accent: null });
});

test('colors are read from a real PNG file', () => {
  const png = new PNG({ width: 20, height: 10 });
  for (let i = 0; i < 200; i += 1) {
    const isBrand = i % 20 < 12;
    png.data.set(isBrand ? [123, 31, 162, 255] : [255, 255, 255, 255], i * 4);
  }
  assert.equal(colorsFromLogo(PNG.sync.write(png), 'image/png').primary, '#7b1fa2');
  assert.equal(colorsFromLogo(Buffer.from('no es imagen'), 'image/png'), null);
  assert.equal(colorsFromLogo(Buffer.from('GIF89a'), 'image/gif'), null);
});

test('theme keeps white text readable on light brand colors', () => {
  const theme = buildTheme({ primary: '#ffd400', accent: '#8bc34a' }); // amarillo claro
  assert.ok(contrast(theme.primary, '#ffffff') >= 4.5);
  assert.ok(contrast(theme.accent, '#ffffff') >= 3);
  assert.equal(buildTheme({ primary: '#1e3a8a' }).primary, '#1e3a8a'); // un color oscuro no cambia
  assert.equal(buildTheme({ primary: '#1e3a8a' }).accent, '#1e3a8a'); // sin secundario, se usa el principal
  assert.equal(buildTheme({ primary: '#1e3a8a' }).soft, mix('#1e3a8a', '#ffffff', 0.93));
});

test('manual colors win over the logo; without logo, the default palette', () => {
  assert.deepEqual(documentColors({ pdf_color_primary: '#112233', pdf_color_accent: '#445566' }), { primary: '#112233', accent: '#445566', source: 'manual' });
  assert.equal(documentColors({}).source, 'default');
  assert.equal(documentColors({ pdf_color_primary: 'rojo' }).source, 'default');
});
