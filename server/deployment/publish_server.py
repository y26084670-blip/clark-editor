"""Publish the single mutable CLARK Server release. Only the main workflow has a write token."""
from contextlib import ExitStack
from http.client import HTTPSConnection
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlencode
from uuid import uuid4
from zipfile import ZipFile

from package_server import ARCHIVE, OWNER, SETUP, TAG, require, sha256

CHECKSUM = ARCHIVE + ".sha256"
FILES = (*SETUP, ARCHIVE, CHECKSUM)
TITLE = "CLARK Server · Windows x64"
REPO = f"{OWNER}/clark-editor"


def github(method, endpoint, *, upload=None, **fields):
    # Keep the bearer token on GitHub hosts. Stream the ZIP with a known Content-Length.
    headers = {"Authorization": "Bearer " + os.environ["GH_TOKEN"],
               "User-Agent": "clark-server-release", "Accept": "application/vnd.github+json",
               "Cache-Control": "no-cache"}
    with ExitStack() as resources:
        if upload:
            host = "uploads.github.com"
            body = resources.enter_context(upload.open("rb"))
            headers["Content-Length"] = str(upload.stat().st_size)
            headers["Content-Type"] = "application/zip" if upload.suffix == ".zip" else "application/octet-stream"
        else:
            host = "api.github.com"
            body = json.dumps(fields).encode() if fields else None
            if body:
                headers["Content-Type"] = "application/json"
        connection = HTTPSConnection(host, timeout=300, blocksize=1024 * 1024)
        resources.callback(connection.close)
        connection.request(method, f"/repos/{REPO}/{endpoint}", body=body, headers=headers)
        response = connection.getresponse()
        data = response.read()
        if response.status == 404 and method == "GET":
            return None
        if not 200 <= response.status < 300:
            raise RuntimeError(f"GitHub {method} {endpoint} failed ({response.status}): {data[:512]!r}")
        return json.loads(data) if data else None


def publish(folder, commit, api=github):
    def assert_current():
        head = api("GET", "git/ref/heads/main")["object"]["sha"]
        require(head == commit, f"Superseded build {commit}, main is now {head}")

    assert_current()
    hashes = {name: "sha256:" + sha256(folder / name) for name in FILES}

    def verified(item, name):
        return (item.get("state") == "uploaded" and item.get("digest") == hashes[name]
                and item.get("size") == (folder / name).stat().st_size)

    with ZipFile(folder / ARCHIVE) as archive:
        manifest = json.loads(archive.read("server-bundle.json"))
        require(manifest["commit"] == commit and manifest["tag"] == TAG, "Wrong bundle source")
        for name in SETUP:
            require(archive.read(name) == (folder / name).read_bytes(), f"Different {name} in ZIP")
    require((folder / CHECKSUM).read_text().split() == [hashes[ARCHIVE][7:], ARCHIVE], "Wrong ZIP checksum")
    notes = (folder / "notes.md").read_text(encoding="utf-8")
    release = api("GET", f"releases/tags/{TAG}")
    nonce = uuid4().hex
    with ExitStack() as rollback:
        if release is None:
            release = api("POST", "releases", tag_name=TAG, target_commitish=commit,
                          name=TITLE, draft=True, make_latest="false")
            rollback.callback(api, "DELETE", f"releases/{release['id']}")
        else:
            require(not release["immutable"] and not release["draft"], "Expected a mutable public release")
        path = f"releases/{release['id']}"
        previous = {item["name"]: item for item in release["assets"]}
        staged = {}
        # Complete and verify the transfers before touching any live name.
        for name in FILES:
            if verified(previous.get(name, {}), name):
                continue
            temporary = f"next-{nonce}-{name}"
            endpoint = path + "/assets?" + urlencode({"name": temporary})
            item = api("POST", endpoint, upload=folder / name)
            asset = f"releases/assets/{item['id']}"
            rollback.callback(api, "DELETE", asset)
            require(verified(item, name), f"Bad upload: {name}")
            staged[name] = (asset, temporary)

        # Only one workflow can enter this section. Guard against reruns of old commits.
        assert_current()
        for name, (asset, temporary) in staged.items():
            if name in previous:
                old = f"releases/assets/{previous[name]['id']}"
                rollback.callback(api, "PATCH", old, name=name)
                api("PATCH", old, name=f"previous-{nonce}-{name}")
            rollback.callback(api, "PATCH", asset, name=temporary)
            api("PATCH", asset, name=name)
        current = api("GET", path)
        live = {item["name"]: item for item in current["assets"]}
        require(all(verified(live.get(name, {}), name) for name in FILES), "Release asset verification failed")
        assert_current()
        if not release["draft"]:
            rollback.callback(api, "PATCH", path, name=release["name"], body=release["body"], make_latest="false")
        api("PATCH", path, name=TITLE, body=notes, draft=False, make_latest="false")
        if not release["draft"] and api("GET", f"git/ref/tags/{TAG}")["object"]["sha"] != commit:
            # Changing target_commitish does not move an existing tag. Never force it backwards.
            api("PATCH", f"git/refs/tags/{TAG}", sha=commit, force=False)
        rollback.pop_all()

    # Also collect any of our own temporary files left by a cancelled runner. Only
    # do this after verification, when a rollback no longer needs those backups.
    for item in current["assets"]:
        temporary = re.fullmatch(r"(?:previous|next)-[a-f0-9]{32}-(.+)", item["name"])
        if temporary and temporary[1] in FILES:
            api("DELETE", f"releases/assets/{item['id']}")
    print(f"Published {TAG} at {commit} ({hashes[ARCHIVE]})")


if __name__ == "__main__":
    require(os.environ["GITHUB_REPOSITORY"] == REPO and os.environ["GITHUB_REF"] == "refs/heads/main",
            "Only the source repository's main branch can publish")
    publish(Path(sys.argv[1]), os.environ["GITHUB_SHA"])
