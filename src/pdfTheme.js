// Colores de los documentos PDF (proformas y los que vengan): se toman del logo de la empresa.
// También se pueden fijar a mano en Administración › Datos de la empresa.
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

export const DEFAULT_COLORS = { primary: '#1e3a8a', accent: '#2563eb' };
const WHITE = '#ffffff';
const TEXT = '#1f2933';
const MUTED = '#64748b';

// ---------------------------------------------------------------- Utilidades de color
export const isHexColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || ''));

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;

// Mezcla dos colores: weight = cuánto del segundo (0–1).
export function mix(hexA, hexB, weight) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return toHex(a.map((v, i) => v + (b[i] - v) * weight));
}

function rgbToHsl([r, g, b]) {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function luminance(hex) {
  const lin = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrast(hexA, hexB) {
  const [a, b] = [luminance(hexA), luminance(hexB)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

// Oscurece el color hasta que el texto blanco (o el fondo blanco) se lea bien.
export function darkenForContrast(hex, minimum = 4.5) {
  let color = hex;
  for (let i = 0; i < 20 && contrast(color, WHITE) < minimum; i += 1) color = mix(color, '#000000', 0.08);
  return color;
}

const hueDistance = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// ---------------------------------------------------------------- Colores del logo
// pixels: RGBA (4 bytes por píxel). Devuelve { primary, accent } o null si el logo no tiene color útil.
// Se ignoran el fondo blanco, los píxeles transparentes y los grises; gana el color con más superficie.
export function extractLogoColors(pixels, width, height) {
  const total = width * height;
  if (!pixels || !total) return null;
  const step = Math.max(1, Math.floor(Math.sqrt(total / 40000))); // ~40 000 muestras como máximo
  const buckets = new Map();
  const grays = new Map();
  let opaque = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] < 128) continue; // transparente
      const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
      const [h, s, l] = rgbToHsl(rgb);
      if (l > 0.93) continue; // fondo blanco
      opaque += 1;
      const target = s >= 0.25 && l > 0.1 && l < 0.9 ? buckets : grays;
      const key = rgb.map((v) => v >> 4).join(','); // 16 niveles por canal
      const entry = target.get(key) || { count: 0, r: 0, g: 0, b: 0, h };
      entry.count += 1;
      entry.r += rgb[0];
      entry.g += rgb[1];
      entry.b += rgb[2];
      target.set(key, entry);
    }
  }
  if (!opaque) return null;
  const average = (e) => toHex([e.r / e.count, e.g / e.count, e.b / e.count]);
  const ranked = [...buckets.values()].sort((a, b) => b.count - a.count);
  const colorful = ranked.reduce((sum, e) => sum + e.count, 0);

  // Logo en blanco y negro: se usa su gris oscuro más frecuente.
  if (colorful < opaque * 0.03) {
    const dark = [...grays.values()].filter((e) => rgbToHsl([e.r / e.count, e.g / e.count, e.b / e.count])[2] < 0.5)
      .sort((a, b) => b.count - a.count)[0];
    return dark ? { primary: average(dark), accent: null } : null;
  }

  // Une los tonos parecidos (el borde suavizado de una letra no es otro color).
  const groups = [];
  ranked.forEach((e) => {
    const group = groups.find((g) => hueDistance(g.h, e.h) < 20);
    if (group) {
      group.count += e.count;
      group.members.push(e);
    } else {
      groups.push({ h: e.h, count: e.count, members: [e] });
    }
  });
  groups.sort((a, b) => b.count - a.count);
  const primary = average(groups[0].members[0]);
  const second = groups.slice(1).find((g) => hueDistance(g.h, groups[0].h) >= 40 && g.count >= colorful * 0.05);
  return { primary, accent: second ? average(second.members[0]) : null };
}

// Decodifica el logo (PNG o JPG) a píxeles RGBA.
export function decodeImage(buffer, mime) {
  try {
    const type = String(mime || '').toLowerCase();
    if (type === 'image/png') {
      const png = PNG.sync.read(buffer);
      return { width: png.width, height: png.height, data: png.data };
    }
    if (['image/jpeg', 'image/jpg', 'image/pjpeg'].includes(type)) {
      const img = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
      return { width: img.width, height: img.height, data: img.data };
    }
  } catch {
    // imagen dañada: se usan los colores por defecto
  }
  return null;
}

