# Grafana and OpenTelemetry (optional)

None of this is needed for a verdict: the verdict comes from `junit.xml` and `capability-run.json`. Grafana is for looking at a run while it happens.

## Built-in HTML dashboard

Always on. The runner sets `K6_WEB_DASHBOARD=true`, `K6_WEB_DASHBOARD_EXPORT=<out>/report.html` and `K6_WEB_DASHBOARD_PORT=-1` (no live server, so parallel jobs never collide). The period is 1 second for runs under 5 minutes and 10 seconds otherwise: k6 only draws graphs when the run lasts more than three periods, and skips the export on very short runs.

## Local Grafana

```
docker compose -f capabilities/performance/compose.yaml up -d
bun capabilities/performance/core/cli.ts run --target ephemeral --profile smoke --otel
```

`--otel` adds `-o opentelemetry` to k6. With no endpoint set it sends gRPC to `localhost:4317` insecurely, which is what `grafana/otel-lgtm` listens on. Grafana is at `http://localhost:3001` (the port is remapped so it does not clash with an app on 3000).

## Grafana Cloud or another collector

Set the standard `K6_OTEL_*` variables in the shell or CI secrets, then pass `--otel`:

| Variable | Example |
|---|---|
| `K6_OTEL_EXPORTER_PROTOCOL` | `http/protobuf` or `grpc` |
| `K6_OTEL_HTTP_EXPORTER_ENDPOINT` | host and port, no scheme |
| `K6_OTEL_HTTP_EXPORTER_URL_PATH` | `/otlp/v1/metrics` |
| `K6_OTEL_HEADERS` | `Authorization=Basic <token>` (a secret, set by name) |
| `K6_OTEL_METRIC_PREFIX` | defaults to `k6_` |

Never write these values in a file, a log or a chat. The runner passes the process environment to k6 and does not print it.
