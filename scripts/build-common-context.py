"""Build or verify both shared CLARK context ZIPs distributed by the Editor."""
import argparse
import hashlib
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
MAIN = Path("public/geometry/01_CLARK_Context.zip")
FLAT = Path("public/geometry/01_CLARK_Context_alt.zip")
# Both 1.3 distributions, including the text/PDF conversion and its page references.
BASE = "84b1f3c125af6b831967fdb75a1fada41850063b"
MAIN_SHA256 = "b9236ab4b88b529204a2f31d2c8a787ed73da354b10446ef3dd0f0ec31e169ae"
FLAT_SHA256 = "3d232e8df5de0ff4fc7e192d470051a9d985b820de565504b7a54ba19195d514"
VERSION = "1.3.2"
DATE = "2026-12-01"
STAMP = "Обновлено: 2026-12-01 22:50 UTC+3."

FACT_RULE = (
    "Когда вопрос касается поведения CLARK, сверь значение параметра или команды со справкой соответствующей версии. "
    "Для этого определения укажи файл и раздел. Дальнейшие выводы делай из определения и условий задачи. "
    "Если вывод требует дополнительного физического предположения, назови его. "
    "Если определение найти не удалось, укажи, какое свойство осталось непроверенным."
)
SYMMETRY_TERMS = "Локальная азимутальная симметрия, образы ШГ, ось поворота, ls/yl, as/ya, kya"
SYMMETRY_LOOKUP = (
    "Если в вопросе встречается «локальная азимутальная симметрия» или речь идёт об образах ШГ, "
    "оси поворота, параметрах ls/yl, as/ya или kya, открой"
)
SYMMETRY_ROWS = "Сопоставь строки «Локальная геометрическая» и «Азимутальная». Проверь ось поворота и связь источников образов."
THEORY = "reference/user-guide/theory.html#model-symmetries"
FLAT_START = "01_CLARK_START.txt"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_release(path, checksum):
    data = subprocess.check_output(["git", "show", f"{BASE}:{path.as_posix()}"], cwd=ROOT)
    if sha(data) != checksum:
        raise ValueError(f"Unexpected checksum for {path} at {BASE}")
    with ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def refresh_contract(entries):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name, data in entries.items():
            if name.startswith(("runtime/", "tools/", "examples/", "schemas/")):
                dest = root / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
        subprocess.run(["node", "--no-warnings", "--loader", "./tools/source-loader.mjs",
                        "tools/export_contract.mjs"], check=True, cwd=root, stdout=subprocess.DEVNULL)
        subprocess.run([sys.executable, "tools/check_force_examples.py"], check=True, cwd=root,
                       stdout=subprocess.DEVNULL)
        for name in ("schemas/storage-contract.json", "schemas/geometry-variants.json"):
            entries[name] = (root / name).read_bytes()


def edit(entries, name, old, new):
    text = entries[name].decode()
    if text.count(old) != 1:
        raise ValueError(f"Expected exactly one occurrence of {old[:80]!r} in {name}")
    entries[name] = text.replace(old, new).encode()


def section_text(text, start, end):
    if text.count(start) != 1:
        raise ValueError(f"Expected one section starting with {start!r}")
    tail = text.split(start, 1)[1]
    result, sep, _ = tail.partition(end)
    if not sep:
        raise ValueError(f"Missing section terminator {end!r}")
    return result


def import_help_revisions():
    # Keep the versioned guide and its flat text / PDF illustration references.
    # These fragments are plain text or Markdown in both representations.
    guide = (ROOT / "docs/user-guide/user.html").read_text(encoding="utf-8")
    ui = (ROOT / "docs/AI_UI_CONTRACTS.md").read_text(encoding="utf-8")
    html = "reference/user-guide/user.html"
    flat = "03_CLARK_Editor_Viewer.txt"
    return [
        (html, flat, "подготовить запрос к ИИ по эскизу или сетке, импортировать FEMM и STEP.",
         section_text(guide, '<li><a href="#task-sketch">Подготовка геометрии</a> — ', '</li>')),
        (html, flat, "Итог — 8972 магнитных ЭО и 378 токовых.",
         section_text(guide, "<code>[1, 3, 7]</code> и сохраните модель. ", " Штатный профильный импорт")),
        (html, flat, "Скачайте общий ИИ-контекст 1.3", f"Скачайте общий ИИ-контекст {VERSION}"),
        (html, flat, "скачайте общий контекст v1.3", f"скачайте общий контекст v{VERSION}"),
        ("reference/AI_UI_CONTRACTS.md", "05_CLARK_Interface.txt",
         "На вкладке «Выбор задания» раздел «Подготовка геометрии» предлагает запрос по эскизу, запрос по сетке и прямой импорт.",
         section_text(ui, "## Подготовка геометрии — 4.127.6\n\n", " Для подготовки и скачивания ZIP")),
    ]


