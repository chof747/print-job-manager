import pytest
from fastapi.testclient import TestClient

from backend.app.api.v1 import jobs
from backend.app.inventory import MaterialInventory


def test_explanation_identifies_why_selected_job_outranks_other_job(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert client.put("/api/v1/printers/printer-2", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/printer-2/state", json={"availability": "available"}
    ).status_code == 200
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
    job_ids = []
    for priority in (0, 10):
        imported = client.post(
            "/api/v1/import",
            files={"file": ("part.gcode", f"; {priority}\nG28\n".encode(), "text/x.gcode")},
        )
        assert imported.status_code == 201
        created = client.post(
            f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
            json={"material": "PLA", "requirements": {"material": {"color": "black", "amountGrams": 100}}},
        )
        assert created.status_code == 201
        job = created.json()
        job_ids.append(job["id"])
        if priority:
            updated = client.patch(
                f"/api/v1/jobs/{job['id']}/scheduling",
                json={"expectedVersion": job["version"], "priority": priority},
            )
            assert updated.status_code == 200

    decision = client.get("/api/v1/printers/printer-2/scheduler-decision")

    assert decision.status_code == 200
    result = decision.json()
    assert result["selectedJobId"] == job_ids[1]
    selected = next(item for item in result["jobs"] if item["jobId"] == job_ids[1])
    assert any(reason["code"] == "priority" for reason in selected["reasons"])
