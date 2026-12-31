"""Generate the scheduling client from the current FastAPI OpenAPI schema."""

import json
import subprocess
import tempfile
from pathlib import Path

from backend.app.main import app

schema = app.openapi()
paths = ("/api/v1/jobs/{job_id}/scheduling", "/api/v1/jobs/{job_id}/run-next", "/api/v1/cockpit", "/api/v1/jobs/{job_id}", "/api/v1/jobs/{job_id}/eligibility", "/api/v1/printers", "/api/v1/printers/{printer_id}", "/api/v1/printers/{printer_id}/state", "/api/v1/printers/{printer_id}/scheduler-decision", "/api/v1/inventory/materials")
schema["paths"] = {path.removeprefix("/api/v1"): schema["paths"][path] for path in paths}
schemas = schema["components"]["schemas"]
referenced = set()


def collect_refs(value):
    if isinstance(value, dict):
        ref = value.get("$ref", "")
        if ref.startswith("#/components/schemas/"):
            name = ref.rsplit("/", 1)[-1]
            if name not in referenced:
                referenced.add(name)
                collect_refs(schemas[name])
        for child in value.values():
            collect_refs(child)
    elif isinstance(value, list):
        for child in value:
            collect_refs(child)


collect_refs(schema["paths"])
schema["components"]["schemas"] = {name: schemas[name] for name in sorted(referenced)}
for model in schema["components"]["schemas"].values():
    # This generator discards named properties when additionalProperties is true.
    # Omitting it retains OpenAPI's default of allowing additional properties.
    if model.get("properties") and model.get("additionalProperties") is True:
        del model["additionalProperties"]

with tempfile.TemporaryDirectory() as directory:
    schema_path = Path(directory) / "openapi.json"
    schema_path.write_text(json.dumps(schema), encoding="utf-8")
    subprocess.run(
        [
            "pnpm", "exec", "openapi", "--input", str(schema_path),
            "--output", "frontend/src/generated/scheduling", "--client", "fetch",
            "--useOptions", "--useUnionTypes", "--name", "SchedulingClient",
        ],
        check=True,
    )

# The generator emits an extra blank line at the end of each model.
for model_path in Path("frontend/src/generated/scheduling/models").glob("*.ts"):
    model_path.write_text(model_path.read_text(encoding="utf-8").rstrip() + "\n", encoding="utf-8")
