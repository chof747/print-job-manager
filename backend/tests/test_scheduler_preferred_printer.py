import pytest
from fastapi.testclient import TestClient

from backend.app.api.v1 import jobs
from backend.app.inventory import MaterialInventory


def test_job_preferring_available_printer_wins_otherwise_equal_tie(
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
    for index in range(2):
        imported = client.post(
            "/api/v1/import",
            files={
                "file": (
                    f"part-{index}.gcode",
                    f"; {index}\nG28\n".encode(),
                    "text/x.gcode",
                )
            },
        )
        assert imported.status_code == 201
        created = client.post(
            f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
            json={
                "material": "PLA",
                "requirements": {"material": {"color": "black", "amountGrams": 100}},
            },
        )
        assert created.status_code == 201
        job = created.json()
        job_ids.append(job["id"])
        if index == 1:
            updated = client.patch(
                f"/api/v1/jobs/{job['id']}/scheduling",
                json={
                    "expectedVersion": job["version"],
                    "printerAssignment": {"mode": "preferred", "printerId": "printer-2"},
                },
            )
            assert updated.status_code == 200

    decision = client.get("/api/v1/printers/printer-2/scheduler-decision")

    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] == job_ids[1]