def main_entries(seed, revisions):
    entries = seed.copy()
    meta = json.loads(entries.pop("PACKAGE.json"))
    refresh_contract(entries)
    entries["AI_GEOMETRY_IMPORT.md"] = (ROOT / "scripts/solver-context/text/AI_GEOMETRY_IMPORT.md").read_bytes()
    for name, _, old, new in revisions:
        edit(entries, name, old, new)
    edit(entries, "START.txt", "В ответе о программе указывай файл и раздел, на которые опираешься.", FACT_RULE)
    edit(entries, "START.txt", "Если приложен только этот архив,",
         f"{SYMMETRY_LOOKUP} раздел «Виды симметрий» ({THEORY}). {SYMMETRY_ROWS}\n\n"
         "Если приложен только этот архив,")
    edit(entries, "AI_SOLVER_CONTEXT.md", "Общий контекст 1.3.", f"Общий контекст {VERSION}.")
    edit(entries, "AI_SOLVER_CONTEXT.md", "| Подготовить геометрию по эскизу |",
         f"| {SYMMETRY_TERMS} | [Виды симметрий]({THEORY}). {SYMMETRY_ROWS} |\n"
         "| Подготовить геометрию по эскизу |")
    edit(entries, "README.md", "# Общий контекст CLARK 1.3\n", f"# Общий контекст CLARK {VERSION}\n")
    edit(entries, "README.md", "Выполни START.txt из архива 01",
         "Открой START.txt в приложенном архиве CLARK и выполни его инструкцию.")
    for name in ("AI_SOLVER_CONTEXT.md", "README.md"):
        edit(entries, name, "Обновлено: 2026-11-30 13:32 UTC+3.", STAMP)
    meta.update(version=VERSION, release_date=DATE, base_package_sha256=MAIN_SHA256,
                planar_import_verification_editor_version="4.129.1",
                files=[{"path": name, "sha256": sha(data)} for name, data in sorted(entries.items())])
    entries["PACKAGE.json"] = (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode()
    return entries


def flat_entries(seed, main, main_checksum, revisions):
    entries = read_release(FLAT, FLAT_SHA256)
    for name in entries:
        if name.endswith(".txt"):
            edit(entries, name, "Общий контекст CLARK 1.3  |  2026-11-30",
                 f"Общий контекст CLARK {VERSION}  |  {DATE}")
    edit(entries, FLAT_START, "В комплекте отдельных файлов CLARK 1.3 сокращения",
         f"В комплекте отдельных файлов CLARK {VERSION} сокращения")
    edit(entries, FLAT_START, "Контекст CLARK 1.3 готов", f"Контекст CLARK {VERSION} готов")
    edit(entries, FLAT_START, "В ответе указывай файл и раздел, на которые опираешься.", FACT_RULE)
    edit(entries, FLAT_START, "## Первое сообщение для чата",
         f"{SYMMETRY_LOOKUP} 04_CLARK_Theory.txt, раздел «Виды симметрий» "
         f"[#model-symmetries]. {SYMMETRY_ROWS}\n\n## Первое сообщение для чата")
    edit(entries, FLAT_START, "слабая форма JWeak1, интегральная запись",
         "виды симметрий и связь источников образов, слабая форма JWeak1, интегральная запись")
    edit(entries, FLAT_START, "Общий контекст 1.3 от 30.11.2026.", f"Общий контекст {VERSION} от 01.12.2026.")
    edit(entries, FLAT_START, "09_CLARK_Illustrations.pdf — иллюстрации к справке",
         "09_CLARK_Illustrations.pdf — иллюстрации к справке из выпуска 1.3")
    edit(entries, FLAT_START, MAIN_SHA256, main_checksum)
    for _, name, old, new in revisions:
        edit(entries, name, old, new)
    geometry_file = "AI_GEOMETRY_IMPORT.md"
    edit(entries, "02_CLARK_Geometry.txt", seed[geometry_file].decode(), main[geometry_file].decode())
    # The flat index quotes these four original files verbatim, including the main manifest.
    for name in ("AI_SOLVER_CONTEXT.md", "START.txt", "README.md", "PACKAGE.json"):
        marker = f"<<<CLARK FILE {name}>>>\n"
        edit(entries, FLAT_START, marker + seed[name].decode(), marker + main[name].decode())
    return entries


def pack(entries):
    output = io.BytesIO()
    with ZipFile(output, "w") as archive:
        for name, data in sorted(entries.items()):
            info = ZipInfo(name, (*map(int, DATE.split("-")), 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="rebuild and compare both ZIPs without writing")
    args = parser.parse_args()
    seed = read_release(MAIN, MAIN_SHA256)
    revisions = import_help_revisions()
    entries = main_entries(seed, revisions)
    primary = pack(entries)
    flat = pack(flat_entries(seed, entries, sha(primary), revisions))
    for path, data in ((MAIN, primary), (FLAT, flat)):
        target = ROOT / path
        if args.check:
            if target.read_bytes() != data:
                raise SystemExit(f"Archive differs: {path}")
        else:
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
                temp.write(data)
            prepared = Path(temp.name)
            prepared.chmod(0o644)
            prepared.replace(target)
        print(f"{path}  v{VERSION}  {len(data)} bytes  SHA-256 {sha(data)}")


if __name__ == "__main__":
    main()