export function colorsFromLogo(buffer, mime) {
  if (!buffer) return null;
  const image = decodeImage(buffer, mime);
  return image ? extractLogoColors(image.data, image.width, image.height) : null;
}

// ---------------------------------------------------------------- Tema de un documento
// primary: cabecera de tablas, título y total (texto blanco encima). accent: títulos de sección.
export function buildTheme({ primary, accent } = {}) {
  const base = darkenForContrast(isHexColor(primary) ? primary : DEFAULT_COLORS.primary, 4.5);
  const second = darkenForContrast(isHexColor(accent) ? accent : base, 3);
  return {
    primary: base,
    accent: second,
    onPrimary: WHITE,
    text: TEXT,
    muted: MUTED,
    line: mix(base, WHITE, 0.78),
    soft: mix(base, WHITE, 0.93),
    stripe: mix(base, WHITE, 0.965)
  };
}

// Colores elegidos para los PDF: los guardados a mano o, si no hay, los del logo.
const logoCache = new Map();
export function documentColors(company = {}) {
  if (isHexColor(company.pdf_color_primary)) {
    return { primary: company.pdf_color_primary, accent: isHexColor(company.pdf_color_accent) ? company.pdf_color_accent : null, source: 'manual' };
  }
  if (company.logo_data) {
    const key = `${company.updated_at || ''}:${company.logo_data.length}`;
    if (!logoCache.has(key)) {
      logoCache.clear();
      logoCache.set(key, colorsFromLogo(company.logo_data, company.logo_mime));
    }
    const fromLogo = logoCache.get(key);
    if (fromLogo) return { ...fromLogo, source: 'logo' };
  }
  return { ...DEFAULT_COLORS, source: 'default' };
}

export const documentTheme = (company) => buildTheme(documentColors(company));

// ---------------------------------------------------------------- Logo sin márgenes
// Muchos logos traen un margen blanco o transparente amplio; en el PDF se recorta para que el dibujo
// ocupe todo el recuadro. Devuelve { data, mime } (PNG recortado o la imagen original si no hay margen).
const BLANK_ALPHA = 16;
const BLANK_LIGHT = 242;
export function trimImageMargins(buffer, mime) {
  const image = decodeImage(buffer, mime);
  if (!image) return null;
  const { width, height, data } = image;
  const blank = (i) => data[i + 3] < BLANK_ALPHA || (data[i] >= BLANK_LIGHT && data[i + 1] >= BLANK_LIGHT && data[i + 2] >= BLANK_LIGHT);
  let top = height, bottom = -1, left = width, right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (blank((y * width + x) * 4)) continue;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  if (bottom < 0) return null; // imagen vacía
  // Un pequeño respiro alrededor del dibujo.
  const pad = Math.round(Math.max(right - left, bottom - top) * 0.02);
  left = Math.max(0, left - pad); top = Math.max(0, top - pad);
  right = Math.min(width - 1, right + pad); bottom = Math.min(height - 1, bottom + pad);
  const w = right - left + 1;
  const h = bottom - top + 1;
  if (w * h >= width * height * 0.95) return null; // casi sin margen: se deja como está
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    const start = ((top + y) * width + left) * 4;
    out.data.set(data.subarray(start, start + w * 4), y * w * 4);
  }
  return { data: PNG.sync.write(out), mime: 'image/png' };
}

const trimCache = new Map();
export function documentLogo(company = {}) {
  if (!company.logo_data) return null;
  const original = { data: company.logo_data, mime: company.logo_mime };
  const key = `${company.updated_at || ''}:${company.logo_data.length}`;
  if (!trimCache.has(key)) {
    trimCache.clear();
    trimCache.set(key, trimImageMargins(company.logo_data, company.logo_mime));
  }
  return trimCache.get(key) || original;
}
