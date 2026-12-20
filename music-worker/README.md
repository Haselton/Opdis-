# OPDIS Music worker

[Music Studio](https://haseltonmediagroup.com/opdis-chat/#music) accepts free, noncommercial music jobs when a trusted music node is available. An idle or busy machine reports availability to the shared queue. Each node runs one complete job at a time. More volunteers can process more independent tracks at once. Text peers continue to handle text experiments separately. Chat messages and saved conversations are never offered to music workers.

## Join with a GPU

1. Use a GPU you own or have permission to operate. You cover electricity and bandwidth. No paid API, credits or automatic rental are involved. Agree with HMG on operator privacy, time limits and how to stop. A node can see the styles and lyrics it receives. Never retain, publish, train on or forward them. Never host this worker on an untrusted machine.
2. Use Node.js 22 or later. In the repository root run `node --test test.mjs music-worker/*.test.mjs`. For the standalone worker package run `node --test *.test.mjs` from the folder containing worker.mjs. These tests use simulated inference and require no GPU or private key.
3. Follow [ENGINE.md](ENGINE.md) to install the exact version 2 model, decoder and private renderer. Review the licenses and run the real 30-second local smoke test with a synthetic brief before connecting. Confirm that the GPU is active. Leave the two absolute asset paths set in your worker shell.
4. A site administrator opens **Tools → OPDIS Music → Pair a trusted node** on HMG. Use one unique token per machine and process. Deliver it once through a private secret manager. The server stores a hash. Revoke the token immediately if you suspect exposure. Never paste a token into chat, a command argument, a source file or an issue.
5. In Bash, from the OPDIS repository root, enter the token at the hidden prompt. Start with one job for at most one hour. The worker stops automatically on either limit. You can also stop with Ctrl+C.

```bash
(
  set +x
  read -r -s -p 'Pairing token > ' OPDIS_MUSIC_TOKEN
  printf '\n'
  export OPDIS_MUSIC_TOKEN OPDIS_MUSIC_HOURS=1 OPDIS_MUSIC_MAX_JOBS=1
  export OPDIS_MUSIC_JOB_MINUTES=20
  node run.mjs music
)
```

For the standalone worker package, replace the last command inside the parentheses with `node worker.mjs`. The defaults are one hour, ten jobs and twenty minutes per job. Allowed ranges are 1–24 hours, 1–100 jobs and 1–45 minutes per job. Counted jobs include failed and cancelled attempts. Keep the terminal and private renderer running during the session. Stop the renderer when finished. Revoke access from the same admin page when retiring a node.

## Verify a connection

Check that the live music count increases in Music Studio. Use an original test prompt, for example “Cinematic instrumental, warm piano over a light drum groove”, 30 seconds, seed 781. Submit after reviewing the privacy notice. Listen to the result, download the WAV and project ZIP, and delete the pool copy. Confirm the count drops after the worker stops. Record the version, seed, session limits, elapsed time and outcome without secrets or machine identifiers. If readiness fails, examine the private checks in the engine guide. A browser beat sketch exercises a different, local synthesizer.

## Queue behavior and privacy

The workspace's WordPress extension hosts the durable queue. The matching source is in [workspace](workspace). Its public API uses same-origin JSON POST requests. The operator process polls the fixed HTTPS worker endpoint, authenticates with the pairing secret and never opens an inbound port. The local renderer listens on loopback. Do not log request or response bodies. No model files are included in this repository.

- The fresh-node window is 55 seconds. A shared lock assigns each job one 90-second lease. The worker renews it about every 15 seconds. Cancellation, revocation and lease loss invalidate access. A stalled job can be retried once. Its partial audio is discarded. A disconnected GPU may finish computation, but its obsolete lease cannot publish a result.
- A visitor keeps the random job ticket in the current tab. The server stores only a hash of the ticket. A salted network identifier limits each address to one active job and three submissions per hour. Queue depth is capped at two waiting jobs per online worker, with eight total slots including undownloaded or retained results. Additional visitors can save their brief locally and retry. Deleting the result frees a slot.
- A queued job is abandoned after 15 minutes during maintenance. Jobs expire one hour from submission. The server discards the brief on completion, failure or cancellation. Audio is transferred in bounded pieces and checked for stereo 48 kHz PCM16 WAV format. Check that scheduled WordPress cleanup is enabled. Physical removal depends on the cleanup schedule. Site backups and node memory may persist longer.
- Example with two volunteers and five simultaneous requests from different addresses. Two run while three wait. If the first volunteer disconnects mid-render, the coordinator returns the job to the queue on release or lease expiry. Only the next valid lease can finish it. If all nodes leave, new submissions close until a healthy node connects.

This is a trusted pool. Operators must be vetted. The local checks help detect mistakes and CPU fallback. Pairing cannot establish the integrity of a malicious operator. There is no public self-enrollment or cross-coordinator federation. Never send confidential material.
