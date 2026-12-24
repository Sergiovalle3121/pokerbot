# PokerLab Google Cloud controller

> **December 2026: do not pay for a launch with this package as it stands.** Each
> launch makes one update of 64 decisions, whatever phase was approved, so the model
> comes out untrained. On Windows the controller cannot find `gcloud`, so it cannot
> stop a machine either. The bot that ships was trained without it. The faults are
> listed in `docs/revision-2026-12.md`.

This package plans bounded Compute Engine Spot jobs for PokerLab. Its default is
a **dry run**: `plan`, `launch` without `--execute`, `preflight` without
`--live`, `price` without `--live-query`, and `terminate` without `--execute`
make no Google Cloud request.

No credential, API key, project ID, service-account key or Terraform state
belongs in this repository. Use ambient `gcloud` authentication or point
`GOOGLE_APPLICATION_CREDENTIALS` to a path outside the workspace. The
controller rejects an in-repository credential path before a launch.

## Safety contract

A billable launch is allowed only when all of these conditions hold:

1. The plan is `SPOT`, terminates on maintenance, never restarts, has no public
   IP and has a maximum runtime of at most 24 hours.
2. The phase reservation remains within `$15 / $165 / $50 / $40`; the `$30`
   contingency reserve cannot be spent by the launcher, so the hard total is
   `$300`.
3. The complete hourly VM price was manually verified in the preceding 24
   hours. The checked-in `$0.645/h` value is reference-only and cannot authorize
   execution. The attestation's machine type must exactly match the planned
   machine type.
4. The training image is immutable (`...@sha256:<64 hex>`), checkpoints target
   a concrete `gs://` prefix, and a dedicated service account is selected. The
   plan and approval hash include the SHA-256 of the startup script; launch
   fails if that file changes after approval.
5. Read-only live preflight checks pass for the project, G2 machine type, image
   family, regional quotas and service account. Success exit codes are not
   enough: every response must be valid JSON, the exact project must be
   `ACTIVE`, the resolved image must be `READY`, the exact service account must
   be enabled, and available L4 plus Spot/CPU quota must cover the machine.
6. The caller supplies the exact SHA-256 approval hash printed for that plan,
   passes `--execute`, and sets the second opt-in environment variable shown
   below.

The command is always run as an argv vector with `shell=False`. There is no
automatic fallback to on-demand capacity. The VM deletes itself at the runtime
limit; the startup script also shuts it down after success or failure.

## Local install and tests

Use Python 3.12; this package has no third-party runtime dependency:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -e .
.venv\Scripts\python -m unittest discover -s tests -v
```

The default ledger is `D:\PokerBotData\cloud\ledger.json`. Override it with
`POKERLAB_CLOUD_LEDGER`; keep it outside the repository. Pending launches count
against the cap so an interrupted controller fails closed. Ledger v2 records
the immutable project, zone and approval hash for every run. It reports
historical accounted cost separately from active worst-case exposure; their sum
is the conservative amount consumed by future budget checks.

The controller reserves the full maximum cost before `instances create`. Any
exception or interruption after that request begins produces `unknown`, not a
budget-releasing failure. `reserved`, `unknown`, and `launched` all retain full
active exposure. A terminal run is charged its maximum bound until an external
verified billing reconciliation supplies an actual amount. This is deliberately
conservative because Compute Engine billing data is not immediately final.

## Workflow

First prepare, outside this controller, a private Artifact Registry image, a
checkpoint bucket with lifecycle rules, Cloud NAT/Private Google Access (VMs
have no external address), a least-privilege service account, and the necessary
Spot/L4 quota. The pilot container must install the `pokerlab-train` console
script and expose this fixed interface:

```text
pokerlab-train train-phase --phase pilot|main|attackers|evaluation --data-root /data
```

It receives `POKERLAB_RUN_ID`, `POKERLAB_CHECKPOINT_URI`, and optionally a
locally staged `POKERLAB_RESUME_LOCAL`. `cloud/scripts/startup.sh` downloads the
configured resume prefix before Docker, syncs the local run tree every five
minutes while the container is alive, and performs a final sync after exit. A
periodic failure is reported but does not kill training; failure of the normal
final sync makes the job fail and cleanup retries once. The supervisor tracks
and terminates its active `sleep` or `gcloud` child and does not pass credential
material to the container or command line. Resume must reference a complete
uploaded run tree (`latest.json`, `checkpoints/`, and `snapshots/`), not a lone
model file.

This reduces rather than eliminates Spot loss: an abrupt hypervisor preemption
can prevent the exit trap and lose changes since the previous successful
five-minute sync. Each checkpoint directory and `latest.json` pointer is
published atomically on the VM, but `gcloud storage rsync` does not provide an
atomic transaction for the complete remote run tree.

Build the supplied image from the repository root, then publish and pin the
result by registry digest before planning a launch:

```text
docker build -f training/Dockerfile -t pokerlab-training:pilot .
```

Render a plan locally (placeholder values shown; this does not call Google):

```powershell
pokerlab-cloud plan `
  --run-id pokerlab-pilot-001 --phase pilot `
  --project my-poker-project `
  --zone us-central1-a `
  --service-account pokerlab-trainer@my-poker-project.iam.gserviceaccount.com `
  --container-image us-docker.pkg.dev/my-poker-project/train/pokerlab@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef `
  --checkpoint-uri gs://my-poker-checkpoints/runs/pilot-001 `
  --max-runtime-minutes 180
```

`price` returns only the cached reference. `price --live-query` is an explicit,
read-only Cloud Billing Catalog request that lists candidate SKUs; it does not
calculate a trustworthy composite G2 price. Verify the complete price in the
official calculator/pricing page, then rerun `plan` with all three attestation
arguments:

```text
--price-usd-hour <verified-total> --price-as-of <ISO-8601-with-timezone>
--price-source <https-url>
```

Run `preflight` locally first. Only `preflight --live` contacts Google, using
read-only describe calls. To launch, reproduce the exact final plan and add:

```powershell
$env:POKERLAB_ENABLE_GCLOUD_EXECUTION = "I_UNDERSTAND_THIS_CREATES_BILLABLE_RESOURCES"
pokerlab-cloud launch <same-plan-arguments> --execute --approval-hash <full-hash>
```

The created VM carries `pokerlab-managed`/run labels plus the full plan and
startup hashes in metadata. These are safety identities, not secrets.

If launch returns an error after reservation, do not edit the ledger or reuse
the run ID. First render the exact read-only reconciliation command, then run it
explicitly:

```powershell
pokerlab-cloud reconcile --run-id pokerlab-pilot-001
pokerlab-cloud reconcile --run-id pokerlab-pilot-001 --live
```

An owned instance moves the run to `launched`. A specific Compute Engine
not-found response moves it to `completed` while conservatively retaining the
maximum cost as historical spend. Authentication, transport, malformed JSON,
or ownership errors leave the exposure unresolved.

For resume, use a new run ID plus `--resume-from gs://.../checkpoint`. To inspect
or rehearse deletion, `terminate` is dry-run and only accepts a run registered
in the ledger with the exact project and zone. Actual deletion additionally
requires `--execute --confirm-run-id <exact-run-id>` and the same environment
opt-in. Immediately before deletion the controller describes the instance and
requires its name, project, zone, management labels, run metadata, and full plan
hash to match the ledger. A successful delete records `terminated`; an ambiguous
delete keeps the run in `unknown`.

Google Cloud budget alerts should still be configured as monitoring, but they
are not treated as a kill switch.
