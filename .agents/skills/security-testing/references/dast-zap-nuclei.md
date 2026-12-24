# Scanning the running application (ZAP and Nuclei)

Both are off in the default policy. Add them to `engines`, or pass `--tools`.

```bash
bun capabilities/security/core/cli.ts dast --target local --tools zap
bun capabilities/security/core/cli.ts dast --target local --tools nuclei
```

The adapter asks the target first. A server that is down is a `tool-error`; both tools can otherwise finish with nothing found.

## ZAP

It needs Docker and runs a pinned image. On macOS and Windows, `localhost` is translated so the container can reach the host.

| Run | Script | What it does |
|---|---|---|
| passive | `zap-baseline.py` | crawls links for a minute and reads the answers; forms are not submitted |
| `--active` with `openapi_path` | `zap-api-scan.py` | calls **every** operation of the document, deletes included, and attacks them |
| `--active` without it | `zap-full-scan.py` | crawls, then attacks |

Run active scans only against a copy whose data can be lost. ZAP risk maps to high, medium, low and info; results it marks as false positives are dropped.

## Nuclei

It runs the YAML templates in `project/nuclei/`, at the `rate_limit` of the policy, without redirects and without the callback server (`interactsh`). It never downloads the public template collection.

A passive run accepts only templates made of plain GET, HEAD or OPTIONS requests. One with another method, a raw request, a payload list or a script is refused and named, and nothing runs.

A good template proves one exposure: match the status **and** something in the body. A page that answers 200 to every path would otherwise match everything.

## Reading the results

Expect overlap with the built-in checks: a missing header shows up in both. File one bug per cause.
