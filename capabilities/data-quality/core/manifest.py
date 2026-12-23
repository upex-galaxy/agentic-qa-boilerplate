import json
from pathlib import Path

from core.config import CAPABILITY_DIR, ConfigError
from core.suite import DataSuite

MANIFEST_PATH = CAPABILITY_DIR / "manifest.json"
FIXTURES = CAPABILITY_DIR / "fixtures"


def build_manifest(registry: dict[str, type[DataSuite]]) -> dict:
    rules = []
    seen: set[str] = set()
    for name, suite_cls in sorted(registry.items()):
        suite = suite_cls()
        for rule in suite.built_rules():
            if rule.id in seen:
                raise ConfigError(f"rule id {rule.id} is used twice")
            seen.add(rule.id)
            rules.append(
                {
                    "id": rule.id,
                    "suite": name,
                    "component": suite.component.name,
                    "table": suite.component.table,
                    "kind": rule.kind,
                    "protects": rule.protects,
                    "grounding": {"source": rule.grounding.source, "measured": rule.grounding.measured, "on": rule.grounding.on},
                    "supports": list(rule.supports),
                    "fingerprint": rule.fingerprint,
                    "badFixture": f"fixtures/bad/{rule.id}.sql",
                }
            )
    return {"schema": "dq-manifest/1", "rules": rules}


def manifest_problems(manifest: dict) -> list[str]:
    problems = []
    for rule in manifest["rules"]:
        if not rule["protects"].strip():
            problems.append(f"{rule['id']}: no purpose")
        grounding = rule["grounding"]
        if not grounding["source"].strip() or grounding["measured"] is None or not grounding["on"]:
            problems.append(f"{rule['id']}: grounding needs a source, a measured count and a date")
        if not (CAPABILITY_DIR / rule["badFixture"]).exists():
            problems.append(f"{rule['id']}: no bad fixture at {rule['badFixture']}")
    return problems


def render(manifest: dict) -> str:
    return json.dumps(manifest, indent=2) + "\n"


def check_manifest(registry: dict[str, type[DataSuite]], path: Path = MANIFEST_PATH) -> list[str]:
    manifest = build_manifest(registry)
    problems = manifest_problems(manifest)
    if not Path(path).exists() or json.loads(Path(path).read_text()) != manifest:
        problems.append("manifest.json is out of date; run the manifest command and commit it")
    return problems
