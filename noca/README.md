# OPDIS browser checks with NVIDIA NOCA Lite

An operator can open the public [HMG app catalog](https://haseltonmediagroup.com/apps/), inspect its Google Play links and save a local HTML and JSON report. OPDIS chooses the steps and invokes the installed NOCA CLI. Lite requires no model API key. This experiment runs independently of text inference and music jobs. It accepts no public chat commands, arbitrary URLs, terminal input or form submissions.

## Try it offline

From the repository root with Node.js 22 or later, run `node --test noca/worker.test.mjs`. These tests simulate the CLI. Run `node --test test.mjs` to include the coordinator tests.

## Run the live check on a fresh VM

The [OPDIS live NOCA check](../.github/workflows/noca-live.yml) starts a standard Ubuntu 24.04 GitHub-hosted VM for a single integration test. Each run installs the pinned standalone NVIDIA Lite agent and browser controller in separate environments. Chrome starts with a clean profile. Only the authenticated browser service runs, with a temporary TLS certificate and a private token. It listens on the VM's loopback interface.

The OPDIS inspection opens the public catalog using NOCA. A second observer checks the same tab's navigation status, document title, heading and count of Play links. It never loads a second copy of the page. OPDIS verifies the capture, writes the report on the runner and checks session cleanup. The workflow retains aggregate checks in the job log. It discards screenshots, raw logs, credentials and the profile with the VM. This check does not visit individual Play listings or expose a public browser service.

The workflow runs on changes to the live check on the integration branch. To repeat an eligible run, open it in GitHub Actions and select **Re-run all jobs**. Once this workflow reaches the default branch, use **Actions → OPDIS live NOCA check → Run workflow**. There is no schedule. The same test can run on a disposable Ubuntu VM with Chrome, Node.js 22, Git, OpenSSL and Python 3.12 with venv by running `bash noca/live/run.sh` at the repository root.

## Set up a dedicated OpenShell target

1. Use a trusted operator host. Follow [NVIDIA's setup guide](https://github.com/NVIDIA/NOCA/blob/v0.0.2/hosted_docs/docs/quickstart/index.mdx) to install the [v0.0.2 release](https://github.com/NVIDIA/NOCA/releases/tag/v0.0.2), configure local credentials and start the OpenShell gateway. Skip model routing for Lite. Use matching signed controller and agent versions.
2. Create a fresh, disposable Ubuntu desktop with a clean automation profile. Keep personal accounts, private networks, mounted secrets and volunteer desktops out of reach. Restrict outbound access on the VM. The browser can load redirects and subresources before OPDIS sees the final URL. Review [NVIDIA's browser settings](https://github.com/NVIDIA/NOCA/blob/v0.0.2/controllers/docs/browser.md) before opening public sites. The default controller configuration relaxes some browser protections.
3. Use a dedicated Lite sandbox with only one operator. The sample below uses the Linux or macOS Multipass setup. If a suitable isolated VM is already registered, skip creation. Replace TARGET with its registered name. Decline any interactive link prompt when using the explicit link command.

```sh
noca version
noca gateway status
noca vm create --service-tag v0.0.2
noca vm list
noca vm services status TARGET
noca sandbox create --lite --name opdis-lite --base-tag v0.0.2
noca sandbox link opdis-lite TARGET
node run.mjs noca check opdis-lite
```

The last command verifies the four required browser routes. A successful route check alone gives no evidence that the browser can open the catalog.

## Run a check

| Command | Action |
| --- | --- |
| `node run.mjs noca inspect opdis-lite` | Open the catalog in NOCA and record its title and available browser screenshot. |
| `node run.mjs noca audit opdis-lite 3` | Check at most three distinct listing IDs. The report flags any remaining links. |
| `node run.mjs noca audit opdis-lite` | Check up to 60 distinct listing IDs in sequence. |
| `node run.mjs noca audit opdis-lite --browser-only` | Use only links visible in NOCA's browser state. This may cover just part of the page. |

A normal audit also makes one direct, unauthenticated GET from the operator host to the catalog. It accepts up to 2 MiB of HTML with a 12-second timeout and no redirects. If HTML is unavailable or contains no recognizable links, OPDIS records the narrower rendered scope as incomplete. An explicit access denial stops the audit. Use `--browser-only` for a browser-scoped run without a host fetch.

Only canonical Play detail links with one valid Android package ID are selected. OPDIS drops additional query parameters. Dynamic links, nonstandard markup and truncated attributes may be missed. The counts describe discovered links. OPDIS compares the final address with the requested address before saving page data and discards unexpected destinations. Network restrictions still need to be enforced on the VM.

## Read the results

Open `results/noca-*/report.html` locally. Keep its images alongside it. The companion `report.json` contains counts, scope, page titles and relative image names. A recognized English Play title gives the outcome `observed`. Localized or unexpected titles receive `review`, with a screenshot when available. A controller error or unexpected destination can produce `unavailable`. Those outcomes do not establish whether an app is installable or a link is broken.

A denial halts navigation without automatic retry. Check the `access.source` field in an incomplete report.

| Source | Meaning | Operator check |
| --- | --- | --- |
| `controller` | NOCA's browser service returned 401, 403 or 429. | Check the sandbox link and controller authorization. |
| `catalog` | The operator's catalog GET returned 401, 403 or 429. | Check site permissions or rate limits with the site owner. |
| `page` | A rendered title or text suggests an access restriction. | Review permissions. NOCA browser state does not include the site's actual HTTP status, so this field is null. |

Exit 0 means the requested scope finished without flagged listings. Exit 2 means review is needed or discovery was incomplete. Exit 1 means an access restriction, execution or cleanup failure. A handled interrupt exits 130. After a late failure, look for an incomplete report under `results/`. Reports and screenshots stay local and are ignored by Git. Delete them when finished. Treat NOCA logs, browser storage and the VM as private as well.

The worker stops dispatch at checkpoints on Ctrl+C, termination or a 20-minute time budget. A running command and cleanup can take additional time. Each controller call has a 30-second service timeout. The local CLI limit is 95 seconds and 12 MiB per call. Never run a second job on the same sandbox, use force replacement or blindly repeat an interrupted operation. NOCA sends and termination act on the current session. If ownership is uncertain, inspect `noca task session status opdis-lite` and the VM before reuse. Reset the disposable target after an uncertain cleanup.

## Verification and remaining work

The [OPD-016 experiment](https://github.com/Haselton/Opdis-/issues/3) targets [NOCA's managed Lite CLI](https://github.com/NVIDIA/NOCA/blob/v0.0.2/docs/cli/README.md). OPDIS calls the separately installed executable. No NVIDIA source, model weights or binaries are bundled.

On December 24, 2026, an additional offline test exercised the v0.0.2 Python Lite engine with Chromium 138, synthetic catalog and listing pages, a simulated Go CLI and a loopback browser service. The harness substituted HTTPX for HTTPX2 and stubbed unused model imports. A sample listing produced an observed title, a simulated 404 produced a review capture, and a rendered 403 stopped the next navigation. These checks did not exercise a real OpenShell sandbox, NVIDIA's installed browser controller or public websites.

The [live catalog check](https://github.com/Haselton/Opdis-/actions/runs/51685617489) passed on December 24, 2026 at [ab4de61](https://github.com/Haselton/Opdis-/commit/ab4de617576dd8e3d203b2264c11152cfed9d102). The command was `bash noca/live/run.sh` on Ubuntu 24.04 with Node.js 22.23.5, Chrome 158 and NVIDIA NOCA v0.0.2. Chrome reported HTTP 200. The observer confirmed the HMG document title and Free Android apps heading and counted 49 Play detail links. OPDIS decoded a 1920 × 1080 browser capture and confirmed browser cleanup and a successful Lite session. The controller's own title field did not contain the expected HMG title, so the test verifies the document title directly in the open tab. Treat controller-only title checks as provisional.

To verify the separate OpenShell setup, check the routes, run the inspection and compare the saved capture with the target. Run the three-link audit, compare the report with the listings and verify that `noca task session status opdis-lite` shows a terminal state. Record counts and software versions only. Keep identifiers, screenshots, private paths and raw logs out of GitHub.

## Optional contributor tools for a separate NOCA agent

For an independently configured, model-driven NOCA sandbox, [NVIDIA's MCP client](https://github.com/NVIDIA/NOCA/blob/v0.0.2/docs/mcp-support.md) can discover the existing [OPDIS contributor service](../CONTRIBUTING.md#connect-the-contributor-mcp). Only register it when you want that service in your local NOCA registry. Review existing registrations before syncing them to a sandbox.

```sh
noca mcp add opdis --url https://opdis-contribute.haseltonmediagroup.chatgpt.site/mcp --summary 'Read OPDIS project progress, tasks and published evidence'
noca mcp check opdis
```

This optional connection is independent of the browser worker. It does not give contributors access to the target.
