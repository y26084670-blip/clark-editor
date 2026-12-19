"""Offline checks for the Windows server distribution. No network or domain required."""
import base64
import contextlib
import hashlib
import io
import json
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deployment"))
import package_server as bundle


class ServerPackage(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.job = self.root / "published"
        self.job.mkdir()
        self.out = self.root / "out"
        for name in bundle.REQUIRED:
            (self.job / name).write_bytes(b"fixture")
        for name in bundle.JOB_TEMPLATES:
            shutil.copyfile(bundle.SERVER / "deployment" / name, self.job / name)
        shutil.copyfile(bundle.SERVER / "JobServer/appsettings.json", self.job / "appsettings.json")
        (self.job / "JobServer.deps.json").write_text('{"libraries":{"JobServer/1.5.0":{}}}')
        with ZipFile(self.root / "caddy.zip", "w") as z:
            z.writestr("caddy.exe", "fixture")
            z.writestr("LICENSE", "notice")
        digest = patch.object(bundle, "CADDY_SHA256", bundle.sha256(self.root / "caddy.zip"))
        digest.start()
        self.addCleanup(digest.stop)
        self.gui("editor")
        self.gui("viewer")

    def gui(self, product, *, extra=(), profile="internet", installed="5.0.0", **changes):
        name = f"CLARK-{product.capitalize()}.zip"
        info = dict(component=product, version="5.0.0", base=f"/clark-{product}/")
        zip_path = self.root / name
        with ZipFile(zip_path, "w") as z:
            z.writestr("index.html", "GUI")
            z.writestr("clark-gui.json", json.dumps(dict(info, version=installed)))
            z.writestr("примеры/Пример 1/general.txt", "данные")
            if product == "editor":
                z.writestr("clark-deployment.json", json.dumps(dict(deployment=profile)))
            for path in extra:
                z.writestr(path, b"x")
        info.update(file=name, sha256=bundle.sha256(zip_path), bytes=zip_path.stat().st_size)
        info.update(changes)
        (self.root / f"{product}.json").write_text(json.dumps(info))

    def build(self):
        with contextlib.redirect_stdout(io.StringIO()):
            bundle.package(self.job, self.root, self.out, "server-current", "a" * 40, "5.0.0")

    def rejected(self):
        with self.assertRaises((ValueError, KeyError, FileNotFoundError)):
            self.build()
        self.assertFalse((self.out / bundle.ARCHIVE).exists())

    def test_wizard_embedded_files_match_release(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")

        def constant(name):
            return json.JSONDecoder().raw_decode(html.split(f"const {name}=", 1)[1].lstrip())[0]

        files = constant("packageFiles")
        self.assertEqual(set(files), set(bundle.SETUP) - {bundle.WIZARD})
        for name, encoded in files.items():
            # Mirror .gitattributes even when testing directly from LF Git blobs.
            lf = (bundle.SERVER / "deployment" / name).read_bytes().replace(b"\r\n", b"\n")
            published = lf.replace(b"\n", b"\r\n") if name.endswith(".ps1") else lf
            self.assertEqual(base64.b64decode(encoded, validate=True), published, name)
            if name == "Install-ClarkServer.ps1":
                self.assertEqual(constant("installerHashes"),
                                 [hashlib.sha256(data).hexdigest() for data in (published, lf)])

    def test_wizard_firewall_selection_and_recovery(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        instructions = html.split('<h3 id="firewall">', 1)[1].split('<h2 id="first-job">', 1)[0]
        for expected in ('CLARK-HTTPS', 'CLARK-RootCA', 'Private', 'DomainAuthenticated',
                         '.clark-firewall.json', '-SelectNetwork', '-NonInteractive', '5180'):
            self.assertIn(expected, instructions)
        self.assertIn("launch+' -SelectNetwork'", html)
        self.assertIn("guide('firewall'", html)
        self.assertNotIn('Установщик не меняет правила брандмауэра', html)

    def test_wizard_explains_both_queue_actions(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        steps = html[html.index(" ['send',0,"):html.index(" ['maintain',0,")]
        for label in ("расчёт на сервере", "запуск решателя", "запуск OM клиента",
                      "calculationType", "modelica", "omModels", "outputOM", "results.json"):
            self.assertIn(label, steps)
        self.assertNotIn("«серверный расчёт»", steps)
        self.assertIn("CLARK Server 1.5.0", html)

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_wizard_server_is_always_first(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        self.assertNotIn('id="allowLocal"', html)
        example = json.loads((bundle.SERVER / "deployment/workstations.example.json").read_bytes())
        self.assertEqual(example["rooms"][0]["stations"][0], {"name": "SERVER", "local": True})
        functions = html[html.index("const defaults="):html.index("let disk=")]
        functions += html[html.index("const isDns="):html.index("function settings(")]
        js = functions + """
            const assert = require('node:assert/strict');
            const state = defaults();
            const stations = () => stationData().rooms[0].stations;
            const serverPC = {name:'SERVER', local:true};
            assert.deepEqual(stations(), [serverPC]);
            state.peers = 'PC01 pc01.class.example\\nPC02 192.168.1.12';
            assert.deepEqual(stations(), [serverPC, {name:'PC01', dns:'pc01.class.example'},
                {name:'PC02', ip:'192.168.1.12'}]);
            state.peers = 'server 192.168.1.15';
            assert.throws(stations);
            state.local = 'Teacher';
            assert.deepEqual(stations()[0], {name:'Teacher', local:true});
            state.local = '';
            assert.throws(stations);
            state.local = 'SERVER';
            state.peers = Array.from({length:1023}, (_,i) => 'PC'+i+' pc'+i+'.example').join('\\n');
            assert.equal(stations().length, 1024);
            state.peers += '\\nLAST 192.168.1.15';
            assert.throws(stations);
        """
        subprocess.run(["node"], input=js.encode(), check=True, timeout=10)

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_wizard_trust_link_and_download(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        functions = html[html.index("const isDns="):html.index("const validHost=")]
        functions += html[html.index("const trustBase="):html.index("function trustPanel(")]
        js = functions + r"""
            import assert from 'node:assert/strict';
            import {rootCertificates} from 'node:tls';
            import {createHash, webcrypto as crypto, X509Certificate} from 'node:crypto';
            globalThis.crypto ??= crypto;
            // Use an actual public DER certificate without network or private keys.
            const cert = new X509Certificate(rootCertificates[0]).raw;
            const hash = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
            const pin = hash(cert);
            const base = 'https://y26084670-blip.github.io/clark-editor/ClarkServerInstall.html';
            const link = base + '#trust=AMD&sha256=' + pin;
            const target = parseTrustLink(link);
            assert.equal(target.host.toUpperCase(), 'AMD');
            assert.equal(target.sha256.toUpperCase(), pin);
            for (const bad of [base, base+'#trust=AMD', base+'#sha256='+pin, link.slice(0,-1),
                     link+'&trust=AMD', link+'&sha256='+pin, link.replace('github.io','example.org')])
                assert.throws(() => parseTrustLink(bad), bad);
            for (const host of ['', 'http://AMD', 'AMD:80', 'AMD/path', 'localhost',
                                'lab.localhost', '127.0.0.1', '0x7f000001', '::1'])
                assert.throws(() => trustTarget(host, pin), host);
            assert.throws(() => trustTarget('AMD', 'Z'.repeat(64)));

            const {signal} = new AbortController();
            const headers = {'Content-Type':'application/pkix-cert'};
            globalThis.fetch = async (url, opts) => {
                assert.equal(new URL(url).href, 'http://amd/CLARK-RootCA.cer');
                assert.equal(opts.credentials, 'omit');
                assert.equal(opts.redirect, 'error');
                assert.equal(opts.cache, 'no-store');
                assert.equal(opts.referrerPolicy, 'no-referrer');
                assert.equal(opts.targetAddressSpace, 'local');
                return new Response(cert, {headers});
            };
            const checked = await fetchTrustRoot(target, signal);
            assert.ok(checked instanceof Uint8Array);
            assert.deepEqual(Buffer.from(checked), cert);
            const wrongPin = pin.slice(0, -1) + (pin.endsWith('0') ? '1' : '0');
            await assert.rejects(fetchTrustRoot(trustTarget('AMD', wrongPin), signal));
            for (const bytes of [Buffer.alloc(0), Buffer.alloc(128*1024+1), Buffer.from('<html>')]) {
                globalThis.fetch = async () => new Response(bytes, {headers});
                await assert.rejects(fetchTrustRoot(trustTarget('AMD', hash(bytes)), signal));
            }
            for (const options of [{headers, status:404}, {headers:{'Content-Type':'text/html'}},
                                   {headers:{...headers, 'Content-Length':'131073'}}]) {
                globalThis.fetch = async () => new Response(cert, options);
                await assert.rejects(fetchTrustRoot(target, signal));
            }
            globalThis.fetch = async () => { throw new TypeError('offline'); };
            await assert.rejects(fetchTrustRoot(target, signal));
        """
        subprocess.run(["node", "--input-type=module"], input=js.encode(), check=True, timeout=10)

    @unittest.skipUnless(shutil.which("node") and shutil.which("pwsh"), "Requires Node.js and PowerShell")
    def test_wizard_service_commands(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        functions = html[html.index("function portCheck("):html.index("function tableChanges(")]
        js = functions + r"""
            console.log(JSON.stringify([portCheck(), stopServer('F:\\CLARK-Server'), startServer()]));
        """
        commands = subprocess.check_output(["node"], input=js.encode(), timeout=10)
        ports, stop, start = json.loads(commands)
        self.assertIn("OwningProcess", ports)
        self.assertIn(r"F:\CLARK-Server", stop)
        self.assertIn("--check-idle", stop)
        self.assertIn("Stop-Service", stop)
        self.assertIn("Start-Service", start)
        # Parse the original commands. Exercise the stop sequence with fake services and queue.
        check = r"""
            $ErrorActionPreference = 'Stop'
            $commands = [Console]::In.ReadToEnd() | ConvertFrom-Json
            foreach ($command in $commands) { [void][scriptblock]::Create($command) }
            function Get-CimInstance {
                [pscustomobject]@{ State='Running'; PathName='F:\CLARK-Server\web\JobServer.exe --caddy' }
            }
            function Stop-Service($Name) { $script:events += "stop $Name" }
            function Start-Service($Name) { $script:events += "start $Name" }
            function Get-Service($Name) {}
            $stop = [scriptblock]::Create($commands[1].Replace(
                '& $exe --check-idle $db', '$LASTEXITCODE = $script:codes.Dequeue()'))
            function Check-Stop($first, $second, $expected) {
                $script:codes = [Collections.Queue]::new(@($first, $second))
                $script:events = @()
                $failed = $false
                try { & $stop } catch { $failed = $true }
                if ($failed -ne ($first -ne 0 -or $second -ne 0) -or
                    ($script:events -join ',') -ne $expected) {
                    throw "Unexpected stop sequence ($first, $second) $script:events"
                }
            }
            Check-Stop 3 0 ''
            Check-Stop 0 3 'stop ClarkJobApi,start ClarkJobApi'
            Check-Stop 0 2 'stop ClarkJobApi,start ClarkJobApi'
            Check-Stop 0 0 'stop ClarkJobApi,stop ClarkJobWorker,stop ClarkCaddy'
        """
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", check],
                       input=commands, check=True, timeout=30)

    @unittest.skipUnless(shutil.which("node") and shutil.which("pwsh"), "Requires Node.js and PowerShell")
    def test_wizard_replaces_downloads(self):
        self.build()
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        functions = html[html.index("const installerHashes="):html.index("function checkFolder(")]
        js = ("function command(off) { const release='https://example.test/';\n" + functions
              + "\nreturn getPackage('./USB [1]/ClarkServerInstall'); }\n"
              "console.log(JSON.stringify([command(false), command(true)]));")
        online, offline = json.loads(subprocess.check_output(["node"], input=js.encode(), timeout=10))
        parent = self.root / "USB [1]"
        parent.mkdir()
        target = parent / "ClarkServerInstall"
        scripts = set(bundle.SETUP) - {bundle.WIZARD}
        archives = {bundle.ARCHIVE, bundle.ARCHIVE + ".sha256"}
        downloaded = {name: (self.out / name).read_bytes() for name in scripts | archives}
        settings = {"server-install.json": b"custom", "workstations.json": b"custom stations"}
        mock = r"""
            function Read-Host { Join-Path $PWD 'USB [1]' }
            function Invoke-WebRequest([switch]$UseBasicParsing, $Uri, $OutFile) {
                $name = ([uri]$Uri).Segments[-1]
                [IO.File]::Copy((Join-Path $PWD "out/$name"), $OutFile)
            }
        """

        def run(command, success=True):
            result = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", mock + command],
                                    cwd=self.root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    encoding="utf-8", timeout=30)
            self.assertEqual(result.returncode == 0, success, result.stdout)

        def contents():
            return {p.name: p.read_bytes() if p.is_file() else None for p in target.iterdir()}

        run(offline)
        self.assertEqual(contents(), downloaded)
        old = {name: b"old" for name in downloaded}
        for name, data in {**old, **settings}.items():
            (target / name).write_bytes(data)
        run(online)
        self.assertEqual(contents(), {**downloaded, **settings, **{name: b"old" for name in archives}})
        run(offline)
        self.assertEqual(contents(), {**downloaded, **settings})

        # A corrupt ZIP, a malformed checksum or an empty download must leave the previous set intact.
        for name in old:
            (target / name).write_bytes(old[name])
        for command, name, bad in (
            (offline, bundle.ARCHIVE, b"wrong"),
            (offline, bundle.ARCHIVE + ".sha256", b"invalid checksum"),
            (online, "workstations.example.json", b""),
        ):
            (self.out / name).write_bytes(bad)
            run(command, False)
            self.assertEqual(contents(), {**old, **settings})
            (self.out / name).write_bytes(downloaded[name])

        # A failed transfer of the last file must leave the entire previous set in place.
        missing = "workstations.example.json"
        (self.out / missing).unlink()
        for command in (online, offline):
            run(command, False)
            self.assertEqual(contents(), {**old, **settings})
        (self.out / missing).write_bytes(downloaded[missing])

        # An invalid final destination must roll back both replaced and newly created files.
        (target / "Install-ClarkTrust.ps1").unlink()
        conflict = target / "workstations.example.json"
        conflict.unlink()
        conflict.mkdir()
        before = contents()
        run(offline, False)
        self.assertEqual(contents(), before)

    @unittest.skipUnless(shutil.which("node") and shutil.which("pwsh"), "Requires Node.js and PowerShell")
    def test_wizard_folder_check(self):
        self.build()
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        functions = html[html.index("const installerHashes="):html.index("function tableChanges(")]
        js = ("function command(off) {\n" + functions + "\nreturn checkFolder('.'); }\n"
              "console.log(JSON.stringify([command(false), command(true)]));")
        online, offline = json.loads(subprocess.check_output(["node"], input=js.encode(), timeout=10))

        def check(command, success):
            result = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", command],
                                    cwd=self.out, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    encoding="utf-8", timeout=30)
            self.assertEqual(result.returncode == 0, success, result.stdout)
            return result.stdout

        archive = self.out / bundle.ARCHIVE
        self.assertIn("Комплект проверен", check(offline, True))
        archive.write_bytes(b"damaged")
        check(offline, False)
        archive.unlink()
        (self.out / (bundle.ARCHIVE + ".sha256")).unlink()
        report = check(online, True)
        self.assertIn("Установщик проверен", report)
        self.assertIn("этапе 4", report)
        missing = check(offline, False)
        self.assertIn(bundle.ARCHIVE + ".sha256", missing)
        self.assertIn(bundle.ARCHIVE, missing.replace(bundle.ARCHIVE + ".sha256", ""))
        installer = self.out / "Install-ClarkServer.ps1"
        installer.write_bytes(b"modified")
        check(online, False)
        installer.unlink()
        self.assertIn(installer.name, check(offline, False))

    def test_ready_to_extract(self):
        self.build()
        archive = self.out / bundle.ARCHIVE
        self.assertEqual((self.out / (bundle.ARCHIVE + ".sha256")).read_text().split(),
                         [bundle.sha256(archive), bundle.ARCHIVE])
        with ZipFile(archive) as z:
            for name in ("ClarkServerInstall.html", "Install-ClarkServer.ps1", "JobServer/JobServer.exe",
                         "JobServer/Install-CaddyJobServer.ps1", "JobServer/Update-ClarkGui.ps1",
                         "Editor/index.html", "Viewer/index.html", "Caddy/caddy.exe", "Caddy/LICENSE",
                         "JobServer/Caddyfile.workstation", "JobServer/Caddyfile.auto",
                         "JobServer/Install-ClarkTrust.ps1", "workstations.example.json",
                         "Editor/примеры/Пример 1/general.txt", "README.md"):
                self.assertGreater(z.getinfo(name).file_size, 0)
            self.assertFalse(any(name.endswith("/workstations.json") for name in z.namelist()))
            for name in ("Install-ClarkServer.ps1", "Install-ClarkTrust.ps1",
                         "server-install.example.json", "workstations.example.json"):
                self.assertEqual(z.read(name), (self.out / name).read_bytes())
                self.assertEqual(z.read(name), (bundle.SERVER / "deployment" / name).read_bytes())
            wizard = "ClarkServerInstall.html"
            self.assertEqual(z.read(wizard), (bundle.SERVER / wizard).read_bytes())
            self.assertEqual(z.read(wizard), (self.out / wizard).read_bytes())
            link = f"]({bundle.DOWNLOAD}/{wizard})"
            introduction = z.read("README.md").decode("utf-8").split('<a id="download-server">')[0]
            self.assertIn(link, introduction)
            self.assertNotIn("server-install.json", z.namelist())
            notes = (self.out / "notes.md").read_text(encoding="utf-8")
            self.assertIn(link, notes)
            self.assertIn(bundle.DOWNLOAD + "/Install-ClarkTrust.ps1", notes)
            self.assertIn("CLARK-RootCA.cer", notes)
            self.assertIn("-SelectNetwork", notes)
            quick = z.read("START.txt").decode("utf-8-sig")
            self.assertIn("-SelectNetwork", quick)
            self.assertIn(r".\Install-ClarkTrust.ps1", quick)
            self.assertNotRegex(quick, r"(?m)^#|<a id=|```")
            for help_file in ("START.txt", "README.md"):
                help_text = z.read(help_file).decode("utf-8-sig")
                for name in (*bundle.SETUP, bundle.ARCHIVE, bundle.ARCHIVE + ".sha256"):
                    self.assertIn(bundle.DOWNLOAD + "/" + name, help_text)
                self.assertIn(r"D:\ClarkServerInstall", help_text)
            metadata = json.loads(z.read("server-bundle.json"))
            self.assertEqual(metadata["jobServer"], "1.5.0")
            self.assertEqual(metadata["tag"], "server-current")
            self.assertEqual(metadata["commit"], "a" * 40)
            self.assertTrue(metadata["builtAt"].endswith("+00:00"))
            self.assertEqual(json.loads(z.read("Editor/clark-deployment.json")), {"deployment": "internet"})

    def test_versioned_tag_rejected(self):
        with self.assertRaises(ValueError):
            bundle.package(self.job, self.root, self.out, "server-2-1", "a" * 40, "5.0.0")

    def test_changed_caddy(self):
        (self.root / "caddy.zip").write_bytes(b"damaged")
        self.rejected()

    def test_mismatched_release(self):
        for changes in (dict(sha256="0" * 64), dict(bytes=1), dict(installed="5.0.1"),
                        dict(file="../other.zip"), dict(version="5.0.1"), dict(profile="lan"),
                        dict(base="/"), dict(version="5.1.0/unsafe")):
            with self.subTest(changes=changes):
                self.gui("editor", **changes)
                self.rejected()

    def test_windows_names_and_private_files(self):
        link = ZipInfo("link")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for path in ("../escape", "/absolute", "a:b", "a\\b", "aux.dat", "a./data", "INDEX.html",
                     "INDEX.html/child", "dir/server.key", "web.config", "dir/appsettings.json",
                     "dir/workstations.JSON", "server-install.json", "sub/CLARK-RootCA.CER",
                     "root.crt", "intermediate.der", "key.pfx", "private/backup.txt", "sub/pKI/local/data",
                     "tls/server.cache", "Caddyfile.auto", "local/.clark-firewall.json", link):
            with self.subTest(path=path):
                self.gui("viewer", extra=[path])
                self.rejected()

    def test_no_machine_configuration(self):
        (self.job / "appsettings.json").write_text('{"Caddy":{"ProxySecret":"fixture"}}')
        self.rejected()

    def test_no_live_station_table(self):
        (self.job / "workstations.json").write_text("{}")
        self.rejected()

    def test_no_local_ca(self):
        for name in ("CLARK-RootCA.cer", "pki/authorities/local/root.key", "pki/backup.dll"):
            with self.subTest(name=name):
                path = self.job / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"fixture")
                self.rejected()
                path.unlink()

    def test_reject_modified_trust_script_and_auto_template(self):
        for name in ("Install-ClarkTrust.ps1", "Caddyfile.auto"):
            with self.subTest(name=name):
                path = self.job / name
                original = path.read_bytes()
                path.write_bytes(original + b"\nmodified")
                self.rejected()
                path.write_bytes(original)

    def test_no_local_station_configuration_in_example(self):
        (self.job / "workstations.example.json").write_text("{}")
        self.rejected()

    def test_missing_runtime(self):
        (self.job / "coreclr.dll").unlink()
        self.rejected()

    def test_foreign_file_in_job_server(self):
        (self.job / "queue.sqlite").touch()
        self.rejected()

    def test_failed_build_keeps_previous_archive(self):
        self.build()
        previous = (self.out / bundle.ARCHIVE).read_bytes()
        self.gui("viewer", sha256="0" * 64)
        with self.assertRaises(ValueError):
            self.build()
        self.assertEqual((self.out / bundle.ARCHIVE).read_bytes(), previous)


if __name__ == "__main__":
    unittest.main(verbosity=2)
