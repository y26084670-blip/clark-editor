"""Rebuild or verify the three current Editor context and sketch downloads."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
ASSETS = Path("public/geometry")
MAIN = ASSETS / "01_CLARK_Context.zip"
FLAT = ASSETS / "01_CLARK_Context_alt.zip"
SKETCH = ASSETS / "02_CLARK_Sketch_Request.zip"
BASE = "c27f3911bba03e73c6ff6b0b40926e0ca3b92cbf"
PREVIOUS = {
    MAIN: "717a1f1836ed965d242c1f7589502a63ebf8fe499c7fa546477ab1100b3d9f37",
    FLAT: "30ce0d7f59932c8e240a4ce8c2929fa8ebdba63c5e2d0f6723d9b20b0f949b4e",
    SKETCH: "0b6b749c9dc32c2303f095195a2b3ddd057fa97b63882c50c18960967fe6c0ae",
}
VERSION = "1.3.3"
DATE = "2026-12-11"
EDITOR_VERSION = "4.135.4"
GITHUB = "https://github.com/y26084670-blip/"
IMPORT = "d3a9f09e90596ca910bf5cfbe8a157dd4effa672"
ARCHIVED_TEST = "62957d4f7d5a2f79f0a8eddb6a4c91d529de458c"
HTS = GITHUB + "solver/blob/main/docs/CLARK_model_HTS.docx"
GUIDES = GITHUB + "solver/tree/main/docs"
PROFILE = "data/ai-context/AI_SKETCH_CONTEXT.md"
LOCK = "data/ai-context/source-lock.json"
RUNTIME = "runtime/editor/"
DONOR = re.compile(r"(https://github\.com/y26084670-blip/)(model|clark\.knowledge)/(blob|tree)/(main|[0-9a-f]{40})/")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_release(path):
    data = subprocess.check_output(["git", "show", f"{BASE}:{path.as_posix()}"], cwd=ROOT)
    if sha(data) != PREVIOUS[path]:
        raise ValueError(f"Unexpected base archive: {path}")
    with ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def new_address(match):
    host, source, kind, ref = match.groups()
    dest = "knowledge" if source == "clark.knowledge" else "model"
    revision = "main" if ref == "main" else IMPORT
    return f"{host}clark.analitic/{kind}/{revision}/{dest}/"


def source_links(text):
    text = DONOR.sub(new_address, text)
    text = text.replace(GITHUB + "clark.tests/blob/main/regression/hts_benchmark5/",
                        GITHUB + f"clark.tests/blob/{ARCHIVED_TEST}/regression/hts_benchmark5/")
    for old, new in (
        ("clark.knowledge/using", "clark.analitic/knowledge/using"),
        ("[clark.knowledge](", "[clark.analitic/knowledge]("),
        ("сохранённым в <code>clark.knowledge</code>", "сохранённым в <code>clark.analitic/knowledge</code>"),
        ("сохранённым в `clark.knowledge`", "сохранённым в `clark.analitic/knowledge`"),
        ("`using/packages/sketch-context.md` из clark.knowledge",
         "`knowledge/using/packages/sketch-context.md` из clark.analitic"),
        ("В Editor, solver, model и clark.tests чтение начинается",
         "В разделе clark.analitic/model начните с model/DOC_POLICY.md. В Editor, solver и clark.tests чтение начинается"),
        ("Статус вывода в model,", "Статус вывода в clark.analitic/model,"),
        ("model, карта математических тем", "clark.analitic/model, карта математических тем"),
    ):
        text = text.replace(old, new)
    return text


def guide_sources(text, name):
    text = source_links(text)
    if name.endswith("developer.html"):
        text = text.replace("<p>Для обращения к закрытым репозиториям",
                            '<p>Актуальные <a href="' + GUIDES + '">Word-руководства Solver</a> включают '
                            '<a href="' + HTS + '">описание модели ВТСП</a>.</p>\n<p>Для обращения к закрытым репозиториям')
    if name.endswith("theory.html"):
        text = text.replace("законы токовой подсистемы ВТСП</h3>",
                            'законы токовой подсистемы ВТСП</h3>\n<p><a href="' + HTS
                            + '">Материальная модель ВТСП и её параметры в Solver (Word)</a>.</p>')
    return text


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def primary(seed, profile, lock):
    entries = seed.copy()
    meta = json.loads(entries.pop("PACKAGE.json"))
    for name in ("reference/AI_CLARK_INTEGRATION.md", "reference/AI_GEOMETRY_GENERATION.md",
                 "reference/user-guide/developer.html", "reference/user-guide/theory.html",
                 "reference/user-guide/user.html"):
        entries[name] = guide_sources(entries[name].decode(), name).encode()
    for name in ("README.md", "START.txt", "AI_SOLVER_CONTEXT.md", "reference/user-guide/user.html"):
        entries[name] = entries[name].decode().replace("1.3.2", VERSION).replace(
            "Обновлено: 2026-12-01 22:50 UTC+3.", "Обновлено: 2026-12-11 UTC+3.").encode()
    entries[RUNTIME + PROFILE] = profile
    entries[RUNTIME + LOCK] = lock
    contract = json.loads(entries["schemas/storage-contract.json"])
    contract["sourceLock"] = json.loads(lock)
    entries["schemas/storage-contract.json"] = json_bytes(contract)
    meta.update(version=VERSION, release_date=DATE, base_package_sha256=PREVIOUS[MAIN],
                files=[{"path": name, "sha256": sha(data)} for name, data in sorted(entries.items())])
    entries["PACKAGE.json"] = json_bytes(meta)
    return entries


def flat(seed, main, checksum):
    entries = read_release(FLAT)
    for name, data in list(entries.items()):
        if not name.endswith(".txt"):
            continue
        text = data.decode()
        text = source_links(text)
        if name == "03_CLARK_Editor_Viewer.txt":
            text = text.replace("Для обращения к закрытым репозиториям",
                                f"Актуальные Word-руководства Solver: {GUIDES}\nМодель ВТСП: {HTS}\n\n"
                                "Для обращения к закрытым репозиториям")
        if name == "04_CLARK_Theory.txt":
            text = text.replace("[#b_model_hts] [#model-hts]\n", f"[#b_model_hts] [#model-hts]\n\nМодель ВТСП в Solver (Word): {HTS}\n")
        text = text.replace("1.3.2  |  2026-12-01", f"{VERSION}  |  {DATE}")
        text = text.replace("Общий контекст 1.3.2 от 01.12.2026.", f"Общий контекст {VERSION} от 11.12.2026.")
        text = text.replace("CLARK 1.3.2", "CLARK " + VERSION).replace("контекст v1.3.2", "контекст v" + VERSION)
        text = text.replace("ИИ-контекст 1.3.2", "ИИ-контекст " + VERSION)
        text = text.replace(PREVIOUS[MAIN], checksum)
        # The flat edition embeds full source files between these markers.
        for path, content in main.items():
            marker = f"<<<CLARK FILE {path}>>>\n"
            if content != seed[path] and marker in text:
                start = text.index(marker) + len(marker)
                end = text.index(f"\n<<<CLARK END {path}>>>", start)
                text = text[:start] + content.decode() + text[end:]
        entries[name] = text.encode()
    return entries


BUILD_SKETCH = """
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { buildSketchRequest } from './src/services/sketchRequestService.js';
import { getSketchContext } from './src/services/sketchContextService.js';
const example = JSON.parse(readFileSync(0, 'utf8'));
const image = new File([await fs.readFile('frame.svg')], 'frame.svg', {type:'image/svg+xml'});
const built = await buildSketchRequest(
  {files:[image], title:example.title, description:example.description, context:getSketchContext(), separateContext:true},
  {requestId:example.id, createdAt:example.createdAt}
);
await fs.writeFile('example.zip', new Uint8Array(await built.zip.arrayBuffer()));
"""


def sketch(profile, lock):
    seed = read_release(SKETCH)
    condition = seed["REQUEST.md"].decode().split("## Условие пользователя\n\n", 1)[1].split("\n## Эскизы", 1)[0].strip()
    title, description = condition.split("\n\n", 1)
    args = {"title": title.removeprefix("Название: "), "description": description,
            "id": json.loads(seed["context-lock.json"])["requestId"], "createdAt": DATE + "T00:00:00.000Z"}
    # This release changes documentation and profile data only. Reuse its exact JS sources
    # at BASE, so later changes to the Editor cannot alter the published teaching example.
    tree = subprocess.check_output(["git", "archive", "--format=zip", BASE, "src/services", "src/tabulator/converters/geoVariantCodec.js",
                                    "scripts/solver-context/tools/source-loader.mjs", "package.json"], cwd=ROOT)
    with tempfile.TemporaryDirectory() as temp:
        dest = Path(temp)
        with ZipFile(io.BytesIO(tree)) as archive:
            archive.extractall(dest)
        metadata = json.loads((dest / "package.json").read_bytes())
        metadata["version"] = EDITOR_VERSION
        (dest / "package.json").write_bytes(json_bytes(metadata))
        (dest / PROFILE).parent.mkdir(parents=True, exist_ok=True)
        (dest / PROFILE).write_bytes(profile)
        (dest / LOCK).write_bytes(lock)
        (dest / "frame.svg").write_bytes(seed["sketch/01.svg"])
        subprocess.run(["node", "--no-warnings", "--loader", "./scripts/solver-context/tools/source-loader.mjs",
                        "--input-type=module", "-e", BUILD_SKETCH], cwd=dest, input=json_bytes(args), check=True)
        return (dest / "example.zip").read_bytes()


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
    parser.add_argument("--check", action="store_true", help="compare rebuilt downloads without writing")
    args = parser.parse_args()
    profile, lock = (ROOT / PROFILE).read_bytes(), (ROOT / LOCK).read_bytes()
    source = json.loads(lock)
    blob = hashlib.sha1(b"blob " + str(len(profile)).encode() + b"\0" + profile).hexdigest()
    if sha(profile) != source["sha256"] or blob != source["git_blob_sha1"]:
        raise ValueError("Profile differs from its source lock")
    seed = read_release(MAIN)
    entries = primary(seed, profile, lock)
    common = pack(entries)
    products = {MAIN: common, FLAT: pack(flat(seed, entries, sha(common))), SKETCH: sketch(profile, lock)}
    for path, data in products.items():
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
        print(f"{path}  {len(data)} bytes  SHA-256 {sha(data)}")


if __name__ == "__main__":
    main()
