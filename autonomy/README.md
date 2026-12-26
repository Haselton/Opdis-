# OPDIS Autonomy Initiative

This opt-in command lets a local operator run a short research mission, inspect a proposed tool and decide whether to keep it. It uses Node.js 24 on Linux or a comparable POSIX system, with no package installation, paid service, cloud account or GPU required. Run commands from the same private checkout. The operator owns the OS account and trusts the coordinator and any configured model servers.

[Connect an MCP agent](AGENT-INTEGRATION.md) for public checks or a single authorized local mission.

## Repair a converter offline

The [first fixture](example.json) contains a Celsius conversion that adds 31 instead of 32. Start with a fresh mission ID. Initialization saves the plan with dispatch disabled.

```sh
node run.mjs autonomy init temperature autonomy/example.json
node run.mjs autonomy plan temperature
node run.mjs autonomy resume temperature
node run.mjs autonomy step temperature
node run.mjs autonomy status temperature
node run.mjs autonomy run temperature
node run.mjs autonomy review temperature
```

The single step records the approved observations. The next process resumes from those observations, derives a multiplier and offset, and tests them on six separate cases. Expect `phase` to be `review`, `repairedStep` to be 2, six gains and zero regressions. The installed version remains 0. Review the change and the comparison. To accept it, replace `REVIEW_ID` with the exact `approvalId` from the review.

```sh
node run.mjs autonomy approve temperature REVIEW_ID
node run.mjs autonomy apply temperature 20
node run.mjs autonomy history temperature
node run.mjs autonomy rollback temperature
```

The output before rollback is 68. Rollback restores the unapproved starting version and disables its use through `apply`. A reviewer who declines can run `reject temperature REVIEW_ID` instead of approving.

For the [label extractor](labels.json), use a separate ID and the same review process. An approved tool returns `B-98` for `node run.mjs autonomy apply labels 'Route 8, BIN B-98 before noon.'`

```sh
node run.mjs autonomy init labels autonomy/labels.json
node run.mjs autonomy plan labels
node run.mjs autonomy resume labels
node run.mjs autonomy run labels
node run.mjs autonomy review labels
```

## What the five principles permit

| Principle | Implementation | Owner boundary |
| --- | --- | --- |
| Learn | Store one to four approved notes or pinned public GitHub text files, with SHA-256 evidence. | A changed, redirected, oversized or denied source stops the step. Documents cannot request other URLs. |
| Create | Fit a numeric conversion or literal label extraction rule from observations. Optional peers can propose a rule. | Only the two data formats below are interpreted. There is no general-purpose code input. |
| Collaborate | One optional local model proposes a tool and a second reviews the proposal. | Only the objective, sources, training cases and starting tool are shared. The reviewer also sees the proposal. |
| Evolve | Compare both versions against owner-supplied answers in a separate evaluator. Persist an accepted version and retain rollback. | A veto, any regression, any wrong answer or a lack of held-out gains blocks promotion. Only the operator can approve the exact proposal. |
| Retain human control | Start paused, charge before work, limit time and operations, and record stop and review decisions. | There is no model-accessible control interface. Only the local operator can resume. A changed budget or peer list requires a new mission. |

## Stop, recovery and spending limits

`node run.mjs autonomy stop temperature` works from another terminal in the same checkout. It immediately invalidates the reservation. The coordinator rechecks before each request or evaluation, polls in-flight work every 40 ms and checks again before committing. A late result cannot replace the current state. Interrupting with Ctrl+C also requests a stop. Cancelling HTTP work closes the local request. Each model server's owner still controls the server process and hardware.

```mermaid
stateDiagram-v2
    [*] --> Paused
    Paused --> Ready: owner resumes
    Ready --> Reserved: debit one step
    Reserved --> Paused: stop or failure
    Reserved --> Recovery: process lost
    Recovery --> Paused: owner stops
    Reserved --> Ready: checkpoint
    Reserved --> Rejected: failed checks
    Reserved --> Review: passed checks
    Review --> Approved: owner approves
    Review --> Rejected: owner declines
    Approved --> Restored: owner rolls back
    Rejected --> Ready: owner submits replacement
```

Pausing preserves the current stage. If the coordinator dies, `status` shows the reserved step and whether the deadline passed. Use `stop`, inspect `history`, then `resume` and `run`. A lost or expired reservation never reconnects automatically. Completed stages stay committed. A single dispatch is charged even if it fails or is interrupted. There are no automatic retries.

- `budget.steps` allows 3 to 24 dispatches. Learning, proposal and verification each take one. Each `apply` and each replacement verification takes one more. Status, review, stop and rollback work with zero budget.
- `budget.timeoutMs` allows 1,000 to 120,000 ms per dispatch. All downloads together have a 10-second ceiling. Each restricted evaluator has three seconds and a 32 MiB V8 old-space limit. These limits do not cap total machine memory or power.
- `submit ID TOOL.json` sends an operator-written tool of the same type through verification after rejection, approval or rollback. If a candidate cannot be evaluated, resume and use `discard ID` to reject the pending candidate before submitting another.
- A completed rejection returns exit code 2 from `run` or `step`. Invalid input or an interrupted dispatch returns 1. Use `review` to inspect the last proposal and `history` to see up to 512 events.
- For a new improvement round, use the approved `activeTool` as the next mission's `base` with new, independent review and final cases. The same fixed suite cannot establish gains over a tool that already passed every case.

