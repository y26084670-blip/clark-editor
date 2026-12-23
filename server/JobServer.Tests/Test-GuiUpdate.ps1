#Requires -Version 5.1
# Только временное дерево и подмена загрузки. Сеть и службы не используются.
. (Join-Path $PSScriptRoot '../deployment/Update-ClarkGui.ps1') -Drive D
$root = Join-Path ([IO.Path]::GetTempPath()) ('gui-tests-' + [guid]::NewGuid().ToString('N'))
$site = Join-Path $root 'www'
$feed = Join-Path $root 'feed'

function Receive-GuiFile([string] $Url, [string] $File, [long] $Limit) {
    if ($Url -cmatch '^https://y26084670-blip\.github\.io/(clark-(editor|viewer))/clark-release\.json$') {
        $path = Join-Path $feed "$($Matches[1])/clark-release.json"
    }
    elseif ($Url -cmatch '^https://github\.com/y26084670-blip/(clark-(editor|viewer))/releases/download/gui-v(5\.\d+\.\d+)/(CLARK-(Editor|Viewer)\.zip)$') {
        $folder = Join-Path $feed $Matches[1]
        $manifest = [IO.File]::ReadAllText((Join-Path $folder 'clark-release.json')) | ConvertFrom-Json
        if ($manifest.version -cne $Matches[3] -or $manifest.file -cne $Matches[4]) { throw 'Wrong asset URL' }
        $path = Join-Path $folder $Matches[4]
    }
    else { throw 'Unexpected URL' }
    [IO.File]::Copy($path, $File)
}
function Check($Condition, $Label) {
    if (!$Condition) { throw "FAILED $Label" }
    Write-Output "PASS $Label"
}
function Reject([scriptblock] $Work, $Label) {
    try { & $Work | Out-Null }
    catch { Write-Output "PASS $Label"; return }
    throw "Accepted: $Label"
}
function Test-SiteAccess([string] $Folder, [switch] $Initialize) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $account = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($part in '.', 'clark-editor', 'clark-viewer') {
        $path = Join-Path $Folder $part
        $acl = Get-Acl -LiteralPath $path
        $protected = $part -eq 'clark-editor'
        if ($Initialize) {
            $acl.SetAccessRuleProtection($protected, $true)
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                $account, 'ReadAndExecute', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
            Set-Acl -LiteralPath $path -AclObject $acl
            continue
        }
        $explicit = $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
            Where-Object { $_.IdentityReference.Value -eq $account.Value -and $_.AccessControlType -eq 'Allow' -and
                ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ExecuteFile) }
        Check ($explicit -and $acl.AreAccessRulesProtected -eq $protected) "preserve explicit ACL and inheritance for $part"
    }
}

