"""Offline checks for the Windows server distribution. No network or domain required."""
import base64
import contextlib
import hashlib
from html import unescape
import io
import json
from pathlib import Path
import re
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
        (self.job / "JobServer.deps.json").write_text('{"libraries":{"JobServer/1.9.2":{}}}')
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

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_wizard_update_shortcut_and_command(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        header = html.split('<aside>', 1)[0]
        self.assertRegex(header, r'<button\b[^>]*id="updateServer"[^>]*>(?:(?!</button>)[\s\S])*Обновить сервер')
        script = html.split("<script>", 1)[1].split("</script>", 1)[0]
        # Run the wizard itself. Stub only the browser shell and embedded guide fragments.
        js = r"""
            'use strict';
            const assert = require('node:assert/strict');
            const entries = new Map(), events = {}, location = {hash:''};
            const window = {innerHeight:560, addEventListener(){}, scrollTo(){}};
            const document = {
                documentElement:{dataset:{}}, querySelectorAll:()=>[],
                addEventListener(name, fn) { events[name]=fn; },
                getElementById(id) {
                    if (['stationmsg','tablePanel','hostmsg','rootReady'].includes(id)) return null;
                    if (!entries.has(id)) entries.set(id, {
                        id, dataset:{}, setAttribute(){}, focus(){document.activeElement=this;},
                        getBoundingClientRect:()=>({bottom:700}), scrollIntoView(){document.scrolled=this;},
                        querySelector() { return this; },
                        content:{querySelector:()=>({cloneNode:()=>({querySelectorAll:()=>[],innerHTML:''})})}
                    });
                    return entries.get(id);
                }
            };
        """ + script + r"""
            assert.equal(nav[3], 'Установка и обновление сервера');
            for (const [drive, offline] of [['D',false],['F',true]]) {
                disk = drive;
                off = offline;
                state.checked = {install:true,installed:true};
                for (let i=0; i<nav.length; ++i) {
                    move(i);
                    document.activeElement = document.scrolled = null;
                    $('updateServer').onclick();
                    assert.equal(document.activeElement?.id, 'updateSection');
                    assert.equal(document.scrolled?.id, 'updateSection');
                    assert.equal(state.page, 3);
                    assert.deepEqual(state.checked, {install:true,installed:true});
                }
                const pane = $('pane').innerHTML;
                const [update, install] = pane.split('4.2. Первичная установка сервера');
                assert.ok(install?.includes('data-mark="install"'));
                assert.ok(update.includes('id="updateSection"'));
                assert.ok(update.includes('4.1. Обновление установленного сервера'));
                assert.ok(update.includes('data-copycode'));
                assert.equal(update.includes('CLARK-Server.zip.sha256'), offline);
                assert.match(update, /<button\b[^>]*data-page="4"[^>]*>[^<]*Проверить обновлённый сервер/);
                const launch = "& '" + drive + ":\\ClarkServerInstall\\Install-ClarkServer.ps1'" +
                    (offline ? ' -Offline' : '');
                for (const block of [update,install]) assert.ok(block.includes('>' + esc(launch) + '</pre>'));
                assert.doesNotMatch(update, /-ApplyConfig|-Repair|Stop-Service/);
                const click = dataset => events.click({target:{closest(){return this;},matches:()=>false,dataset}});
                click({firstInstall:''});
                assert.equal(document.activeElement?.id, 'firstInstall');
                click({page:'4'});
                assert.equal(state.page, 4);
            }
        """
        subprocess.run(["node"], input=js.encode(), check=True, timeout=10)

    def test_wizard_preserves_server_rights_and_checks_update_paths(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        readme = (bundle.SERVER / "README.md").read_text(encoding="utf-8")
        rights = html.split('<div data-update="rights">', 1)[1].split('</div>', 1)[0]
        tasks = html.split('<div data-update="schedule">', 1)[1].split('<h2 id="gui-update">', 1)[0]
        self.assertIn("instructionBlock('update','rights')", html)
        self.assertIn("instructionBlock('update','schedule')", html)
        self.assertIn('Посторонняя запись', rights)
        self.assertIn('Отказано в доступе', rights)
        self.assertIn(r'.\Install-ClarkServer.ps1%%OFFLINE%%', rights)
        self.assertNotRegex(rights, r'(?i)icacls|set-acl|-ApplyConfig|-Repair')
        self.assertNotIn(r'CLARK-Server\maintenance', tasks)
        for value in (r'%ProgramFiles%\CLARK-Updates-%%DRIVE%%', '-Drive %%DRIVE%% -Apply',
                      '-ServerDrive %%DRIVE%% -NonInteractive', 'CLARK GUI', 'CLARK Server',
                      'Update-ClarkGui.ps1', 'Install-ClarkServer.ps1'):
            self.assertIn(value, tasks)
            self.assertIn(value.replace('%%DRIVE%%', 'D'), readme)
        for block in (rights, tasks):
            command, = re.findall(r'<pre class="powershell"><code>(.*?)</code></pre>', block, re.S)
            self.assertIn(unescape(command).replace('%%DRIVE%%', 'D').replace('%%OFFLINE%%', ''), readme)

    @unittest.skipUnless(shutil.which("pwsh"), "Requires PowerShell")
    def test_wizard_schedule_report(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        tasks = html.split('<div data-update="schedule">', 1)[1].split('</div>', 1)[0]
        command = unescape(tasks.split('<pre class="powershell"><code>')[1].split('</code>')[0])
        check = r"""
            $ErrorActionPreference = 'Stop'
            function Get-ScheduledTask($TaskPath) {
                if ($TaskPath -ne '\') { throw 'Wrong task path' }
                foreach ($name in 'CLARK GUI','CLARK Server','Unrelated') {
                    [pscustomobject]@{
                        TaskName=$name; State='Disabled'
                        Triggers=@([pscustomobject]@{StartBoundary='2026-01-01T04:30:00'})
                        Actions=@([pscustomobject]@{Arguments='-File "C:\Program Files\CLARK-Updates-F\test.ps1"'})
                    }
                }
            }
            $report = [scriptblock]::Create([Console]::In.ReadToEnd())
            $out = & $report | Out-String -Width 180
            foreach ($value in 'CLARK GUI','CLARK Server','Disabled','04:30:00','CLARK-Updates-F') {
                if (!$out.Contains($value)) { throw "Missing $value in $out" }
            }
            if ($out.Contains('Unrelated')) { throw 'Unexpected task' }
        """
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", check],
                       input=command.encode(), check=True, timeout=30)

    def test_wizard_firewall_selection_and_recovery(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        instructions = html.split('<h3 id="firewall">', 1)[1].split('<h2 id="first-job">', 1)[0]
        for expected in ('CLARK-HTTPS', 'CLARK-RootCA', 'Private', 'DomainAuthenticated',
                         '.clark-firewall.json', '-SelectNetwork', '-NonInteractive', '5180',
                         'IPv4', 'IPv6', 'fe80::/64', 'OtherSubnet'):
            self.assertIn(expected, instructions)
        self.assertIn("launch+' -SelectNetwork'", html)
        self.assertIn("guide('firewall'", html)
        self.assertNotIn('Установщик не меняет правила брандмауэра', html)

    def test_wizard_firewall_diagnostics(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        blocks = dict(re.findall(r'<div data-firewall="(\w+)">(.*?)</div>', html, re.S))
        for key in ('retry', 'network', 'rules', 'client'):
            self.assertIn(f"firewallInstructions('{key}')", html)
            self.assertIn(f'id="firewall-{key}"', html)
            self.assertIn('class="powershell"', blocks[key])
        self.assertIn(r'.\Install-ClarkServer.ps1%%OFFLINE%%', blocks['retry'])
        self.assertIn('%%DRIVE%%', blocks['retry'])
        for field in ('Нет подходящей подсети', 'допускает более широкий доступ',
                      'Get-NetConnectionProfile', 'Get-NetIPAddress', 'Get-NetFirewallProfile',
                      'SkipAsSource', 'DefaultInboundAction', 'Enabled = False'):
            self.assertIn(field, blocks['network'])
        for field in ('ActiveStore', 'RemoteAddress', 'LocalAddress', 'InterfaceAlias',
                      'Get-NetFirewallApplicationFilter', 'Inbound', 'Allow', 'CLARK-HTTPS', 'CLARK-RootCA'):
            self.assertIn(field, blocks['rules'])
        report = blocks['rules'].split('<pre class="powershell"><code>', 1)[1].split('</code>', 1)[0]
        self.assertIn(unescape(report), (bundle.SERVER / "README.md").read_text(encoding="utf-8"))
        for port, expected in ((443, 'True'), (80, 'True'), (5180, 'False')):
            self.assertIn(f'Test-NetConnection -ComputerName %%HOST%% -Port {port}', blocks['client'])
            self.assertIn(f'<td>{port}</td><td><code>{expected}</code>', blocks['client'])

    @unittest.skipUnless(shutil.which("pwsh"), "Requires PowerShell")
    def test_wizard_firewall_commands(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        # Parse copied commands in both modes. Run only the read-only rule report against fixtures.
        commands = []
        for part in ('retry', 'network', 'rules', 'client'):
            block = html.split(f'<div data-firewall="{part}">', 1)[1].split('</div>', 1)[0]
            for command in re.findall(r'<pre class="powershell"><code>(.*?)</code></pre>', block, re.S):
                command = unescape(command).replace('%%DRIVE%%', 'F').replace('%%HOST%%', 'lab-01')
                for mode in ('', ' -Offline'):
                    commands.append(command.replace('%%OFFLINE%%', mode))
        check = r"""
            $ErrorActionPreference = 'Stop'
            $commands = [Console]::In.ReadToEnd() | ConvertFrom-Json
            foreach ($text in $commands) { [void][scriptblock]::Create($text) }
            function Get-NetFirewallRule($PolicyStore) {
                if ($PolicyStore -ne 'ActiveStore') { throw 'Wrong policy store' }
                if ($empty) { return }
                foreach ($name in 'CLARK-HTTPS','CLARK-RootCA','Other') {
                    [pscustomobject]@{Name=$name; Group='CLARK Server'; Enabled=$true; Direction='Inbound';
                        Action='Allow'; Profile='Private, Domain'}
                }
            }
            function Get-NetFirewallPortFilter {
                process { [pscustomobject]@{Protocol='TCP';LocalPort=if ($_.Name -eq 'CLARK-HTTPS') {443} else {80}} }
            }
            function Get-NetFirewallInterfaceFilter { [pscustomobject]@{InterfaceAlias='Ethernet'} }
            function Get-NetFirewallAddressFilter {
                $subnets = @('10.1.0.0/24', 'fd12:3456::/64', 'fe80::/64')
                [pscustomobject]@{LocalAddress=$subnets;RemoteAddress=$subnets}
            }
            function Get-NetFirewallApplicationFilter { [pscustomobject]@{Program='F:\CLARK-Server\caddy\caddy.exe'} }
            $reports = @($commands | Where-Object { $_ -match 'Get-NetFirewallRule ' })
            $report = [scriptblock]::Create($reports[0])
            $empty = $false
            $output = & $report | Out-String -Width 180
            foreach ($expected in 'CLARK-HTTPS','CLARK-RootCA','443','80','Ethernet','caddy.exe',
                                  '10.1.0.0/24, fd12:3456::/64, fe80::/64') {
                if (!$output.Contains($expected)) { throw "Missing $expected in $output" }
            }
            if ($output.Contains('Other')) { throw 'Unexpected rule' }
            $empty = $true
            if ((& $report 3>&1 | Out-String) -notmatch 'не найдены') { throw 'Missing no-rules warning' }
        """
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", check],
                       input=json.dumps(commands).encode(), check=True, timeout=30)

    def test_wizard_execute_diagnostics(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        readme = (bundle.SERVER / "README.md").read_text(encoding="utf-8")
        guide = html.split('<h3 id="execute-diagnostics">', 1)[1].split('<h2 id="server-update">', 1)[0]
        blocks = dict(re.findall(r'<div data-execute="(\w+)">(.*?)</div>', guide, re.S))
        send = html[html.index(" ['send',0,"):html.index(" ['job',2,")]
        for key in ("client", "station", "address", "server"):
            self.assertIn(f'id="execute-{key}"', guide)
            self.assertIn(f"instructionBlock('execute','{key}')", send)
            self.assertTrue(blocks[key].strip())
        self.assertIn('href="#execute-diagnostics"', html.split('<h2 id="diagnostics">', 1)[1])
        for condition in (".task-launch-start", "station = null", "authorized = false",
                          "canSubmit = true", "omAvailable", "omModels", "readyCount = 0"):
            self.assertIn(condition, blocks["client"])
        self.assertIn('href="#apply-table"', blocks["station"])
        self.assertIn(r'%%DRIVE%%:\CLARK-Server\web\workstations.json', blocks["station"])
        self.assertIn(r'%%DRIVE%%:\ClarkServerInstall\workstations.json', blocks["station"])
        self.assertIn("--check-workstations $live", blocks["station"])
        for field in ("SourceAddress", "RemoteAddress", "TcpTestSucceeded = True", "fe80::",
                      "GetHostAddresses", "Get-NetIPAddress -AddressFamily IPv6", "InterfaceIndex",
                      "station.room", "station.name", "station.lesson", "authorized = true", "canSubmit = true"):
            self.assertIn(field, blocks["address"])
        for protocol in ("-4", "-6"):
            self.assertIn(f"curl.exe {protocol} -sS -w " + r"'\nClient=%{local_ip} Server=%{remote_ip}\n' "
                          "https://%%HOST%%/api/capabilities", blocks["address"])
        self.assertNotIn("исключает из результатов DNS адреса IPv6", blocks["address"])
        for field in ("ClarkCaddy", "ClarkJobApi", "ClarkJobWorker", "Running", "solverAvailable",
                      "solverInstalled", "queueAvailable", "ServerCalculationEnabled", "Deployment = lan"):
            self.assertIn(field, blocks["server"])
        # All diagnostic commands are read-only and identical in both distributed guides.
        commands = re.findall(r'<pre class="powershell"><code>(.*?)</code></pre>', guide, re.S)
        instructions = readme.split('<a id="execute-diagnostics"></a>')[1].split('<a id="server-update"></a>')[0]
        self.assertEqual([unescape(c).replace("%%DRIVE%%", "D").replace("%%HOST%%", "CLARK01")
                          for c in commands], re.findall(r'```powershell\n(.*?)\n```', instructions, re.S))
        for command in commands:
            self.assertNotRegex(command, r"(?i)Set-Content|File\]::Replace|Restart-Service|--insecure| -k\b")

    @unittest.skipUnless(shutil.which("pwsh"), "Requires PowerShell")
    def test_wizard_execute_commands(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        guide = html.split('<h3 id="execute-diagnostics">', 1)[1].split('<h2 id="server-update">', 1)[0]
        commands = [unescape(c).replace("%%DRIVE%%", "F").replace("%%HOST%%", "lab-01")
                    for c in re.findall(r'<pre class="powershell"><code>(.*?)</code></pre>', guide, re.S)]
        check = r"""
            $ErrorActionPreference = 'Stop'
            $commands = [Console]::In.ReadToEnd() | ConvertFrom-Json
            foreach ($text in $commands) { [void][scriptblock]::Create($text) }
            function Get-Content($LiteralPath, [switch]$Raw, $Encoding) {
                if ($LiteralPath -notin 'F:\CLARK-Server\web\appsettings.json','F:\CLARK-Server\worker\appsettings.json') {
                    throw "Unexpected path $LiteralPath"
                }
                '{"JobServer":{"Deployment":"lan","ServerCalculationEnabled":true},"Caddy":{"ProxySecret":"private"}}'
            }
            $code = $commands | Where-Object { $_ -match 'appsettings.json' }
            $rows = & ([scriptblock]::Create($code))
            if (($rows.Component -join ',') -ne 'web,worker') { throw 'Missing component' }
            foreach ($row in $rows) {
                if ($row.Deployment -ne 'lan' -or !$row.ServerCalculationEnabled -or
                    ($row.PSObject.Properties.Name -join ',') -ne 'Component,Deployment,ServerCalculationEnabled') {
                    throw 'Unexpected report'
                }
            }
        """
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", check],
                       input=json.dumps(commands).encode(), check=True, timeout=30)

    def test_wizard_launches_registration_on_the_trusted_server_only(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        admin = html[html.index(" ['manage',0,"):html.index(" ['live',0,")]
        client = html[html.index(" ['register',0,"):html.index(" ['student',2,")]
        self.assertIn("Управление рабочими местами", html)
        self.assertIn('href="https://localhost/api/registration/admin"', admin)
        self.assertIn('href="https://localhost/api/monitor"', html)
        self.assertIn("server()+'/api/registration/admin'", admin)
        self.assertIn("workstation-admin.key", admin)
        self.assertNotIn('type="file"', admin)
        self.assertNotIn('X-Clark-Admin', html)
        self.assertIn('href="https://${h}/api/registration"', client)
        self.assertIn("Зарегистрировать рабочее место", client)
        self.assertNotIn('workstation-admin.key', client)
        for block in (client, admin):
            self.assertIn('target="_blank" rel="noopener noreferrer"', block)
        self.assertIn("h=clientServer()", html)
        self.assertIn('PowerShell на учебном ПК не использует Cookie', html)

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_registration_posts_preserve_same_origin(self):
        html = (bundle.SERVER / "JobServer/Registration.html").read_text(encoding="utf-8")
        api = html[html.index("async function api("):html.index("function displayStatus(")]
        panel = (bundle.SERVER / "JobServer/Administration.html").read_text(encoding="utf-8")
        request = panel[panel.index("async function request("):panel.index("function stopView(")]
        self.assertNotIn("X-Clark-Admin", html)
        js = api + request + """
            import assert from 'node:assert/strict';
            const root = '/api/registration/', key = 'test-key', session = new AbortController();
            let admin;
            for (const action of ['request', 'approve', 'revoke']) {
                admin = action !== 'request';
                globalThis.fetch = async (url, opts) => {
                    assert.equal(url, root + action);
                    assert.equal(opts.method, 'POST');
                    assert.equal(opts.mode, 'same-origin');
                    assert.equal(opts.referrerPolicy, 'same-origin');
                    assert.equal(opts.credentials, 'same-origin');
                    assert.equal(opts.redirect, 'error');
                    assert.equal(opts.headers['X-Clark-Admin'], admin ? key : undefined);
                    return {status:204};
                };
                if (admin) await request(root + action, {payload:{}});
                else await api(action, {});
            }
        """
        subprocess.run(["node", "--input-type=module"], input=js.encode(), check=True, timeout=10)

    def test_wizard_explains_both_queue_actions(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        steps = html[html.index(" ['send',0,"):html.index(" ['maintain',0,")]
        for label in ("расчёт на сервере", "запуск решателя", "запуск OM клиента",
                      "calculationType", "modelica", "omModels", "outputOM", "results.json"):
            self.assertIn(label, steps)
        self.assertNotIn("«серверный расчёт»", steps)
        self.assertIn("CLARK Server 1.9.2", html)

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_wizard_server_is_always_first(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        self.assertNotIn('id="allowLocal"', html)
        example = json.loads((bundle.SERVER / "deployment/workstations.example.json").read_bytes())
        self.assertEqual(example["rooms"][0]["stations"], [
            {"name": "SERVER", "local": True}, {"name": "PC01"}, {"name": "PC02"}])
        functions = html[html.index("const defaults="):html.index("let disk=")]
        functions += html[html.index("const isDns="):html.index("function settings(")]
        js = functions + """
            const assert = require('node:assert/strict');
            const state = defaults();
            const stations = () => stationData().rooms[0].stations;
            const serverPC = {name:'SERVER', local:true};
            assert.deepEqual(stations(), [serverPC]);
            state.peers = 'PC01\\nPC02';
            assert.deepEqual(stations(), [serverPC, {name:'PC01'}, {name:'PC02'}]);
            for (const bad of ['server', 'PC02\\npc02', 'PC01\\npc01 legacy', 'PC.02', 'a b c']) {
                state.peers = bad;
                assert.throws(stations);
            }
            state.local = 'PC01';
            state.peers = 'PC1 labpc7';
            assert.deepEqual(stations(), [{name:'PC01', local:true}, {name:'PC1', dns:'labpc7'}]);
            for (const address of ['fe80::1','fe80::1%12','FE90::A','febf:abcd::1','[fe80::2]']) {
                state.peers = 'PC1 '+address;
                assert.throws(stations, /сетевое имя/);
            }
            state.peers = 'PC1 fd12:3456::42';
            assert.deepEqual(stations()[1], {name:'PC1', ip:'fd12:3456::42'});
            state.local = 'SERVER';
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
    def test_wizard_edits_a_separate_working_table(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        functions = html[html.index("const isDns="):html.index("function cfgTool(")]
        functions += html[html.index("function tableChanges("):html.index("function tablePanel(")]
        js = functions + r"""
            const assert = require('node:assert/strict');
            const state = {host:'LAB-SERVER'};
            const local = {name:'PC01',local:true};
            const other = {room:'B2',group:'Группа',details:'Описание "ПК": 02',
                stations:[{name:'PC1',ip:'192.0.2.15'}]};
            const sample = {schemaVersion:1,rooms:[{room:'A101',lesson:'L01',stations:[local]},other]};
            const raw = JSON.stringify(sample);
            const opened = readTableData(raw);
            assert.deepEqual(JSON.parse(prepareTable(opened).data),sample);
            opened.drafts[0].peers = 'PC2\nPC3 old.example';
            const mixed = prepareTable(opened).data;
            assert.deepEqual(JSON.parse(mixed).rooms[0].stations, [local,{name:'PC2'},{name:'PC3',dns:'old.example'}]);
            assert.equal(prepareTable(readTableData(mixed)).data,mixed);
            assert.throws(()=>readTableData(raw.replace('"local":true','"local":true,"ip":"192.0.2.27"')));
            opened.drafts[0].peers = 'PC1 labpc7';
            const result = JSON.parse(prepareTable(opened).data);
            assert.deepEqual(result.rooms[0].stations,[local,{name:'PC1',dns:'labpc7'}]);
            assert.deepEqual(result.rooms[1],other);
            assert.deepEqual(opened.source,sample);
            opened.drafts[0].lesson = 'L02';
            assert.equal(JSON.parse(prepareTable(opened).data).rooms[0].lesson,'L02');
            const legacy=readTableData(raw.replace('192.0.2.15','fe80::1'));
            assert.throws(()=>prepareTable(legacy), /сетевое имя/);
            legacy.drafts[1].peers='PC1 labpc8';
            assert.deepEqual(JSON.parse(prepareTable(legacy).data).rooms[1],
                {...other,stations:[{name:'PC1',dns:'labpc8'}]});
            for(const line of ['PC01 labpc7','PC1 192.0.2.15','PC1 labpc7\nPC2 LABPC7','PC1 fe80::1%5']){
                opened.drafts[0].peers=line;
                assert.throws(()=>prepareTable(opened));
            }
            for(const bad of ['{}',raw.replace('"room":','"room":"OTHER","room":'),
                raw.replace('"ip":','"dns":'),raw.replace('"B2"','"a101"'),raw.replace('"local":true','"local":false')]){
                assert.throws(()=>readTableData(bad));
            }
            const script = tableChanges('root','setup','A'.repeat(64),'B'.repeat(64));
            for(const guard of ['--check-workstations $next','Get-FileHash -LiteralPath $live',
                                'Get-FileHash -LiteralPath $next','A'.repeat(64),'B'.repeat(64)]){
                assert.ok(script.includes(guard) && script.indexOf(guard)<script.indexOf('[IO.File]::Replace'));
            }
            assert.throws(()=>tableChanges('root','setup','wrong',''));
        """
        subprocess.run(["node"], input=js.encode(), check=True, timeout=10)

    @unittest.skipUnless(shutil.which("node"), "Requires Node.js")
    def test_wizard_opens_table_with_standard_file_input(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        for field in ('id="openTable"', 'id="reloadTable"', 'id="saveTable"', 'id="edit-table"'):
            self.assertIn(field, html)
        picker, = re.findall(r'<input\b[^>]*id="tableFile"[^>]*>', html)
        self.assertIn('type="file"', picker)
        self.assertIn('.json', picker)
        self.assertFalse('showOpenFilePicker' in html or 'pickTableAgain' in html)
        functions = html[html.index("const isDns="):html.index("function cfgTool(")]
        functions += html[html.index("function tableChanges("):html.index("const trustBase=")]
        events = html[html.index("document.addEventListener('change'"):html.index("window.addEventListener('beforeunload'")]
        js = functions + r"""
            import assert from 'node:assert/strict';
            import {createHash, webcrypto} from 'node:crypto';
            globalThis.crypto ??= webcrypto;
            const state = {host:'AMD',checked:{}}, disk = 'D', hint = String, esc = String, ps = String, ico = String;
            const events = {}, elements = {}, document = {addEventListener: (key, fn) => events[key]=fn};
            let downloaded, pending, selections = 0;
            const $ = id => elements[id] ??= {
                id, dataset:{}, matches:()=>false, closest(){return this;}, scrollIntoView(){},
                replaceChildren(){this.innerHTML='';}
            };
            const download = (name, data) => {downloaded={name,data};};
            const input = $('tableFile');
            input.click = () => {selections++;};
        """ + events + r"""
            const read = openTable;
            openTable = file => pending = read(file);
            const local = {name:'PC01',local:true};
            const raw = JSON.stringify({schemaVersion:1,rooms:[{room:'A101',lesson:'L01',stations:[local]}]});
            const file = Object.assign(new Blob([raw]), {name:'workstations.json'});
            for (const id of ['openTable','reloadTable']) {
                let focused = false, scrolled = false;
                $('draft0').focus = () => focused=true;
                $('draft0').scrollIntoView = () => scrolled=true;
                events.click({target:$(id)});
                assert.equal(selections, id==='openTable' ? 1 : 2);
                assert.ok(!input.value,'same file can be selected again');
                input.value = file.name;
                input.files = [file];
                events.change({target:input});
                await pending;
                assert.ok(focused && scrolled, $('tableStatus').innerHTML || id);
                if (id==='openTable') {
                    assert.match($('tableEditor').innerHTML,/Правка копии/);
                    assert.match($('tableEditor').innerHTML,/Учебные ПК · A101/);
                    assert.equal(working.drafts[0].peers,'');
                    events.input({target:{dataset:{peers:'0'},value:'PC1 lab-pc1'}});
                }
            }
            assert.match($('tableEditor').innerHTML,/PC1 lab-pc1/);
            assert.equal(working.dirty,true);
            await saveTable();
            assert.equal(downloaded.name,'next.json');
            assert.deepEqual(JSON.parse(downloaded.data).rooms[0].stations,[local,{name:'PC1',dns:'lab-pc1'}]);
            assert.deepEqual(working.source,JSON.parse(raw));
            for (const data of [raw,downloaded.data]) {
                const digest = createHash('sha256').update(data).digest('hex').toUpperCase();
                assert.ok($('applyCopy').innerHTML.includes(digest));
            }
        """
        subprocess.run(["node", "--input-type=module"], input=js.encode(), check=True, timeout=10)

    @unittest.skipUnless(shutil.which("node") and shutil.which("pwsh"), "Requires Node.js and PowerShell")
    def test_wizard_table_replacement_checks_both_files(self):
        html = (bundle.SERVER / bundle.WIZARD).read_text(encoding="utf-8")
        code = html[html.index("function tableChanges("):html.index("let working=")]
        before, after = b"existing", b"prepared"
        hashes = [hashlib.sha256(data).hexdigest().upper() for data in (before, after)]
        js = code + f"process.stdout.write(tableChanges('root','setup','{hashes[0]}','{hashes[1]}'))"
        script = subprocess.check_output(["node"], input=js.encode(), timeout=10).decode()
        # Substitute the JobServer preflight and use only temporary local fixture paths.
        script = script.replace(r"& 'root\web\JobServer.exe' --check-workstations $next", "$LASTEXITCODE = $code")
        script = script.replace(r"root\web", str(self.root)).replace("setup", str(self.root))
        if sys.platform != 'win32':
            script = script.replace("\\", "/")
        live, next_file = self.root / "workstations.json", self.root / "next.json"
        for old, new, code in [(b"stale", after, 0), (before, b"wrong", 0), (before, after, 2), (before, after, 0)]:
            live.write_bytes(old)
            next_file.write_bytes(new)
            result = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command",
                                     f"$code = {code}\n" + script], capture_output=True, timeout=20)
            if old != before or new != after or code:
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(live.read_bytes(), old)
                self.assertEqual(next_file.read_bytes(), new)
            else:
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(live.read_bytes(), after)
                self.assertEqual([p.read_bytes() for p in self.root.glob("workstations-*.bak")], [before])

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
            for guide in (quick, z.read("README.md").decode(), unescape(z.read(wizard).decode())):
                self.assertIn("Старые копии удаляются вручную", guide)
                for folder in ("n-<код>", "bak-<код>", "g-<код>", "www-bak-<код>"):
                    self.assertIn(folder, guide)
                self.assertNotIn("до их явного удаления администратором", guide)
            self.assertIn("-SelectNetwork", quick)
            self.assertIn(r".\Install-ClarkTrust.ps1", quick)
            self.assertNotRegex(quick, r"(?m)^#|<a id=|```")
            for help_file in ("START.txt", "README.md"):
                help_text = z.read(help_file).decode("utf-8-sig")
                for name in (*bundle.SETUP, bundle.ARCHIVE, bundle.ARCHIVE + ".sha256"):
                    self.assertIn(bundle.DOWNLOAD + "/" + name, help_text)
                self.assertIn(r"D:\ClarkServerInstall", help_text)
            metadata = json.loads(z.read("server-bundle.json"))
            self.assertEqual(metadata["jobServer"], "1.9.2")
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
