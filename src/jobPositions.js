// Departamentos, cargos y operadores por área de producción (.claude/Operadores.md).

// Áreas de producción que puede tener un cargo. La clave es el tipo de máquina.
export const PRODUCTION_AREAS = [
  { key: 'extrusora', label: 'Extrusión' },
  { key: 'impresora', label: 'Impresión' },
  { key: 'selladora', label: 'Sellado' },
  { key: 'troquel', label: 'Troquelado' },
  { key: 'sliter', label: 'Sliter' }
];
export const AREA_LABELS = Object.fromEntries(PRODUCTION_AREAS.map((a) => [a.key, a.label]));
export const MAX_NAME_LENGTH = 80;

// «  operador   de máquina » → «OPERADOR DE MÁQUINA»
export function normalizeName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('es');
}

export function validateName(value, what) {
  const name = normalizeName(value);
  if (!name) return { error: `Escribe el nombre del ${what}.` };
  if (name.length > MAX_NAME_LENGTH) return { error: `El nombre del ${what} no puede pasar de ${MAX_NAME_LENGTH} caracteres.` };
  return { name };
}

export function parseArea(value) {
  const area = String(value ?? '').trim();
  if (!area) return { area: null };
  return AREA_LABELS[area] ? { area } : { error: 'El área de producción no es válida.' };
}

// Ids de cargo enviados por el formulario de persona: únicos y numéricos.
export function parsePositionIds(raw) {
  const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
  return [...new Set(list.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

// Departamentos con sus cargos. Departamentos en orden alfabético; cargos en el orden en que se crearon.
export async function getCatalog(db) {
  const departments = await db.prepare('SELECT id, code, name FROM departments ORDER BY name').all();
  const positions = await db.prepare(`
    SELECT jp.id, jp.department_id, jp.code, jp.name, jp.machine_type,
      (SELECT COUNT(*) FROM person_job_positions pj WHERE pj.job_position_id = jp.id)::int AS employee_count
    FROM job_positions jp ORDER BY jp.code
  `).all();
  return departments.map((d) => ({
    ...d,
    positions: positions
      .filter((p) => p.department_id === d.id)
      .map((p) => ({ ...p, area_label: p.machine_type ? AREA_LABELS[p.machine_type] : null }))
  }));
}

// Cargos de cada persona: { personId: [{ id, name, department, machine_type }] }
export async function positionsByPerson(db, personIds = null) {
  const rows = await db.prepare(`
    SELECT pj.person_id, jp.id, jp.name, jp.machine_type, d.name AS department
    FROM person_job_positions pj
    JOIN job_positions jp ON jp.id = pj.job_position_id
    JOIN departments d ON d.id = jp.department_id
    WHERE (?::int[] IS NULL OR pj.person_id = ANY(?::int[]))
    ORDER BY d.name, jp.code
  `).all(personIds, personIds);
  const map = {};
  rows.forEach((r) => {
    (map[r.person_id] ||= []).push({ id: r.id, name: r.name, department: r.department, machine_type: r.machine_type });
  });
  return map;
}

// Empleados con las áreas de producción de sus cargos: [{ id, name, areas: ['extrusora', …] }].
// Las pantallas de Producción muestran en cada máquina solo a los empleados de su área.
export async function employeesWithAreas(db) {
  const rows = await db.prepare(`
    SELECT p.id, p.name,
      COALESCE(array_agg(DISTINCT jp.machine_type) FILTER (WHERE jp.machine_type IS NOT NULL), ARRAY[]::TEXT[]) AS areas
    FROM people p
    JOIN person_roles r ON r.person_id = p.id AND r.role = 'empleado'
    LEFT JOIN person_job_positions pj ON pj.person_id = p.id
    LEFT JOIN job_positions jp ON jp.id = pj.job_position_id
    GROUP BY p.id, p.name
    ORDER BY p.name
  `).all();
  return rows;
}

// ¿La persona es empleado y tiene un cargo del área de esa máquina?
export async function worksInArea(db, personId, machineType) {
  const row = await db.prepare(`
    SELECT 1 FROM person_roles r
    JOIN person_job_positions pj ON pj.person_id = r.person_id
    JOIN job_positions jp ON jp.id = pj.job_position_id
    WHERE r.person_id = ? AND r.role = 'empleado' AND jp.machine_type = ?
    LIMIT 1
  `).get(personId, machineType);
  return Boolean(row);
}