function Make-Release($Product, $Version) {
    $id = $Product.ToLowerInvariant()
    $app = "clark-$id"
    $folder = Join-Path $feed $app
    $source = Join-Path $folder 'dist'
    [void] [IO.Directory]::CreateDirectory($source)
    $info = @{ component = $id; base = "/$app/"; version = $Version }
    [IO.File]::WriteAllText((Join-Path $source 'clark-gui.json'), ($info | ConvertTo-Json))
    [IO.File]::WriteAllText((Join-Path $source 'index.html'), $Version)
    if ($Product -eq 'Editor') {
        [IO.File]::WriteAllText((Join-Path $source 'clark-deployment.json'), '{"deployment":"internet"}')
    }
    $info.file = "CLARK-$Product.zip"
    $zip = Join-Path $folder $info.file
    [IO.File]::Delete($zip)
    [IO.Compression.ZipFile]::CreateFromDirectory($source, $zip)
    $info.sha256 = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    $info.bytes = (Get-Item -LiteralPath $zip).Length
    [IO.File]::WriteAllText((Join-Path $folder 'clark-release.json'), ($info | ConvertTo-Json))
}
try {
    $origin = 'https://github.com/y26084670-blip/clark-editor/releases/download/gui-v5.0.0/CLARK-Editor.zip'
    $asset = 'https://release-assets.githubusercontent.com/asset?signature=abcd'
    foreach ($allowed in $asset, 'https://objects.githubusercontent.com/asset') {
        Check ((Get-ReleaseAssetUri $origin $allowed).AbsoluteUri -ceq $allowed) 'GitHub asset redirect'
    }
    Reject { Get-ReleaseAssetUri 'https://y26084670-blip.github.io/clark-editor/clark-release.json' $asset } 'no Pages redirect'
    Reject { Get-ReleaseAssetUri $asset $asset } 'no second redirect'
    foreach ($target in 'http://objects.githubusercontent.com/x', 'https://objects.githubusercontent.com.invalid/x',
        'https://user@release-assets.githubusercontent.com/x', 'https://objects.githubusercontent.com:8080/x', '/x') {
        Reject { Get-ReleaseAssetUri $origin $target } "unexpected redirect $target"
    }
    [void] [IO.Directory]::CreateDirectory($site)
    foreach ($product in 'Editor', 'Viewer') {
        Make-Release $product '5.0.0'
        $name = 'clark-' + $product.ToLowerInvariant()
        Copy-Item -LiteralPath (Join-Path $feed "$name/dist") -Destination (Join-Path $site $name) -Recurse
    }
    Test-SiteAccess $site -Initialize
    $homePage = Join-Path $site 'clark-editor/index.html'
    $job = Join-Path $root 'jobs/data'
    [void] [IO.Directory]::CreateDirectory((Join-Path $root 'jobs'))
    [IO.File]::WriteAllText($job, 'ok')
    Make-Release Editor '5.1.0'
    Update-GuiTree $root $false | Out-Null
    Check ([IO.File]::ReadAllText($homePage) -eq '5.0.0') 'check only'
    $zip = Join-Path $feed 'clark-viewer/CLARK-Viewer.zip'
    $bytes = [IO.File]::ReadAllBytes($zip)
    $bytes[0] = $bytes[0] -bxor 1
    [IO.File]::WriteAllBytes($zip, $bytes)
    Reject { Update-GuiTree $root $true } 'second package checksum'
    Check ([IO.File]::ReadAllText($homePage) -eq '5.0.0') 'no partial update'
    Test-SiteAccess $site
    $legacy = Join-Path $root 'www-bak-01234567'
    [void] [IO.Directory]::CreateDirectory($legacy)
    [IO.File]::WriteAllText((Join-Path $legacy 'prior'), 'untouched')
    Make-Release Viewer '5.0.1'
    Update-GuiTree $root $true | Out-Null
    Check ([IO.File]::ReadAllText($homePage) -eq '5.1.0') 'Editor'
    Check ([IO.File]::ReadAllText((Join-Path $site 'clark-viewer/index.html')) -eq '5.0.1') 'Viewer'
    Check ([IO.File]::ReadAllText((Join-Path $site 'clark-editor/clark-deployment.json')) -eq '{"deployment":"lan"}') 'LAN profile'
    Check ([IO.File]::ReadAllText($job) -eq 'ok') 'jobs remain unchanged'
    Test-SiteAccess $site
    Update-GuiTree $root $true | Out-Null
    Check (@(Get-ChildItem -LiteralPath $root -Directory -Filter 'www-bak-*').Length -eq 1 -and
        [IO.File]::ReadAllText((Join-Path $legacy 'prior')) -eq 'untouched') 'only the previous unrelated copy remains'
    $keep = $false
    Reject { Switch-GuiSite $site (Join-Path $root 'missing') $legacy @{} ([ref] $keep) } 'occupied backup path'
    Check (!$keep -and [IO.File]::ReadAllText((Join-Path $legacy 'prior')) -eq 'untouched') 'first move failed without switching'
    Reject { Switch-GuiSite $site (Join-Path $root 'missing') (Join-Path $root 'rollback') @{} ([ref] $keep) } 'failed directory switch'
    Check (!$keep -and [IO.File]::ReadAllText($homePage) -eq '5.1.0') 'old site restored'
    Test-SiteAccess $site

    # Повреждение после переключения должно вернуть оба приложения.
    Make-Release Editor '5.1.1'
    $live = $site
    $verify = (Get-Command Confirm-GuiSite).ScriptBlock
    foreach ($fault in 'clark-editor/index.html', 'clark-viewer/index.html', 'clark-editor/clark-deployment.json',
                          'clark-editor/clark-gui.json', 'clark-viewer/clark-gui.json') {
        Reject {
            function Confirm-GuiSite($Site, $Releases) {
                if ($Site -eq $live) {
                    $path = Join-Path $Site $fault
                    if ($fault.EndsWith('index.html')) { [IO.File]::WriteAllText($path, '') }
                    elseif ($fault.EndsWith('clark-deployment.json')) {
                        [IO.File]::WriteAllText($path, '{"deployment":"internet"}')
                    }
                    else {
                        $meta = [IO.File]::ReadAllText($path) | ConvertFrom-Json
                        $meta.version = '5.0.0'
                        [IO.File]::WriteAllText($path, ($meta | ConvertTo-Json))
                    }
                }
                & $verify $Site $Releases
            }
            Update-GuiTree $root $true
        } "post-switch check $fault"
        Check ([IO.File]::ReadAllText($homePage) -eq '5.1.0' -and
            [IO.File]::ReadAllText((Join-Path $site 'clark-viewer/index.html')) -eq '5.0.1' -and
            @(Get-ChildItem -LiteralPath $root -Directory -Filter 'www-bak-*').Length -eq 1 -and
            @(Get-ChildItem -LiteralPath $root -Directory -Filter 'g-*').Length -eq 0) "rollback $fault"
    }

    [IO.File]::WriteAllText((Join-Path $site 'custom.txt'), 'private')
    $messages = @(Update-GuiTree $root $true 3>&1)
    $retained = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'www-bak-*' | Where-Object { $_.FullName -ne $legacy })
    Check ($retained.Length -eq 1 -and $retained[0].Name -cmatch '^www-bak-[0-9a-f]{8}$' -and
        ($messages -join ' ').Contains($retained[0].FullName) -and
        [IO.File]::ReadAllText((Join-Path $retained[0].FullName 'custom.txt')) -eq 'private' -and
        [IO.File]::ReadAllText($homePage) -eq '5.1.1') 'cleanup warns but never rolls back a healthy site'

    $scratch = Join-Path $root 'link-test'
    [void] [IO.Directory]::CreateDirectory($scratch)
    $link = Join-Path $scratch 'nested'
    $type = if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) { 'Junction' } else { 'SymbolicLink' }
    [void] (New-Item -ItemType $type -Path $link -Target (Join-Path $root 'jobs'))
    Remove-GuiTemporaryDirectory $scratch 3>$null
    Check ((Test-Path -LiteralPath $link) -and [IO.File]::ReadAllText($job) -eq 'ok') 'cleanup refuses nested links'
    if ($type -eq 'Junction') { [IO.Directory]::Delete($link) } else { [IO.File]::Delete($link) }

    Make-Release Editor '5.0.2'
    Reject { Update-GuiTree $root $true } 'downgrade'
    Make-Release Editor '6.0.0'
    Reject { Update-GuiTree $root $true } 'incompatible major'
    $lock = [IO.File]::Open((Join-Path $root 'gui-update.lock'), 'Open', 'ReadWrite', 'None')
    try { Reject { Update-GuiTree $root $false } 'single updater' }
    finally { $lock.Dispose() }
    foreach ($name in '../escape', '/absolute', 'x\file', 'c:stream', 'dir/../x', 'dir//x', 'aux.txt') {
        [IO.File]::Delete($zip)
        $test = [IO.Compression.ZipFile]::Open($zip, 'Create')
        try { [void] $test.CreateEntry($name) }
        finally { $test.Dispose() }
        Reject { Expand-GuiPackage $zip (Join-Path $root 'scratch') } "unsafe path $name"
    }

    # Блокируем обратный перенос. Должны сохраниться обе папки с одним кодом.
    Make-Release Editor '5.1.2'
    Make-Release Viewer '5.0.1'
    $message = ''
    try {
        & {
            function Confirm-GuiSite($Site, $Releases) {
                if ($Site -eq $live) {
                    $stage = Get-ChildItem -LiteralPath $root -Directory -Filter 'g-*'
                    [void] [IO.Directory]::CreateDirectory((Join-Path $stage.FullName 'www'))
                    throw 'post-switch failure'
                }
                & $verify $Site $Releases
            }
            Update-GuiTree $root $true | Out-Null
        }
    }
    catch { $message = $_.Exception.Message }
    $stage = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'g-*')
    Check ($stage.Length -eq 1) 'unfinished rollback retains staging directory'
    $saved = Join-Path $root ('www-bak-' + $stage[0].Name.Substring(2))
    Check ($message.Contains('post-switch failure') -and $message.Contains($stage[0].FullName) -and
        $message.Contains($saved) -and [IO.File]::ReadAllText((Join-Path $saved 'clark-editor/index.html')) -eq '5.1.1' -and
        [IO.File]::ReadAllText($job) -eq 'ok') 'unfinished rollback identifies both paths and preserves previous site'
}
finally { [IO.Directory]::Delete($root, $true) }
