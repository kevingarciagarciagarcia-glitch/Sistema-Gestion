// Búsqueda por varias referencias: "BOLITA-14X20-AZUL" busca productos que tengan
// las tres características. Cada referencia separada por "-" (o ",") debe aparecer
// en el texto del producto; si ninguno las cumple todas, se muestran los más cercanos
// (los que cumplen más referencias). Se usa igual en el navegador y en el servidor.

// Texto en minúsculas, sin tildes y con las medidas escritas siempre igual:
// "14 X 20", "14*20", "14×20" -> "14x20"; "6,5" -> "6.5".
export function foldText(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(\d)\s*[x*×]\s*(?=\d)/g, '$1x')
    .replace(/\s+/g, ' ')
    .trim();
}

// Referencias de la búsqueda. Un guion entre dígitos sin espacios que forma parte de
// un código (IMPGEN-008) también separa, pero el texto completo se compara aparte.
export function parseTerms(query) {
  return String(query ?? '')
    .split(/[-,;]+/)
    .map(foldText)
    .filter(Boolean);
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Puntos de una referencia en el texto: 0 si no aparece. Las palabras de una misma
// referencia ("fda bolita") deben aparecer todas. Puntúa más la palabra completa
// que el comienzo de palabra, y este más que un trozo suelto.
function termScore(term, text) {
  let total = 0;
  for (const word of term.split(' ')) {
    if (!text.includes(word)) return 0;
    const w = escapeRegExp(word);
    if (new RegExp(`(^|[^a-z0-9.])${w}($|[^a-z0-9.])`).test(text)) total += 3;
    else if (new RegExp(`(^|[^a-z0-9.])${w}`).test(text)) total += 2;
    else total += 1;
  }
  return total;
}

// Ordena y filtra los elementos. getText devuelve el texto donde buscar.
// Resultado: { items, close } donde close indica que no hubo coincidencia
// completa y los items son los más cercanos.
export function smartFilter(items, query, getText = (it) => it.searchText, options = {}) {
  const terms = parseTerms(query);
  const whole = foldText(query);
  if (terms.length === 0) return { items: [...items], close: false, terms };

  const scored = [];
  items.forEach((item, index) => {
    const text = foldText(getText(item));
    let matched = 0;
    let score = 0;
    for (const term of terms) {
      const s = termScore(term, text);
      if (s > 0) { matched += 1; score += s; }
    }
    // El texto completo (p. ej. un código con guion) cuenta como coincidencia total.
    if (whole && terms.length > 1 && text.includes(whole)) { matched = terms.length; score += 10; }
    if (matched > 0) scored.push({ item, matched, score, index });
  });

  const byRank = (a, b) => b.matched - a.matched || b.score - a.score || a.index - b.index;
  const full = scored.filter((s) => s.matched === terms.length).sort(byRank);
  if (full.length > 0) return { items: full.map((s) => s.item), close: false, terms };

  // Sin coincidencia completa: los que cumplen más referencias (al menos la mitad).
  const minMatched = options.minMatched ?? Math.max(1, Math.ceil(terms.length / 2));
  const close = scored.filter((s) => s.matched >= minMatched).sort(byRank);
  return { items: close.map((s) => s.item), close: close.length > 0, terms };
}

if (typeof window !== 'undefined') {
  window.SmartSearch = { foldText, parseTerms, smartFilter };
}
