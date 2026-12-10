const fail = message => { throw new Error(message); };
const positiveId = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const scalar = (value, label) => { if (!Number.isFinite(value)) fail(`${label}: требуется конечное число.`); };
const vector = (value, n, label) => {
  if (!Array.isArray(value) || value.length !== n) fail(`${label}: требуется ${n} компонент.`);
  value.forEach(x => scalar(x, label));
};
const loadArguments = new Set(["time", "x", "y", "z", "vx", "vy", "vz", "wx", "wy", "wz", "coordinate", "speed"]);
const matrix = (value, label) => {
  if (!Array.isArray(value) || value.length !== 3) fail(`${label}: требуется матрица 3 × 3.`);
  value.forEach(row => vector(row, 3, label));
};

export function dynamicUserPorts(data) {
  const count = data?.circuit?.branches?.length ?? 0;
  const port = (kind, column) => ({ kind, variables: Array.from({ length: count }, (_, i) => `electrical[${i + 1},${column}]`) });
  return count ? { inputs: [port("AMP", 1)], outputs: [port("PSI", 2), port("RSP", 3)] } : { inputs: [], outputs: [] };
}

export function validateDynamicBodies(data, capacity, task, amplitudes) {
  if (!Array.isArray(data.bodies) || !data.bodies.length || data.bodies.length > (capacity?.bodies ?? 128)) fail("Проверьте число тел и вместимость пакета динамики.");
  const ids = new Set(), groups = new Set();
  const available = task?.elements && new Set(task.elements.filter(row => row.targ !== 3 && row.take > 0).map(row => row.take));
  if (data.gravity !== undefined) vector(data.gravity, 3, "Ускорение тяжести");
  for (const body of data.bodies) {
    if (!positiveId(body?.id) || ids.has(body.id)) fail("Каждому телу нужен уникальный положительный идентификатор.");
    ids.add(body.id);
    if (!Array.isArray(body.groups) || !body.groups.length) fail(`Тело ${body.id}: укажите контактные группы.`);
    for (const g of body.groups) {
      if (!positiveId(g) || groups.has(g)) fail(`Повторная или неверная контактная группа ${g}.`);
      if (available && !available.has(g)) fail(`Контактная группа ${g} отсутствует в физических ШГ задания.`);
      groups.add(g);
    }
    if (body.density !== undefined && !(Number.isFinite(body.density) && body.density > 0)) fail("Плотность должна быть положительной.");
    if (!body.density && !body.densityByMaterial && !body.densityByGroup && !body.cellDensity) fail(`Тело ${body.id}: укажите плотность материала.`);
    for (const key of ["center", "velocity", "omega", "gravity", "springAnchor"]) if (body[key] !== undefined) vector(body[key], 3, key);
    if (body.orientation !== undefined) {
      vector(body.orientation, 4, "Кватернион");
      if (Math.abs(Math.hypot(...body.orientation) - 1) > 1e-8) fail("Ориентацию задаёт единичный кватернион.");
    }
    for (const key of ["stiffness", "damping", "angularDamping"]) if (body[key] !== undefined) matrix(body[key], key);
    const kind = body.constraint?.kind ?? "free";
    if (!["free", "rotor", "slider"].includes(kind)) fail(`Неизвестная связь ${kind}.`);
    const c = body.constraint ?? {};
    if (c.axis !== undefined) { vector(c.axis, 3, "Ось"); if (!Math.hypot(...c.axis)) fail("Нулевая ось связи."); }
    if (c.origin !== undefined) vector(c.origin, 3, "Точка оси");
    for (const key of ["coordinate", "speed", "drive", "damping"]) if (c[key] !== undefined) scalar(c[key], key);
    if (c.damping < 0) fail("Вязкое трение опоры должно быть неотрицательным.");
    for (const spring of body.springs ?? []) {
      vector(spring.anchor, 3, "Неподвижная опора пружины");
      if (spring.point !== undefined) vector(spring.point, 3, "Точка крепления пружины");
      for (const value of [spring.restLength, spring.stiffness, spring.damping ?? 0]) {
        if (!Number.isFinite(value) || value < 0) fail("Проверьте свободную длину, жёсткость и вязкость пружины.");
      }
    }
    for (const load of body.loads ?? []) {
      const argument = load.argument ?? "time";
      if (!loadArguments.has(argument)) fail("Неизвестный аргумент таблицы нагрузки.");
      if (kind === "free" && ["coordinate", "speed"].includes(argument)) fail("Для обобщённой координаты или скорости задайте ось или направляющую.");
      if (!["world", "body"].includes(load.frame ?? "world")) fail("Для нагрузки задайте world или body.");
      for (const key of ["force", "torque", "point"]) if (load[key] !== undefined) vector(load[key], 3, key);
      const table = load.scale ?? [[0, 1]];
      if (!Array.isArray(table) || !table.length) fail("Таблица нагрузки должна содержать хотя бы одну точку.");
      let last = -Infinity;
      for (const pair of table) {
        vector(pair, 2, "Таблица нагрузки");
        if (pair[0] <= last) fail("Аргумент таблицы нагрузки должен возрастать.");
        last = pair[0];
      }
    }
  }
  const c = data.circuit;
  if (c != null) {
    if (!positiveId(c.phases) || !positiveId(c.parallel) || !Array.isArray(c.branches)
      || c.branches.length !== c.phases * c.parallel || c.branches.length > (capacity?.branches ?? 256)
      || typeof c.floatingNeutral !== "boolean" || (c.floatingNeutral && c.branches.length < 2)
      || !Array.isArray(c.emf) || c.emf.length !== c.phases) fail("Проверьте число фаз, ветвей, ЭДС и тип нейтрали.");
    for (const b of c.branches) for (const key of ["L_H", "R_Ohm"]) {
      scalar(b[key], key); if (b[key] < 0) fail(`${key}: требуется неотрицательное значение.`);
    }
    for (const emf of c.emf) {
      if (!positiveId(emf.pulse) || (amplitudes !== undefined && !amplitudes[emf.pulse - 1])) fail("Проверьте номер импульса ЭДС.");
      scalar(emf.amplitude, "ЭДС");
    }
  }
}
