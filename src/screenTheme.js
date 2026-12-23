// Tema de pantalla de cada usuario: claro, oscuro o automático (según el equipo).
export const THEMES = [
  { key: 'claro', label: 'Claro', icon: '☀️' },
  { key: 'oscuro', label: 'Oscuro', icon: '🌙' },
  { key: 'sistema', label: 'Automático (según el equipo)', icon: '🖥️' }
];
export const DEFAULT_THEME = 'claro';

export function normalizeTheme(value) {
  return THEMES.some((t) => t.key === value) ? value : DEFAULT_THEME;
}
