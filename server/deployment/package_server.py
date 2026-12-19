"""Assemble the Windows LAN installer from a clean dotnet publish and released GUI builds."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time
from zipfile import ZIP_DEFLATED, ZipFile

SERVER = Path(__file__).resolve().parents[1]
CADDY = "2.11.9"
CADDY_SHA256 = "ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472"
CADDY_URL = (f"https://github.com/caddyserver/caddy/releases/download/v{CADDY}/"
             f"caddy_{CADDY}_windows_amd64.zip")
JOB_TEMPLATES = {
    "Caddyfile", "Caddyfile.workstation", "Caddyfile.auto", "workstations.example.json",
    "Install-CaddyJobServer.ps1", "Install-ClarkTrust.ps1", "Update-ClarkGui.ps1",
}
REQUIRED = JOB_TEMPLATES | {
    "JobServer.exe", "JobServer.dll", "JobServer.deps.json", "JobServer.runtimeconfig.json",
    "e_sqlite3.dll", "coreclr.dll", "hostfxr.dll", "hostpolicy.dll", "appsettings.json",
}
ARCHIVE = "CLARK-Server.zip"
TAG = "server-current"
WIZARD = "ClarkServerInstall.html"
SETUP = ("Install-ClarkServer.ps1", "Install-ClarkTrust.ps1",
         "server-install.example.json", "workstations.example.json", WIZARD)
# No client trust material is shared between schools. Each local Caddy creates
# and keeps its own CA. Reject private state even inside nested GUI paths.
LOCAL_FOLDERS = {"pki", "tls", "certificates", "acme", "private"}
CERT_EXTENSIONS = (".key", ".pem", ".pfx", ".p12", ".cer", ".crt", ".der", ".csr", ".p7b")
OWNER = "y26084670-blip"
DOWNLOAD = f"https://github.com/{OWNER}/clark-editor/releases/download/{TAG}"
VERSION = re.compile(r"5\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
DEVICE = re.compile(r"^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)", re.I)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url, dest, limit):
    subprocess.run(["curl", "--fail", "--location", "--proto", "=https", "--silent",
                    "--show-error", "--retry", "3", "--max-time", "300", "--max-filesize",
                    str(limit), "--output", str(dest), url], check=True)
    require(0 < dest.stat().st_size <= limit, f"Unexpected size of {dest.name}")


def gui_metadata(product, data):
    require(isinstance(data, dict) and data.get("component") == product
            and data.get("base") == f"/clark-{product}/"
            and isinstance(data.get("version"), str) and VERSION.fullmatch(data["version"]),
            f"Unsupported {product} metadata")
    return data["version"]


def read_release(product, path):
    data = json.loads(path.read_bytes())
    gui_metadata(product, data)
    require(data.get("file") == f"CLARK-{product.capitalize()}.zip"
            and type(data.get("bytes")) is int and 0 < data["bytes"] <= 2**30
            and isinstance(data.get("sha256"), str) and re.fullmatch("[a-f0-9]{64}", data["sha256"]),
            f"Invalid {product} release")
    return data


def fetch_inputs(dest, editor_version):
    # The Pages deployment can be running in parallel after the same push.
    for product in ("editor", "viewer"):
        manifest = dest / f"{product}.json"
        url = f"https://{OWNER}.github.io/clark-{product}/clark-release.json"
        for attempt in range(29):
            download(f"{url}?bundle={time.time_ns()}", manifest, 16384)
            info = read_release(product, manifest)
            if product != "editor" or info["version"] == editor_version:
                break
            if attempt == 28:
                raise ValueError(f"Editor {editor_version} not published on Pages yet")
            time.sleep(15)
        name = info["file"]
        asset = f"https://github.com/{OWNER}/clark-{product}/releases/download/gui-v{info['version']}/{name}"
        download(asset, dest / name, info["bytes"])
    download(CADDY_URL, dest / "caddy.zip", 64 * 2**20)


def check_entries(z):
    # Mirror the Windows installer's restrictions before copying any ZIP entries.
    files, folders = set(), set()
    budget = 2**31
    require(len(z.infolist()) <= 50000, "Too many entries")
    for item in z.infolist():
        path = item.filename
        parts = path.split("/")
        budget -= item.file_size
        kind = stat.S_IFMT(item.external_attr >> 16)
        require(budget >= 0 and kind in (0, stat.S_IFREG) and not item.external_attr & 0x410
                and item.orig_filename == path and not re.search(r'[\\:*?"<>|\x00-\x1f]', path)
                and all(part and not part.endswith((".", " ")) and not DEVICE.match(part)
                        for part in parts), f"Invalid Windows ZIP entry {path!r}")
        key = path.casefold()
        parents = {"/".join(parts[:idx]).casefold() for idx in range(1, len(parts))}
        require(key not in files and key not in folders and not parents.intersection(files),
                f"Conflicting path {path!r}")
        files.add(key)
        folders.update(parents)


def add_distribution(out, source, folder, digest, gui=None):
    require(sha256(source) == digest, f"SHA-256 mismatch for {source.name}")
    with ZipFile(source) as z:
        check_entries(z)
        if gui:
            product = folder.lower()
            require(z.getinfo("index.html").file_size > 0 and z.getinfo("clark-gui.json").file_size <= 16384,
                    "Incomplete GUI")
            require(gui_metadata(product, json.loads(z.read("clark-gui.json"))) == gui["version"],
                    f"Wrong {product} version")
            if product == "editor":
                require(json.loads(z.read("clark-deployment.json")) == {"deployment": "internet"},
                        "Expected unmodified Editor release")
        else:
            require(z.getinfo("LICENSE").file_size > 0 and z.getinfo("caddy.exe").file_size > 0,
                    "Incomplete Caddy distribution")
        for item in z.infolist():
            name = item.filename
            parts = name.casefold().split("/")
            require(not parts[-1].endswith(CERT_EXTENSIONS) and not LOCAL_FOLDERS.intersection(parts)
                    and not {".git", "web.config", "caddyfile", "caddyfile.auto", "caddyfile.workstation",
                             "appsettings.json", "server-install.json", "workstations.json",
                             ".clark-firewall.json"}.intersection(parts),
                    f"Unexpected file {name}")
            with z.open(item) as src, out.open(f"{folder}/{name}", "w") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)


def add_job_server(out, published):
    for name in REQUIRED:
        require((published / name).stat().st_size > 0, f"Empty {name}")
    settings = json.loads((published / "appsettings.json").read_bytes())
    expected = json.loads((SERVER / "JobServer/appsettings.json").read_bytes())
    require(settings == expected and not settings["JobServer"]["Groups"] and "Caddy" not in settings,
            "Not a clean publish")
    for name in JOB_TEMPLATES:
        # Git checkouts on the build and packaging hosts may use different line endings.
        require((published / name).read_text(encoding="utf-8")
                == (SERVER / "deployment" / name).read_text(encoding="utf-8"),
                f"Different {name} in Windows artifact")
    deps = json.loads((published / "JobServer.deps.json").read_bytes())
    version, = [name.split("/")[1] for name in deps["libraries"] if name.startswith("JobServer/")]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "Unexpected JobServer version")
    for path in sorted(published.rglob("*")):
        name = path.relative_to(published).as_posix()
        require(not path.is_symlink(), f"Unexpected link {name}")
        if path.is_dir():
            continue
        require(name in REQUIRED or name in {"web.config", "JobServer.staticwebassets.endpoints.json",
                "createdump.exe", "JobServer.pdb"} or ("/" not in name and name.endswith(".dll"))
                or re.fullmatch(r"Notices/[\w.]+/(LICENSE|THIRD-PARTY-NOTICES)\.txt", name, re.I),
                f"Unexpected file in dotnet publish: {name}")
        out.write(path, "JobServer/" + name)
    return version


def setup_source(name):
    return SERVER / name if name == WIZARD else SERVER / "deployment" / name


def add_instructions(out, commit):
    for name in SETUP:
        out.write(setup_source(name), name)
    guide = (SERVER / "README.md").read_text(encoding="utf-8")
    quick = ("CLARK Server для Windows x64. Установка и обновление\n\n"
             f"Откройте {WIZARD} из корня архива в браузере.\n"
             f"Скачать мастер отдельно — {DOWNLOAD}/{WIZARD}\n\n"
             "В архив входят Install-ClarkServer.ps1, Install-ClarkTrust.ps1 и образцы JSON. "
             "В режиме автоматического HTTPS сертификаты создаются на вашем сервере. "
             "Подробные инструкции приведены в README.md.\n\n")
    quick += guide[guide.index('<a id="download-server">'):guide.index('<a id="github-build">')]
    quick = re.sub(r'<a id="[^"]+"></a>\n|^[ \t]*```\w*\n|^#{2,6} ', '', quick, flags=re.M)
    quick = re.sub(r"<(https://[^>]+)>", r"\1", quick)
    quick = re.sub(r"\[([^\]]+)\]\((https://[^)]+)\)", r"\1 (\2)", quick)
    quick = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", quick).replace("`", "").replace("**", "")
    out.writestr("START.txt", quick.replace("\n", "\r\n").encode("utf-8-sig"))
    # Keep source references usable in the copy outside GitHub.
    base = f"https://github.com/{OWNER}/clark-editor/blob/{commit}/"
    guide = guide.replace("](deployment/", f"]({base}server/deployment/").replace("](../docs/", f"]({base}docs/")
    out.writestr("README.md", guide.encode("utf-8"))


def package(published, inputs, output, tag, commit, editor_version):
    output.mkdir(parents=True, exist_ok=True)
    require(tag == TAG and re.fullmatch("[0-9a-f]{40}", commit),
            "Expected a release tag and source commit")
    target = output / ARCHIVE
    meta = {"tag": tag, "commit": commit, "platform": "win-x64",
            "builtAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "caddy": {"version": CADDY, "sha256": CADDY_SHA256, "url": CADDY_URL}}
    with tempfile.TemporaryDirectory(dir=output) as temp:
        staging = Path(temp) / ARCHIVE
        with ZipFile(staging, "w", ZIP_DEFLATED, compresslevel=5) as out:
            meta["jobServer"] = add_job_server(out, published)
            add_distribution(out, inputs / "caddy.zip", "Caddy", CADDY_SHA256)
            for product in ("editor", "viewer"):
                info = read_release(product, inputs / f"{product}.json")
                require(product != "editor" or info["version"] == editor_version, "Stale Editor")
                path = inputs / info["file"]
                require(path.stat().st_size == info["bytes"], f"Wrong size for {path.name}")
                add_distribution(out, path, product.capitalize(), info["sha256"], info)
                meta[product] = {key: info[key] for key in ("component", "version", "base", "file", "bytes", "sha256")}
            add_instructions(out, commit)
            out.writestr("server-bundle.json", json.dumps(meta, indent=2) + "\n")
        with ZipFile(staging) as final:
            require(final.testzip() is None, "Damaged output ZIP")
        staging.replace(target)
    digest = sha256(target)
    (output / (ARCHIVE + ".sha256")).write_text(f"{digest}  {ARCHIVE}\n", encoding="ascii")
    for name in SETUP:
        shutil.copyfile(setup_source(name), output / name)
    notes = (f"**Windows x64** · JobServer {meta['jobServer']} · Caddy {CADDY} · "
             f"Editor {meta['editor']['version']} · Viewer {meta['viewer']['version']}\n\n"
             f"[Скачать мастер установки {WIZARD}]({DOWNLOAD}/{WIZARD}). "
             f"Откройте файл в браузере. Мастер также входит в {ARCHIVE}.\n\n"
             f"Сохраните [Install-ClarkServer.ps1]({DOWNLOAD}/Install-ClarkServer.ps1) "
             "в `D:\\ClarkServerInstall`. Для установки без интернета скачайте туда же "
             f"[{ARCHIVE}]({DOWNLOAD}/{ARCHIVE}) и [SHA-256]({DOWNLOAD}/{ARCHIVE}.sha256). "
             "Решатель установите отдельно на тот же диск. Для первого запуска на сервере "
             "выберите доступ по рабочим местам с автоматическим HTTPS. "
             "Установщик настроит доверие на самом сервере.\n\n"
             "Установщик настраивает брандмауэр Windows для Caddy в выбранной подсети класса. "
             "Если появится список, выберите номер интерфейса и подсети. Для повторного выбора "
             "запустите установщик с `-SelectNetwork`. Для HTTPS используется TCP 443, "
             "для выдачи `CLARK-RootCA.cer` — TCP 80.\n\n"
             "Передайте ссылку "
             "из консоли установщика по независимому доверенному каналу. На этапе 7 мастер сверит "
             "SHA-256 из ссылки с полученным сертификатом. При недоступности HTTP перенесите файл "
             "вручную и отдельно сверьте отпечаток. Импортируйте проверенный сертификат в Chrome или Edge "
             f"либо запустите [Install-ClarkTrust.ps1]({DOWNLOAD}/Install-ClarkTrust.ps1) от администратора "
             "для всех пользователей Windows. Закрытые ключи остаются на сервере.\n\n"
             f"[Инструкция](https://github.com/{OWNER}/clark-editor/blob/{commit}/server/README.md)\n\n"
             f"Сборка {meta['builtAt']} · commit `{commit}`\n\nSHA-256 `{digest}`\n")
    (output / "notes.md").write_text(notes, encoding="utf-8")
    print(notes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--published", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    version = json.loads((SERVER.parent / "package.json").read_bytes())["version"]
    with tempfile.TemporaryDirectory() as work:
        fetch_inputs(Path(work), version)
        package(args.published, Path(work), args.output, args.tag, args.commit, version)
