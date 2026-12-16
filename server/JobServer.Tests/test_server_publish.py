"""Offline publication checks. No token, tools or GitHub connection required."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deployment"))
from publish_server import ARCHIVE, FILES, SETUP, TAG, publish, sha256


class ServerPublication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.main = "a" * 40
        self.build()
        self.release = None
        self.tag = None
        self.assets = {}
        self.sequence = 0
        self.writes = []
        self.failure = ""

    def build(self, unchanged=()):
        with ZipFile(self.root / ARCHIVE, "w") as archive:
            for name in SETUP:
                if name not in unchanged:
                    (self.root / name).write_text(name + self.main)
                archive.write(self.root / name, name)
            archive.writestr("server-bundle.json", json.dumps({"commit": self.main, "tag": TAG}))
        (self.root / (ARCHIVE + ".sha256")).write_text(f"{sha256(self.root / ARCHIVE)}  {ARCHIVE}\n")
        (self.root / "notes.md").write_text(self.main)

    def api(self, method, path, *, upload=None, **data):
        if method != "GET":
            self.writes.append((method, path))
        if path == "git/ref/heads/main":
            return {"object": {"sha": self.main}}
        if path == "git/ref/tags/server-current":
            return {"object": {"sha": self.tag}}
        if path == "git/refs/tags/server-current":
            self.assertFalse(data["force"])
            if self.failure == "tag":
                raise OSError("tag update refused")
            self.tag = data["sha"]
            return
        if path in ("releases", "releases/1", "releases/tags/server-current"):
            if method == "POST":
                self.assertIsNone(self.release)
                self.assertEqual(data["tag_name"], "server-current")
                self.assertTrue(data["draft"])
                self.release = {"id": 1, "immutable": False}
            if method == "DELETE":
                self.assertTrue(self.release["draft"])
                self.release = None
                return
            if data:
                self.assertEqual(data["make_latest"], "false")
                self.release.update(data)
                if self.tag is None and not self.release["draft"]:
                    self.tag = self.release["target_commitish"]
            if self.release:
                return dict(self.release, assets=list(self.assets.values()))
            return None
        if upload:
            self.assertEqual(urlsplit(path).path, "releases/1/assets")
            name = parse_qs(urlsplit(path).query)["name"][0]
            self.assertTrue(name.startswith("next-"))
            if self.tag:
                self.assertTrue(self.prior_names.issubset(item["name"] for item in self.assets.values()))
            if self.failure == "upload" and upload.name == ARCHIVE:
                raise OSError("upload failed")
            if self.failure == "changed" and upload.name == ARCHIVE:
                self.main = "c" * 40
            self.sequence += 1
            digest = "corrupt" if self.failure == "hash" else "sha256:" + sha256(upload)
            item = dict(id=self.sequence, name=name, digest=digest, state="uploaded", size=upload.stat().st_size)
            self.assets[self.sequence] = item
            return item
        self.assertTrue(path.startswith("releases/assets/"))
        key = int(path.split("/")[-1])
        if method == "DELETE":
            return self.assets.pop(key)
        self.assertEqual(method, "PATCH")
        name = data["name"]
        if self.failure == "swap" and name == ARCHIVE:
            self.failure = ""
            raise OSError("rename failed")
        if self.failure == "superseded" and name == ARCHIVE:
            self.main = "c" * 40
        self.assertFalse(any(i != key and item["name"] == name for i, item in self.assets.items()))
        self.assets[key] = dict(self.assets[key], name=name)

    def run_publish(self):
        self.prior_names = {item["name"] for item in self.assets.values()}
        with contextlib.redirect_stdout(io.StringIO()):
            publish(self.root, self.main, self.api)

    def test_create_update_and_repeat(self):
        self.run_publish()
        self.assertFalse(self.release["draft"])
        self.assertEqual(self.tag, self.main)
        self.main = "b" * 40
        self.build()
        self.run_publish()
        self.assertEqual(self.tag, self.main)
        self.assertEqual(self.release["body"], self.main)
        self.assertEqual({a["name"]: a["digest"] for a in self.assets.values()},
                         {name: "sha256:" + sha256(self.root / name) for name in FILES})
        self.assertEqual(self.writes.count(("POST", "releases")), 1)
        before = self.assets.copy()
        self.run_publish()
        self.assertEqual(self.assets, before)

    def test_add_trust_script_to_five_file_release(self):
        self.check_added_assets("Install-ClarkTrust.ps1", "ClarkServerInstall.html")

    def test_add_wizard_to_six_file_release(self):
        self.check_added_assets("ClarkServerInstall.html")

    def check_added_assets(self, *missing):
        self.run_publish()
        ids = {item["name"]: key for key, item in self.assets.items()}
        for name in missing:
            del self.assets[ids[name]]
        old = self.assets.copy()
        self.assertEqual({item["name"] for item in old.values()}, set(FILES).difference(missing))
        station = "workstations.example.json"
        self.main = "b" * 40
        self.build(unchanged=(station,))
        self.failure = "tag"
        with self.assertRaises(OSError):
            self.run_publish()
        self.assertEqual(self.assets, old)
        self.assertEqual(self.tag, self.release["body"])
        self.assertEqual(self.tag, "a" * 40)
        self.failure = ""
        self.run_publish()
        self.assertEqual(self.assets[ids[station]], old[ids[station]])
        self.assertEqual({a["name"]: a["digest"] for a in self.assets.values()},
                         {name: "sha256:" + sha256(self.root / name) for name in FILES})
        self.assertEqual(self.tag, self.main)
        self.assertEqual(self.writes.count(("POST", "releases")), 1)

    def test_incomplete_asset_is_replaced_on_rerun(self):
        self.run_publish()
        key = next(i for i, a in self.assets.items() if a["name"] == "Install-ClarkTrust.ps1")
        self.assets[key].update(size=0, state="starter")
        self.run_publish()
        self.assertNotIn(key, self.assets)
        self.assertEqual(set(FILES), {a["name"] for a in self.assets.values() if a["state"] == "uploaded"})

    def test_failed_first_upload_does_not_publish(self):
        self.failure = "hash"
        with self.assertRaises(ValueError):
            self.run_publish()
        self.assertIsNone(self.release)
        self.assertIsNone(self.tag)
        self.assertFalse(self.assets)

    def test_interrupted_transfer_cleaned_up_only_after_success(self):
        self.run_publish()
        self.assets[100] = dict(id=100, name=f"next-{'f' * 32}-{ARCHIVE}", state="starter")
        self.assets[101] = dict(id=101, name="notes.txt", state="uploaded")
        self.main = "b" * 40
        self.build()
        self.failure = "upload"
        with self.assertRaises(OSError):
            self.run_publish()
        self.assertIn(100, self.assets)
        self.failure = ""
        self.run_publish()
        self.assertNotIn(100, self.assets)
        self.assertIn(101, self.assets)

    def test_failures_preserve_published_release(self):
        self.run_publish()
        previous = self.assets.copy()
        metadata = self.release.copy()
        for failure in ("upload", "hash", "changed", "swap", "superseded", "tag"):
            with self.subTest(failure=failure):
                self.main = "b" * 40
                self.build()
                self.failure = failure
                with self.assertRaises((ValueError, OSError)):
                    self.run_publish()
                self.assertEqual(self.assets, previous)
                self.assertEqual(self.release, metadata)
                self.assertEqual(self.tag, "a" * 40)

    def test_changed_bootstrap_never_uploaded(self):
        for name in SETUP:
            with self.subTest(name=name):
                self.build()
                (self.root / name).write_text("wrong")
                with self.assertRaises(ValueError):
                    self.run_publish()
                self.assertFalse(self.writes)

    def test_immutable_release_untouched(self):
        self.run_publish()
        self.release["immutable"] = True
        self.writes.clear()
        with self.assertRaises(ValueError):
            self.run_publish()
        self.assertFalse(self.writes)


if __name__ == "__main__":
    unittest.main(verbosity=2)
