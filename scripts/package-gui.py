"""Package the verified Pages tree for LAN use, without a second frontend build."""
import hashlib
import json
from pathlib import Path
import re
import tempfile
import zipfile


def package(dist):
    meta = json.loads((dist / "clark-gui.json").read_text(encoding="utf-8"))
    app = meta["component"]
    if (app not in ("editor", "viewer") or meta["base"] != f"/clark-{app}/"
            or not re.fullmatch(r"5\.\d+\.\d+", meta["version"])
            or not (dist / "index.html").is_file()):
        raise ValueError("Expected a complete CLARK 5 Pages build")
    if app == "editor":
        profile = json.loads((dist / "clark-deployment.json").read_text(encoding="utf-8"))
        if profile != {"deployment": "internet"}:
            raise ValueError("A LAN profile cannot be published to Pages")
    archive = dist / f"CLARK-{app.capitalize()}.zip"
    manifest = dist / "clark-release.json"
    with tempfile.TemporaryDirectory(dir=dist.parent) as temp:
        output = Path(temp) / archive.name
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as z:
            for path in sorted(dist.rglob("*")):
                if path.is_symlink() or path.name.lower() == "web.config":
                    raise ValueError(f"Unexpected file in static bundle: {path}")
                if path.is_file() and path not in (manifest, archive):
                    z.write(path, path.relative_to(dist).as_posix())
        with output.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        output.replace(archive)
    release = dict(meta, file=archive.name, bytes=archive.stat().st_size, sha256=digest)
    manifest.write_text(json.dumps(release) + "\n", encoding="utf-8")


if __name__ == "__main__":
    package(Path(__file__).resolve().parents[1] / "dist")
