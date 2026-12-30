import pytest
from fastapi.testclient import TestClient

from backend.app.api.v1 import jobs
from backend.app.inventory import MaterialInventory


def test_ineligible_high_priority_job_cannot_be_selected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert client.put("/api/v1/printers/printer-2", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/printer-2/state", json={"availability": "available"}
    ).status_code == 200
    inventory = MaterialInventory()
    inventory.add_material(material_type="PLA", color="black", amount_grams=500)
    monkeypatch.setattr(jobs, "get_inventory_availability", lambda: inventory)

    jobs.import_service = jobs.ImportService(
        storage=jobs.InMemoryStorage(),
        repository=jobs.InMemoryImportRepository(),
        job_repository=jobs.InMemoryJobRepository(),
    )
    job_ids = []
    for index in range(2):
        imported = client.post(
            "/api/v1/import",
            files={"file": (f"part-{index}.gcode", f"; {index}\nG28\n".encode(), "text/x.gcode")},
        )
        assert imported.status_code == 201
        created = client.post(
            f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
            json={"material": "PLA", "requirements": {"material": {"color": "black", "amountGrams": 100}}},
        )
        assert created.status_code == 201
        job = created.json()
        job_ids.append(job["id"])
        if index == 0:
            updated = client.patch(
                f"/api/v1/jobs/{job['id']}/scheduling",
                json={"expectedVersion": job["version"], "priority": 100,
                      "printerAssignment": {"mode": "required", "printerId": "printer-1"}},
            )
            assert updated.status_code == 200

    for job_id, eligible in zip(job_ids, (False, True)):
        response = client.post(
            f"/api/v1/jobs/{job_id}/eligibility", json={"printer": {"id": "printer-2"}}
        )
        assert response.status_code == 200
        assert response.json()["eligible"] is eligible

    decision = client.get("/api/v1/printers/printer-2/scheduler-decision")

    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] == job_ids[1]
