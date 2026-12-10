$ErrorActionPreference = 'Stop'

function Get-ComfyPythonCandidates([string] $PackRoot) {
    $installation = Get-Item -LiteralPath $PackRoot
    while ($installation -and !(Test-Path -LiteralPath (Join-Path $installation.FullName 'folder_paths.py') -PathType Leaf)) {
        $installation = $installation.Parent
    }
    if (!$installation) { return }

    foreach ($directory in @($installation.FullName, $installation.Parent.FullName)) {
        foreach ($relative in @('python_embeded\python.exe', '.venv\Scripts\python.exe', 'venv\Scripts\python.exe')) {
            $candidate = Join-Path $directory $relative
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { $candidate }
        }
    }
}

function Select-ComfyPython([string] $PackRoot) {
    $candidates = @(Get-ComfyPythonCandidates $PackRoot)
    for ($index = 0; $index -lt $candidates.Count; $index++) {
        Write-Host ("  {0}. {1}" -f ($index + 1), $candidates[$index])
    }
    Write-Host '  B. Browse for the Python executable that runs ComfyUI'
    Write-Host '  Q. Quit'
    do {
        $selection = (Read-Host 'Select ComfyUI Python').Trim()
        if ($selection -eq 'Q') { return }
        $number = 0
        if ([int]::TryParse($selection, [ref]$number) -and $number -ge 1 -and $number -le $candidates.Count) {
            return $candidates[$number - 1]
        }
        if ($selection -eq 'B') {
            $dialog = New-Object System.Windows.Forms.OpenFileDialog
            try {
                $dialog.Title = 'Choose the Python executable that launches ComfyUI'
                $dialog.Filter = 'Python executable|python.exe|Executables|*.exe'
                if ($dialog.ShowDialog() -eq 'OK') { return $dialog.FileName }
            } finally { $dialog.Dispose() }
        }
    } while ($true)
}

function Select-UserDirectory([string] $Description, [string] $InitialFolder) {
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    try {
        $dialog.Description = $Description
        $dialog.ShowNewFolderButton = $true
        if (Test-Path -LiteralPath $InitialFolder -PathType Container) {
            $dialog.SelectedPath = $InitialFolder
        }
        if ($dialog.ShowDialog() -eq 'OK') { return $dialog.SelectedPath }
    } finally { $dialog.Dispose() }
}

function Invoke-FolderSetup([string] $Python, [string] $PackRoot, [string] $Action,
                            [string] $Key = '-', [string] $Folder = '-') {
    $code = @"
import importlib.util
import json
from pathlib import Path
import sys

pack, action, key, folder = sys.argv[1:]
source = Path(pack) / "nodes" / "utils" / "paths.py"
spec = importlib.util.spec_from_file_location("dirtybirds_setup_paths", source)
paths = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paths)

if action == "root":
    destination = Path(folder)
    for name in paths.USER_FOLDER_NAMES.values():
        (destination / name).mkdir(parents=True, exist_ok=True)
    for kind, name in paths.USER_FOLDER_NAMES.items():
        paths.set_user_folder(kind, str(destination / name))
elif action == "one":
    paths.set_user_folder(key, folder)
elif action == "reset":
    root = Path(paths.user_files_dir())
    for name in paths.USER_FOLDER_NAMES.values():
        (root / name).mkdir(parents=True, exist_ok=True)
    for kind in paths.USER_FOLDER_NAMES:
        paths.set_user_folder(kind, None)
elif action == "keep":
    for kind in paths.USER_FOLDER_NAMES:
        Path(paths.user_folder(kind)).mkdir(parents=True, exist_ok=True)
elif action != "show":
    raise ValueError("Unknown folder setup action.")

print(json.dumps({
    kind: {"name": name, "path": paths.user_folder(kind)}
    for kind, name in paths.USER_FOLDER_NAMES.items()
}))
"@
    $result = $code | & $Python -B - $PackRoot $Action $Key $Folder
    if ($LASTEXITCODE -ne 0) { throw 'DirtyBirds folder setup failed. See the Python error above.' }
    return ($result | ConvertFrom-Json)
}

function Show-UserFolders($Folders) {
    foreach ($property in $Folders.PSObject.Properties) {
        Write-Host ('  {0}: {1}' -f $property.Value.name, $property.Value.path)
    }
}

function Start-DirtyBirdsSetup([string] $PackRoot) {
    Add-Type -AssemblyName System.Windows.Forms
    Write-Host 'DirtyBirds Playhouse setup'
    $python = Select-ComfyPython $PackRoot
    if (!$python) { return }

    Write-Host "Selected: $python"
    if ((Read-Host 'Install dependencies with this Python? [Y/n]') -match '^(|y|yes)$') {
        & $python -m pip install -r (Join-Path $PackRoot 'requirements.txt')
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Check the pip output above.' }
    }

    while ($true) {
        Write-Host ''
        Write-Host 'Current DirtyBirds folders'
        $folders = Invoke-FolderSetup $python $PackRoot 'show'
        Show-UserFolders $folders
        Write-Host ''
        Write-Host '  1. Keep these paths and create any missing folders'
        Write-Host '  2. Browse for one user folder and create all three subfolders'
        Write-Host '  3. Browse for individual folders'
        Write-Host '  4. Reset to node-pack defaults'
        Write-Host '  5. Finish'
        switch ((Read-Host 'Choose an option [5]').Trim()) {
            '1' {
                $null = Invoke-FolderSetup $python $PackRoot 'keep'
                Write-Host 'Current folders are ready.'
            }
            '2' {
                $selected = Select-UserDirectory 'Choose the parent for all DirtyBirds user folders' $PackRoot
                if ($selected) { $null = Invoke-FolderSetup $python $PackRoot 'root' '-' $selected }
            }
            '3' {
                foreach ($property in $folders.PSObject.Properties) {
                    $selected = Select-UserDirectory "Choose $($property.Value.name) (Cancel to keep the current folder)" $property.Value.path
                    if ($selected) { $null = Invoke-FolderSetup $python $PackRoot 'one' $property.Name $selected }
                }
            }
            '4' {
                if ((Read-Host 'Reset all three folder paths? [y/N]') -match '^(y|yes)$') {
                    $null = Invoke-FolderSetup $python $PackRoot 'reset'
                    Write-Host 'Default folders are ready.'
                }
            }
            { $_ -in '', '5' } { Write-Host 'Setup complete. Restart ComfyUI if it is open.'; return }
            default { Write-Host 'Choose a number from 1 to 5.' }
        }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    try {
        Start-DirtyBirdsSetup $PSScriptRoot
    } catch {
        Write-Error $_ -ErrorAction Continue
        exit 1
    }
}
