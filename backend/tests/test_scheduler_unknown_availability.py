import json

import pytest
from fastapi.testclient import TestClient

from backend.app.api.v1 import jobs
from backend.app.inventory import MaterialInventory


def test_unknown_printer_availability_prevents_selection_and_is_explained(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert client.put("/api/v1/printers/printer-2", json={"enclosure": False}).status_code == 200
    inventory = MaterialInventory()
    inventory.add_material(material_type="PLA", color="black", amount_grams=500)
    monkeypatch.setattr(jobs, "get_inventory_availability", lambda: inventory)
    monkeypatch.setattr(
        jobs,
        "import_service",
        jobs.ImportService(
            storage=jobs.InMemoryStorage(),
            repository=jobs.InMemoryImportRepository(),
            job_repository=jobs.InMemoryJobRepository(),
        ),
    )
    imported = client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
    )
    assert imported.status_code == 201
    created = client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA", "requirements": {"material": {"color": "black", "amountGrams": 100}}},
    )
    assert created.status_code == 201

    response = client.get("/api/v1/printers/printer-2/scheduler-decision")

    assert response.status_code == 200
    assert response.json()["selectedJobId"] is None
    assert "unknown" in json.dumps(response.json()).lower()
