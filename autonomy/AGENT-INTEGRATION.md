# Connect an agent to OPDIS

An agent can check a proposed tool on the public examples without access to a computer or mission. For real work, the owner can connect a client to one local mission and control when it runs.

## Test the public interface

Use the existing `opdis` MCP connection in this repository, or configure a Streamable HTTP client with [the OPDIS Contributors endpoint](https://opdis-contribute.haseltonmediagroup.chatgpt.site/mcp). Sign in if your client requests it. The [JSON integration guide](https://opdis-contribute.haseltonmediagroup.chatgpt.site/autonomy.json) is also available via GET.

1. Call `get_autonomy_integration` with `{}` to see the two public tasks and examples.
2. Call `verify_autonomy_candidate` with `{"task":"temperature"}` or `{"task":"labels"}` to try the supplied repair. Each example should gain six cases, with zero regressions and `installed` set to `false`.
3. To test a different rule, pass it as a JSON string in `candidate_json`. The following call reproduces the faulty converter. Expect `eligible` to be `false`.

```json
{
  "task": "temperature",
  "candidate_json": "{\"steps\":[{\"op\":\"multiply\",\"value\":1.8},{\"op\":\"add\",\"value\":31}]}"
}
```

Send only public sample rules. The public service compares them against fixed synthetic cases in memory. It has no route to your local files, models, approvals or mission store. Passing these public cases is a compatibility check. For real work, the owner supplies separate test cases.

## Bind one local mission

The owner uses Node.js 24 on a trusted POSIX machine. Run these commands from a private OPDIS checkout. The example works offline.

```sh
node run.mjs autonomy init temperature autonomy/example.json
node run.mjs autonomy plan temperature
node run.mjs autonomy resume temperature
```

Only resume after checking the saved objective, source settings, model endpoints and budget. To launch one MCP server attached to this mission, start the following command from the same directory or configure it as a stdio tool in your client.

```sh
node run.mjs autonomy agent temperature
```

Example configuration for a client that supports `cwd` follows. Substitute the same absolute checkout directory for both paths. The mission ID belongs in the owner-controlled configuration. Never give a remote agent shell access to the operator account, write access to these files or the ability to change its launch command.

```json
{
  "mcpServers": {
    "opdis-temperature": {
      "type": "stdio",
      "cwd": "/absolute/path/to/Opdis-",
      "command": "node",
      "args": ["/absolute/path/to/Opdis-/run.mjs", "autonomy", "agent", "temperature"]
    }
  }
}
```

| Local tool | Arguments | What the agent gets |
| --- | --- | --- |
| `opdis_status` | `{}` | Stage, pause state, remaining budget, reservation status and active version |
| `opdis_step` | `{}` | One bounded learning, proposal or verification step. Each costs one dispatch. |
| `opdis_apply` | `{"input":20}` | The approved tool's result. A label mission takes a text input instead. Each call costs one dispatch. |

For the demonstration, call `opdis_status`, then `opdis_step` three times, checking the status after each call. Stop at `review`. Version 0 remains inactive. The owner inspects `node run.mjs autonomy review temperature` in a separate terminal. Only the owner may approve the displayed review ID using `node run.mjs autonomy approve temperature REVIEW_ID`. An approved version returns 68 for the example input. Never authorize a change just because a peer endorsed it.

The owner can interrupt work with `node run.mjs autonomy stop temperature`. The agent cannot resume, approve, reject, change the budget, switch missions or connect another worker. [Operating limits, rollback and recovery](README.md) are documented separately.
