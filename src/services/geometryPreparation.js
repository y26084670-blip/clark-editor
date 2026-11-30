import { createStoredZip } from "./zipStore.js";
import { REQUEST_CHAT_PROMPT, RESULT_ZIP_LAYOUT, sha256 } from "./sketchRequestService.js";

export const geometryAsset = (name) =>
  `${typeof import.meta.env === "object" ? import.meta.env.BASE_URL : "/"}geometry/${name}`;
export const commonContextUrl = geometryAsset("01_CLARK_Context.zip");
const frameReference = {
  file: "frame-reference.zip",
  description: "По сведениям владельца проекта, пример подготовлен в обычном чате ChatGPT Pro с моделью GPT-6.x Sol. Точный номер выпуска не зафиксирован.",
};
const planarNoLoad = {
  file: "TVV320_1.fem",
  tolerance: 1,
  minEdge: 1,
  grid: { targetEdge: 25, ramGiB: 1, reserveGiB: 0.125 },
  controls: { profile: "balanced", areaPercent: 0.1, localAreaPercent: 0.35, gapTolerance: 0.25 },
  machine: { type: "round-wound", rotor: "inner", dimensionTolerance: 1 },
};
export const examples = {
  planar2da: [
    {
      ...planarNoLoad,
      label: "ТВВ-320 · холостой ход, симметрия контура",
      title: "TVV320_1_structured",
      layout: "structured",
      tau64: 0.1,
      description: "Построение из FEMM с зеркальными поперечными сечениями и согласованными рядами ярма. Контрольный результат — 129 KV, 7568 магнитных и 378 токовых ЭО.",
    },
    {
      ...planarNoLoad,
      label: "ТВВ-320 · холостой ход, минимум KV",
      title: "TVV320_1_compact",
      layout: "compact",
      tau64: 0.3,
      description: "Те же исходные контуры и допуски. Компактное разбиение даёт 69 KV, 7582 магнитных и 324 токовых ЭО.",
    },
  ],
  sketch: [
    { label: "Рамка и магнит — SVG", file: "frame.svg", conditions: "sketch.txt", reference: frameReference },
    { label: "Рамка и магнит — PNG", file: "frame.png", conditions: "sketch.txt", reference: frameReference },
  ],
  mesh: [{ label: "Рамка и магнит — сетка Gmsh", file: "frame.msh", conditions: "mesh.txt", reference: frameReference }],
  direct: [
    {
      label: "FEMM · ТВВ-320, холостой ход",
      file: "TVV320_1.fem",
      reference: {
        file: "TVV320_1-reference.zip",
        description: "Прямой импорт FEMM. В задании 24 ШГ, длина по X составляет 6000 мм. Ток возбуждения равен 2920 А, токи статора равны нулю.",
      },
    },
    {
      label: "FEMM · ТВВ-320, нагрузка",
      file: "TVV320_2.fem",
      reference: {
        file: "TVV320_2-reference.zip",
        description: "Прямой импорт FEMM. В задании 24 ШГ, длина по X составляет 6000 мм. Токи обмоток взяты из файла для режима нагрузки.",
      },
    },
    {
      label: "STEP · прямоугольный магнит",
      file: "magnet.step",
      reference: {
        file: "magnet-reference.zip",
        description: "Прямой импорт STEP. Магнит размером 20 × 40 × 10 мм задан одним ШГ с разбиением 2 × 4 × 1 и намагниченностью Mz = 800 кА/м.",
      },
    },
  ],
};
export async function fetchGeometryAsset(name, signal) {
  const response = await fetch(geometryAsset(name), { signal });
  if (!response.ok) throw new Error(`Не удалось прочитать образец ${name} (HTTP ${response.status}).`);
  return response;
}
export const meshPrompt =
  `${REQUEST_CHAT_PROMPT}. Изучи приложенную сетку. Сначала предложи крупные шестигранники по физическим границам, затем подбери внутреннее разбиение каждого.`;
export const meshRules = `Прочитай узлы, элементы и метки областей. Определи размерность сетки и единицы. В каждой однородной области восстанови внешние контуры или поверхности по инцидентности. Сохрани окна, зазоры, интерфейсы, материал и цепи. Проверь происхождение ненадписанных границ. Для плоской сетки установи оси и условие вдоль X.
Предложи разбиение на крупные ШГ и обоснуй каждый разрез. Затем задай каждому ШГ своё dp, проверь геометрию, контакты и лимит RAM. Сохрани в DOCS таблицу соответствия и отчёт. ${RESULT_ZIP_LAYOUT} Расчёт поля выполняется по отдельному заданию.`;

export async function buildMeshRequest({ file, title, description }, { signal } = {}) {
  if (!file || !/\.msh$/i.test(file.name) || !file.size || file.size > 24 * 1024 ** 2) {
    throw new Error("Выберите непустую сетку Gmsh .msh до 24 МиБ.");
  }
  const prefix = await file.slice(0, 512).text();
  if (!/^\s*\$MeshFormat\s+[\d.]+\s+[01]\s+\d+/u.test(prefix))
    throw new Error("В файле отсутствует заголовок Gmsh MSH.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  const request = `# ${title || "Геометрия CLARK по сетке"}\n\nФайл пользователя: ${JSON.stringify(file.name)}. Копия: source/model.msh.\n\n## Условие\n\n${description}\n\n## Построение\n\n${meshRules}\n`;
  const lock = { file: file.name, sha256: await sha256(bytes) };
  const zip = createStoredZip([
    { name: "START.txt", data: meshPrompt },
    { name: "REQUEST.md", data: request },
    { name: "source/model.msh", data: bytes },
    { name: "source.json", data: JSON.stringify(lock) },
  ]);
  return { zip, filename: `clark-mesh-${crypto.randomUUID()}.zip`, prompt: meshPrompt };
}

// These entries are generated locally and contain only relative paths chosen by the importers.
export async function writeGeometryTask(root, entries) {
  for (const { name, data } of entries) {
    const parts = name.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1))
      directory = await directory.getDirectoryHandle(part, { create: true });
    const handle = await directory.getFileHandle(parts.at(-1), { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(data);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  }
}
export function geometryTaskEntries({
  general,
  kvs,
  tks = [],
  conrab,
  mhj,
  materials = {},
  notes,
  extra = [],
}) {
  const tables = { general: [general], kvs, tks, conrab, amplitudes: [], moves: [], mhj };
  const entries = Object.entries(tables).map(([key, rows]) => ({
    name: `input3XX/${key}.txt`,
    data: typeof rows === "string" ? rows : rows.map((row) => JSON.stringify(row) + "\n").join(""),
  }));
  for (const [name, material] of Object.entries(materials)) {
    entries.push({ name: `input3XX/xapLibFMM/${name}.txt`, data: JSON.stringify(material) });
  }
  return [
    ...entries,
    { name: "input3XX/_nogo.e3d", data: "Проверить и сохранить задание в Editor.\n" },
    { name: "DOCS/README.txt", data: notes + "\n" },
    ...extra,
  ];
}
