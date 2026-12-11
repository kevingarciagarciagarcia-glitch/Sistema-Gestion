import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE128_PATTERNS, cleanReason, code128Svg, code128Symbols, expectedPieces, isHeavy, netWeight, orderProgress, parseTareForm,
  pieceCode, pieceSlots, progressLabel, toCsv
} from '../src/production/records.js';

test('código de la pieza: prefijo del área, número de la orden y número de pieza', () => {
  assert.equal(pieceCode('extrusion', 56, 9), 'R-00056-009');
  assert.equal(pieceCode('impresion', 31, 4), 'I-00031-004');
  assert.equal(pieceCode('sellado', 123456, 1234), 'B-123456-1234');
});

test('peso neto con y sin la casilla «Descontar tara»', () => {
  assert.deepEqual(netWeight({ gross: '57,2', applyTare: true, tareKg: 1.2 }), { gross: 57.2, tare: 1.2, net: 56 });
  assert.deepEqual(netWeight({ gross: 57.2, applyTare: false, tareKg: 1.2 }), { gross: 57.2, tare: 0, net: 57.2 });
  assert.match(netWeight({ gross: 0 }).error, /mayor que cero/);
  assert.match(netWeight({ gross: 1, applyTare: true, tareKg: 1.2 }).error, /tara/);
  assert.match(netWeight({ gross: 99999 }).error, /pasar de/);
});

test('piezas previstas por proceso', () => {
  // Extrusión: ⌈ 1000 ÷ 56 ⌉ = 18 rollos; exacto no suma uno de más.
  assert.equal(expectedPieces({ process: 'extrusion', kgToProduce: 1000, kgPerStop: 56 }), 18);
  assert.equal(expectedPieces({ process: 'extrusion', kgToProduce: 1000, kgPerStop: 50 }), 20);
  assert.equal(expectedPieces({ process: 'extrusion', kgToProduce: 1000, kgPerStop: null }), null);
  // Sellado: (50 millar × 1000) ÷ 500 fundas = 100 bultos.
  assert.equal(expectedPieces({ process: 'sellado', quantity: 50, perBundle: 500 }), 100);
  assert.equal(expectedPieces({ process: 'sellado', quantity: 50.2, perBundle: 500 }), 101);
  assert.equal(expectedPieces({ process: 'sellado', quantity: 50, perBundle: 0 }), null);
  // Impresión: los rollos reales de la extrusión cuando terminó; mientras tanto, al menos los previstos.
  assert.equal(expectedPieces({ process: 'impresion', sourceRolls: 19, sourceFinished: true }), 19);
  assert.equal(expectedPieces({ process: 'impresion', sourceRolls: 5, sourceFinished: false, sourceKg: 1000, sourceKgPerStop: 56 }), 18);
});

test('avance y meta: extrusión por kg, pasar la meta está permitido', () => {
  const info = { process: 'extrusion', kgToProduce: 100, kgPerStop: 40 };
  const p1 = orderProgress(info, [{ net_kg: 40 }, { net_kg: 40 }, { net_kg: 50, status: 'anulado' }]);
  assert.equal(p1.kg, 80);
  assert.equal(p1.reached, false);
  assert.equal(p1.expected, 3);
  // El último rollo cruza la meta: se guarda completo (112 kg = 112 %).
  const p2 = orderProgress(info, [{ net_kg: 40 }, { net_kg: 40 }, { net_kg: 32 }]);
  assert.equal(p2.reached, true);
  assert.equal(p2.pct, 112);
  assert.equal(progressLabel('extrusion', p2), '3/3 rollos · 112 / 100 kg');
});

test('avance de sellado por bultos (el peso es solo un dato)', () => {
  const info = { process: 'sellado', quantity: 1.2, perBundle: 500 }; // 3 bultos
  const p = orderProgress(info, [{ net_kg: 10, units: 500 }, { net_kg: 10, units: 500 }]);
  assert.equal(p.goal, 3);
  assert.equal(p.reached, false);
  const done = orderProgress(info, [{ net_kg: 10, units: 500 }, { net_kg: 10, units: 500 }, { net_kg: 4, units: 200 }]);
  assert.equal(done.reached, true);
  assert.equal(done.units, 1200);
});

test('avance de impresión: termina cuando la extrusión terminó y se imprimieron todos sus rollos', () => {
  const rolls = [{ net_kg: 50 }, { net_kg: 50 }];
  assert.equal(orderProgress({ process: 'impresion', sourceRolls: 2, sourceFinished: false, sourceKg: 200, sourceKgPerStop: 50 }, rolls).reached, false);
  assert.equal(orderProgress({ process: 'impresion', sourceRolls: 2, sourceFinished: true }, rolls).reached, true);
  assert.equal(orderProgress({ process: 'impresion', sourceRolls: 0, sourceFinished: true }, []).reached, false);
});

test('lista de piezas: registradas, «esperando peso» y previstas', () => {
  const slots = pieceSlots([{ sequence: 1, status: 'valido' }, { sequence: 2, status: 'anulado' }], 3);
  assert.deepEqual(slots.map((s) => [s.kind, s.sequence]), [['registrado', 1], ['anulado', 2], ['esperando', 3], ['previsto', 4]]);
  // Pasada la meta sigue apareciendo la siguiente como «esperando».
  assert.deepEqual(pieceSlots([{ sequence: 1, status: 'valido' }], 1).map((s) => s.kind), ['registrado', 'esperando']);
});

test('aviso de peso sospechoso (más de 2 × kg por parada)', () => {
  assert.equal(isHeavy(120, 56), true);
  assert.equal(isHeavy(100, 56), false);
  assert.equal(isHeavy(500, null), false);
});

test('formulario de tara y motivo obligatorio', () => {
  assert.deepEqual(parseTareForm({ area: 'extrusion', name: ' Tubo 3" ', kg: '1,2', is_default: ['0', '1'], active: ['0', '1'] }).tare,
    { area: 'extrusion', name: 'Tubo 3"', kg: 1.2, is_default: true, active: true });
  assert.equal(parseTareForm({ area: 'sellado', name: 'Saco', kg: '0.15', active: '0' }).tare.active, false);
  assert.match(parseTareForm({ area: 'x', name: 'a', kg: 1 }).error, /área/);
  assert.match(parseTareForm({ area: 'sellado', name: 'a', kg: -1 }).error, /peso/);
  assert.match(cleanReason('  ').error, /motivo/);
  assert.equal(cleanReason(' se rompió ').reason, 'se rompió');
});

test('código de barras Code 128 B', () => {
  for (const [i, p] of CODE128_PATTERNS.entries()) {
    assert.equal([...p].reduce((s, c) => s + Number(c), 0), i === 106 ? 13 : 11, `símbolo ${i}`);
  }
  // Inicio B, datos, control y parada; el control es (104 + Σ valor × posición) mod 103.
  const symbols = code128Symbols('AB');
  assert.deepEqual(symbols, [104, 33, 34, (104 + 33 + 34 * 2) % 103, 106]);
  const svg = code128Svg('R-00056-009');
  assert.match(svg, /^<svg/);
  assert.equal((svg.match(/<rect/g) || []).length, 3 * 13 + 4); // 3 barras por símbolo, 4 en la parada
  assert.throws(() => code128Symbols('ñ'));
});

test('CSV para Excel: separador «;», comillas y sin fórmulas', () => {
  const csv = toCsv(['a', 'b'], [['=1+1', 'x;y'], ['-5', 'ok']]);
  assert.equal(csv, '﻿a;b\r\n\'=1+1;"x;y"\r\n-5;ok');
});
