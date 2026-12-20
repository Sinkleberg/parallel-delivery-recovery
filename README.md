# Parallel delivery recovery

![Seven workers and 2,052 inventory adjustments. A full replay produced zero additional stock changes.](evidence/cover.png)

I tested real Node worker processes against a separate .NET 8 inventory receiver and forced one worker to stop after the receiver acknowledged a committed stock change. A replacement worker reclaimed the delivery and reused its receipt, so the stock changed once. The full run reconciled 2,052 effects by tenant, event key, SKU and signed quantity, and replaying all 2,052 added zero effects.

![Measured worker crash and replay swimlane](evidence/parallel-delivery.png)

[Open the interactive report](index.html) · [View the buyer image](evidence/parallel-delivery.png) · [Inspect the captured results](evidence/result.json)

## What the test measured

| Measurement | Pilot | Full run |
| --- | ---: | ---: |
| Regular fixture jobs | 40 | 2,048 |
| Primary logical jobs with controls | 47 | 2,055 |
| Unique inventory effects | 44 | 2,052 |
| All attempts, including full replay | 94 | 4,110 |
| Extra effects during full replay | 0 | 0 |

Two separate workers reached the receiver together and submitted the same effect key. Their responses reported one applied effect and one reused receipt. Changing the payload under a previously accepted key got HTTP 409 and no additional stock change. A separate tenant returned HTTP 503 and stopped after three attempts. During the full run, 55 healthy deliveries completed while the slow tenant's request was open.

For the interrupted delivery, the controller read the committed receiver row and the still-leased job before terminating its actual worker process. The replacement reclaimed the elapsed lease, rejected the prior token, reused the same receiver receipt, and marked the job done. Both databases were read independently after the run. Replaying all accepted keys left the full effect and inventory digests unchanged.

## Five-minute check

1. In **Crash & recovery**, select **Process stopped** and **New lease acquired**. Confirm the local job was still leased after the receiver committed the seven-unit increase.
2. In **Parallel workers**, check the two overlapping requests and the healthy deliveries completed during the separate slow request. The worker total includes replacements and replay processes.
3. In **Full replay**, compare the pilot and full run. Examine the receipt's matching before and after hashes and the count of new effects.

## Reproduce the experiment

Use Windows with the system SQLite library, .NET 8 SDK/runtime, Node 24 with native SQLite and TypeScript type stripping, and Python 3.11 or newer. The project clears NuGet package sources. Run from this directory with an existing writable scratch location. Choose new paths for each run. The build and both SQLite databases belong in scratch.

```powershell
$scratch = 'E:/path-to-your-own-existing-scratch'
$obj = Join-Path $scratch 'obj'
$bin = Join-Path $scratch 'bin'
$dotnet = (Get-Command dotnet).Source

& $dotnet restore --configfile NuGet.Config "-p:BaseIntermediateOutputPath=$obj/" -p:NuGetAudit=false
if ($LASTEXITCODE) { throw 'Restore failed' }
& $dotnet build --no-restore "-p:BaseIntermediateOutputPath=$obj/" "-p:OutputPath=$bin/" -m:1 -nodeReuse:false -p:UseSharedCompilation=false
if ($LASTEXITCODE) { throw 'Build failed' }

$dll = Join-Path $bin 'ParallelDelivery.dll'
$small = Join-Path $scratch 'pilot'
$large = Join-Path $scratch 'full'
node --no-warnings exercise.mts $dotnet $dll $small 40
if ($LASTEXITCODE) { throw 'Pilot failed' }
python -B verify.py "$small/result.json" --database $small
if ($LASTEXITCODE) { throw 'Pilot control failed' }
node --no-warnings exercise.mts $dotnet $dll $large 2048
if ($LASTEXITCODE) { throw 'Full run failed' }
python -B verify.py "$large/result.json" --database $large
node --no-warnings --test outbox.test.mts
python -B -m unittest -v
```

The exercises start their own receiver and workers, use an ephemeral IPv4 loopback port and stop the processes afterwards. A separate Python implementation checks the read-only SQLite effects, inventory keys, job states and attempt records. To build a new aggregate result, pass the pilot and full result JSON files to `build_evidence.py` and choose a new output directory. The published evidence excludes databases, private logs, worker process IDs and lease credentials.

To check or recapture the packaged report with existing Playwright and Chromium, run `node browser-smoke.cjs index.html replacement.png`. Use `PLAYWRIGHT_MODULE` and `CHROMIUM_EXECUTABLE` to locate an existing bundle.

## Scope

This is a single-host exercise on fictional data. It uses short wall-clock leases, an intentional receiver barrier, separate fast and slow worker lanes, independent server and outbox databases and controlled process loss. Receiver transaction isolation and key validation are tested at this boundary. Machine power loss, multi-host scheduling, production authentication and throughput under load are outside the test.
