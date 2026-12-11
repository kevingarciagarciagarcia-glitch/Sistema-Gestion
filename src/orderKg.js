// Kg de las líneas de pedido (sin acceso a la base, para poder probarlo).

const round2 = (n) => Math.round(n * 100) / 100;

export function fuelleMeasures(product) {
  const m1 = Number(product.fuelle_measure_1) || 0;
  const m2 = Number(product.fuelle_measure_2) || 0;
  const res = { lateral: 0, superior: 0, fondo: 0 };
  if (!product.has_fuelle) return res;
  if (product.fuelle_type === 'lateral') res.lateral = m1;
  else if (product.fuelle_type === 'fondo') res.fondo = m1;
  else if (product.fuelle_type === 'superior_fondo') { res.superior = m1; res.fondo = m2; }
  return res;
}

// Total Kg de un ítem de pedido, según el tipo de producto:
//   Funda:  (((ancho + (fuelle lateral * 2)) * (largo + fuelle fondo + fuelle superior) * espesor) / 33) * cantidad
//   Rollo:  la cantidad ya está en kg
//   Lámina: la fórmula de la funda dividida para 2
export function orderItemTotalKg(item) {
  const qty = Number(item.quantity) || 0;
  if (item.type === 'rollo') return qty ? round2(qty) : null;
  const f = fuelleMeasures(item);
  const w = Number(item.width) || 0;
  const l = Number(item.length) || 0;
  const t = Number(item.thickness) || 0;
  let kg = (((w + (f.lateral * 2)) * (l + f.fondo + f.superior) * t) / 33) * qty;
  if (item.type === 'lamina') kg /= 2;
  return kg ? round2(kg) : null;
}