## Mission data and tool formats

Copy a fixture outside the tracked tree. Supply an objective up to 1,024 UTF-8 bytes, a step budget, sources, a peer list, a baseline tool and three disjoint suites named `train`, `review` and `final`. Each suite has 1–128 distinct input and expected pairs. The JSON file limit is 128 KiB and the compact configuration limit is 120 KiB. Do not put secrets or reserved answers into notes, objectives or peer-visible examples.

Use `{"id":"reference","text":"approved note"}` for a local source. With `peers: []`, supply at least two observations as JSON inside note text, as shown in the fixtures. A remote source instead uses `id`, `url` and `sha256`. Only exact public HTTPS files at `raw.githubusercontent.com/OWNER/REPO/COMMIT/PATH` ending in `.txt`, `.md` or `.json` are accepted. Pin a full 40-character commit and the file's 64-character SHA-256 in lowercase. Each source is limited to 4,096 UTF-8 bytes. HTTP downloads send no credentials and reject redirects. A public host still sees the request.

| Tool | Data | Behavior |
| --- | --- | --- |
| Arithmetic | `{"steps":[{"op":"multiply","value":2}]}` | 1–16 additions, subtractions, multiplications or divisions by constants. Magnitudes are bounded by 10¹². Zero divisors and non-finite results fail. Model proposals cannot exceed the baseline operation count. The offline fitter learns scale and offset from the outermost observations. |
| Label | `{"text":{"after":"bin ","take":4}}` | A case-insensitive literal marker up to 40 UTF-16 units selects 1–64 following units from at most 2,048. Multiple matches prefer a unique digit-bearing label. Missing or ambiguous results return an empty string. The offline fitter finds shared text immediately before the observed labels. |

Local fitting and rule execution use short-lived Node child processes with a fixed entry point, permission-limited module reads, no inherited environment, no child or worker permissions and string code generation disabled. The main protection is the closed rule language. This is a trusted local prototype. It does not run arbitrary third-party programs or provide a multi-tenant VM.

Mission records live in `results/autonomy/ID.sqlite`. The directory is private and files are owner-only. Keep them private along with your inputs. The database contains the unencrypted plan, source material, answers, active and proposed rules, and history. `plan` prints source settings and peer details. `status` and `history` leave out source bodies, objectives and endpoint addresses. Use anonymous source IDs and avoid sensitive text on the command line.

## Optional local models

The offline examples require no servers. For collaboration, use two trusted preloaded [Ollama](https://docs.ollama.com/faq) servers on distinct loopback ports with `OLLAMA_NO_CLOUD=1`. Inspect each server's `/api/status` and `/api/tags`. Copy the exact local GGUF name and digest for each server into the mission. For example, two instances of the model tested here use this `peers` value.

```json
[
  {"url":"http://127.0.0.1:11441","model":"qwen2.5:0.5b","digest":"a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67"},
  {"url":"http://127.0.0.1:11442","model":"qwen2.5:0.5b","digest":"a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67"}
]
```

Use a timeout suitable for the hardware. The integration test uses 120,000 ms. Each worker must confirm local-only status and its model pin. The coordinator sends at most two serial generation calls per proposal with seed 23, temperature 0, 8,192 context tokens and 256 and 32 output tokens respectively. It caps each briefing at 32 KiB and each HTTP response at 256 KiB. It never pulls models or falls back to a cloud API. Local model operators supply their own compute and can turn their service off at any time.

## Reproduce the checks

```sh
node --test test.mjs music-worker/*.test.mjs autonomy/*.test.mjs
```

The default tests use real processes, private SQLite files and scripted loopback peers. They include forced coordinator termination and recovery, independent owner and reviewer vetoes, an interrupted request, limits, replay prevention, regressions and rollback.

The optional [Autonomy workflow](../.github/workflows/autonomy.yml) runs a separate [CPU integration](smoke-local.mjs) on a public repository's standard Ubuntu runner. It uses a temporary checksum-pinned Ollama v0.40.26 and two local instances of [Qwen2.5 0.5B](https://ollama.com/library/qwen2.5:0.5b). Only that disposable test setup downloads the model. Ordinary PR tests are offline. No model files, credentials or mission databases are uploaded as artifacts.

The [first CPU run](https://github.com/Haselton/Opdis-/actions/runs/52012604279) caught a repeated multiplication that the model reviewer endorsed. The arithmetic gate rejected it. After limiting proposal length, [both example tasks passed](https://github.com/Haselton/Opdis-/actions/runs/52013104135). These are guided integration cases on one CPU host. They measure neither general reasoning nor distributed GPU performance.
