# Downloads (once) and serves Huihui-Qwen4-35B-A3B-abliterated on http://127.0.0.1:8080/v1
#
#   .\start-model.ps1 -Check    show the plan; download and start nothing
#   .\start-model.ps1           download what is missing, then serve (leave the window open)
#   .\start-model.ps1 -Test     from a second window: check tool calling and speed
#   -Vision adds image input, -Draft turns on speculative decoding (no faster on this PC)
param(
    [switch]$Check, [switch]$Test, [switch]$Vision, [switch]$Draft,
    [int]$Port = 8080, [int]$Ctx = 8192,
    [string]$ModelDir = 'C:\AI-models'   # the NVMe drive: 3-4x faster than D: (SATA)
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Build = 'b13171'
$Engine = "$PSScriptRoot\engine-$Build"
$Server = "$Engine\llama-server.exe"
$Release = "https://github.com/ggml-org/llama.cpp/releases/download/$Build"
$Zips = @(
    @{ Name = "llama-$Build-bin-win-cuda-12.4-x64.zip"; Sha = 'eeb76673d161f9711eccc069628d922ed2e21447f9204908a8b51c48bf07207b' }
    @{ Name = 'cudart-llama-bin-win-cuda-12.4-x64.zip'; Sha = '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6' }
)
$Base = 'mradermacher/Huihui-Qwen4-35B-A3B-abliterated'
$Model = @{ Repo = "$Base-i1-GGUF"; Name = 'Huihui-Qwen4-35B-A3B-abliterated.i1-IQ4_XS.gguf' }
$Eyes = @{ Repo = "$Base-GGUF"; Name = 'Huihui-Qwen4-35B-A3B-abliterated.mmproj-Q8_0.gguf' }

# Downloads to a .part file (resumable) and renames it only once the hash matches.
function Get-Verified([string]$Url, [string]$Path, [string]$Sha) {
    if (Test-Path $Path) { return }
    Write-Host "downloading $(Split-Path $Path -Leaf)"
    # Several connections at once: a single one was 60x slower from Hugging Face.
    if ($Url -match '^https://huggingface\.co/(.+)/resolve/main/(.+)$') {
        & hf download $Matches[1] $Matches[2] --local-dir (Split-Path $Path)
        if ($LASTEXITCODE -ne 0) { throw 'download failed; run again to resume' }
        if ((Get-FileHash $Path -Algorithm SHA256).Hash -ne $Sha) { Remove-Item $Path; throw "hash mismatch for $Path" }
        return
    }
    & curl.exe -fL --retry 10 --retry-delay 5 -C - -o "$Path.part" $Url
    if ($LASTEXITCODE -ne 0) { throw "download failed (curl $LASTEXITCODE); run again to resume" }
    Write-Host 'checking hash'
    if ((Get-FileHash "$Path.part" -Algorithm SHA256).Hash -ne $Sha) {
        Remove-Item "$Path.part"
        throw "hash mismatch for $Path; run again to download it fresh"
    }
    Move-Item "$Path.part" $Path
}

function Get-HfFile($File) {
    $path = Join-Path $ModelDir $File.Name
    if (-not (Test-Path $path)) {
        $info = (Invoke-RestMethod "https://huggingface.co/api/models/$($File.Repo)/tree/main") | Where-Object path -eq $File.Name
        if (-not $info) { throw "$($File.Name) is not in $($File.Repo)" }
        Get-Verified "https://huggingface.co/$($File.Repo)/resolve/main/$($File.Name)" $path $info.lfs.oid
    }
    $path
}

if ($Test) {
    $body = @{
        model = 'qwen4'; max_tokens = 2048
        messages = @(@{ role = 'user'; content = 'You have 3 oak logs and nothing else. Take the first step toward a wooden pickaxe.' })
        tools = @(@{ type = 'function'; function = @{
            name = 'craft'; description = 'Craft an item from the inventory'
            parameters = @{ type = 'object'; required = @('item', 'count'); properties = @{ item = @{ type = 'string' }; count = @{ type = 'integer' } } }
        } })
    } | ConvertTo-Json -Depth 10
    $r = Invoke-RestMethod "http://127.0.0.1:$Port/v1/chat/completions" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 600
    $call = $r.choices[0].message.tool_calls
    if ($call) { "tool call OK: $($call[0].function.name) $($call[0].function.arguments)" }
    else { "NO TOOL CALL. Reply: $($r.choices[0].message.content)" }
    "speed: prompt {0:N1} tok/s, output {1:N1} tok/s" -f $r.timings.prompt_per_second, $r.timings.predicted_per_second
    return
}

# 8 GB card: everything but the experts goes on the GPU (about 4 GB with a 16K context). The experts stay in
# RAM, and leftover VRAM caches the busiest ones. The 10.7 GB n-gram table is read from disk on demand.
$freeVram = [int](& nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | Select-Object -First 1)
$freeRam = [int](Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableMBytes
$cache = 0 # no expert cache in VRAM: the card is shared with other apps, and the bot asks the model only a few times an hour

$serverArgs = @(
    '-m', (Join-Path $ModelDir $Model.Name), '--alias', 'qwen4', '--host', '127.0.0.1', '--port', $Port,
    '-c', $Ctx, '-np', 1, '-t', 5, '--jinja',
    '-fit', 'off', '-ngl', 99, '--cpu-moe', '--moe-cache-mib', $cache,
    '--load-mode', 'mmap', '--lazy-mode', 'on', '-ot', 'per_layer_token_embd=CPU'
)
if ($Draft) { $serverArgs += '--spec-type', 'draft-mtp', '--spec-draft-n-max', 1 }
if ($Vision) { $serverArgs += '--mmproj', (Join-Path $ModelDir $Eyes.Name), '--no-mmproj-offload' }

Write-Host "free VRAM $freeVram MB (expert cache $cache MB), free RAM $freeRam MB (experts use about 17000)"
if ($freeRam -lt 17000) { Write-Host 'LOW RAM: it will still run, but more slowly, rereading experts from the SSD.' -ForegroundColor Yellow }
Write-Host "llama-server $($serverArgs -join ' ')"
if ($Check) { return }

New-Item -ItemType Directory -Force $ModelDir, $Engine | Out-Null
if (-not (Test-Path "$Engine\ready")) {
    foreach ($z in $Zips) {
        Get-Verified "$Release/$($z.Name)" "$Engine\$($z.Name)" $z.Sha
        Expand-Archive "$Engine\$($z.Name)" $Engine -Force
        Remove-Item "$Engine\$($z.Name)"
    }
    if (-not (Test-Path $Server)) { throw "llama-server.exe is not in $Engine after unpacking" }
    New-Item -ItemType File "$Engine\ready" | Out-Null
}
Get-HfFile $Model | Out-Null
if ($Vision) { Get-HfFile $Eyes | Out-Null }

& $Server @serverArgs
