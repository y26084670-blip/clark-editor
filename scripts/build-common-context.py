"""Build or verify the shared ZIP downloaded from the Editor geometry panels and Quick Start."""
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
TARGET = Path("public/geometry/01_CLARK_Context.zip")
BASE = "edf3dd44a61afe1517490a28f8b04a31d6ab7140"
GUIDE_COMMIT = "3af08eb4c77d627c1d2a2092950f4380356f5740"
BASE_SHA256 = "843efd10ac119ef8872ff3c4fb7cfc2415e9a7982be21fe622abc0a5dd2696f6"
VERSION = "1.3"
DATE = "2026-11-30"
STAMP = "Обновлено: 2026-11-30 13:32 UTC+3."


def pinned(path, commit=BASE):
    return subprocess.check_output(["git", "show", f"{commit}:{path}"], cwd=ROOT)


def sha(data):
    return hashlib.sha256(data).hexdigest()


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
        raise ValueError(f"Unexpected source text in {name}")
    entries[name] = text.replace(old, new).encode()


def build():
    seed = pinned(TARGET.as_posix())
    if sha(seed) != BASE_SHA256:
        raise ValueError("The pinned common context does not match its checksum.")
    with ZipFile(io.BytesIO(seed)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    meta = json.loads(entries.pop("PACKAGE.json"))
    runtime_version = json.loads(pinned("package.json"))["version"]
    gui_version = json.loads(pinned("package.json", GUIDE_COMMIT))["version"]
    for name in entries:
        if name.startswith("runtime/editor/"):
            entries[name] = pinned(name.removeprefix("runtime/editor/"))
        elif name.startswith(("reference/user-guide/", "reference/AI_")):
            entries[name] = pinned("docs/" + name.removeprefix("reference/"), GUIDE_COMMIT)
    refresh_contract(entries)
    entries["AI_GEOMETRY_IMPORT.md"] = pinned("scripts/solver-context/text/AI_GEOMETRY_IMPORT.md", GUIDE_COMMIT)
    edit(entries, "START.txt", "Назови редакцию исходного контекста и кратко подтверди, какие материалы тебе удалось открыть.",
         "Назови версию общего контекста из PACKAGE.json и кратко подтверди, какие материалы удалось открыть. "
         "Для вопросов об импорте прочитай AI_GEOMETRY_IMPORT.md.")
    edit(entries, "README.md", "# Общий контекст CLARK", f"# Общий контекст CLARK {VERSION}\n\n{STAMP}")
    edit(entries, "README.md", "В основе комплекта лежит публичная редакция контекста 1.2 от 20.11.2026.",
         "Для выбора способа подготовки геометрии и воспроизведения примеров ТВВ-320 "
         "прочитайте [Импорт геометрии в Editor](AI_GEOMETRY_IMPORT.md).")
    edit(entries, "AI_SOLVER_CONTEXT.md", "Публичная редакция 1.2. Снимок Editor 4.120.0,",
         f"{STAMP}\n\nОбщий контекст {VERSION}. Справка интерфейса Editor {gui_version}, "
         f"проверочные модули Editor {runtime_version},")
    edit(entries, "AI_SOLVER_CONTEXT.md",
         "| Перенести геометрию из FEMM, сеточного формата или STEP | Файл пользователя, AI_FEM_IMPORT.md и REQUEST.md из выбранного пакета импорта |",
         "| Выбрать команду для FEMM, DXF, STEP или Gmsh | [Область применения, допуски и проверенные примеры](AI_GEOMETRY_IMPORT.md) |\n"
         "| Подготовить задание во внешнем ИИ | Файл пользователя, AI_FEM_IMPORT.md и REQUEST.md из пакета запроса |")
    edit(entries, "AI_SOLVER_CONTEXT.md", "Пакет 03 содержит исходные FEMM, процедурный генератор и проверочное поле.",
         "Пакет 03_CLARK_Mesh_Request содержит сетку Gmsh и условие запроса. "
         "Отдельный 03_CLARK_FEMM_2D содержит исходные FEMM и контрольные расчёты.")
    edit(entries, "AI_FEM_IMPORT.md", "# От FEM-геометрии к крупным блокам CLARK",
         f"# От FEM-геометрии к крупным блокам CLARK\n\n{STAMP}\n\n"
         "Для построения в редакторе сначала проверьте формат и постановку по "
         "[таблице маршрутов](AI_GEOMETRY_IMPORT.md). Далее приведён порядок работы с внешним ИИ.")
    meta.update(version=VERSION, release_date=DATE, editor_version=runtime_version,
                editor_commit=BASE, editor_guide_version=gui_version, base_package_sha256=BASE_SHA256,
                build_recipe="scripts/build-common-context.py",
                files=[{"path": name, "sha256": sha(data)} for name, data in sorted(entries.items())])
    entries["PACKAGE.json"] = (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode()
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
    parser.add_argument("--check", action="store_true", help="rebuild and compare without updating the ZIP")
    args = parser.parse_args()
    data = build()
    target = ROOT / TARGET
    if args.check:
        if target.read_bytes() != data:
            raise SystemExit(f"Archive differs: {TARGET}")
    else:
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
            temp.write(data)
        prepared = Path(temp.name)
        prepared.chmod(0o644)
        prepared.replace(target)
    print(f"{TARGET}  v{VERSION}  {len(data)} bytes  SHA-256 {sha(data)}")


if __name__ == "__main__":
    main()
