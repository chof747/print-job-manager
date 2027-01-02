from fastapi.testclient import TestClient
from sqlalchemy import text

from backend.app.api.v1 import jobs


def test_run_next_lifecycle_survives_fresh_service_instances(client: TestClient) -> None:
    imported = client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
    )
    assert imported.status_code == 201
    created = client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA"},
    )
    assert created.status_code == 201
    job_id = created.json()["id"]

    assert client.put(f"/api/v1/jobs/{job_id}/run-next").status_code == 200
    jobs.import_service = jobs.ImportService()
    active = client.get(f"/api/v1/jobs/{job_id}")
    assert active.status_code == 200
    assert active.json()["schedulingData"]["manualDirective"] == "run_next"

    assert client.delete(f"/api/v1/jobs/{job_id}/run-next").status_code == 200
    jobs.import_service = jobs.ImportService()
    cleared = client.get(f"/api/v1/jobs/{job_id}")
    assert cleared.status_code == 200
    assert cleared.json()["schedulingData"].get("manualDirective") is None


def test_run_next_rejects_completed_job(client: TestClient) -> None:
    from backend.app.persistence.database import SessionFactory

    imported = client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
    )
    assert imported.status_code == 201
    created = client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA"},
    )
    assert created.status_code == 201
    job_id = created.json()["id"]
    # Lifecycle transitions are not yet exposed through the API.
    with SessionFactory.begin() as session:
        session.execute(text("UPDATE jobs SET state = 'completed' WHERE id = :id"), {"id": job_id})
    before = client.get(f"/api/v1/jobs/{job_id}").json()

    response = client.put(f"/api/v1/jobs/{job_id}/run-next")

    assert response.status_code == 409
    assert client.get(f"/api/v1/jobs/{job_id}").json() == before


def test_persisted_run_next_changes_and_restores_scheduler_recommendation(
    client: TestClient,
) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state", json={"availability": "available"}
    ).status_code == 200
    assert client.post(
        "/api/v1/inventory/materials",
        json={"materialType": "PLA", "color": "black", "amountGrams": 500},
    ).status_code == 201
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
        assert client.patch(
            f"/api/v1/jobs/{job['id']}/scheduling",
            json={"expectedVersion": job["version"], "priority": priority},
        ).status_code == 200

    decision_url = "/api/v1/printers/p1/scheduler-decision"
    initial = client.get(decision_url)
    assert initial.status_code == 200
    assert initial.json()["selectedJobId"] == job_ids[1]

    assert client.put(f"/api/v1/jobs/{job_ids[0]}/run-next").status_code == 200
    directed = client.get(decision_url)
    assert directed.status_code == 200
    assert directed.json()["selectedJobId"] == job_ids[0]
    selected = next(job for job in directed.json()["jobs"] if job["jobId"] == job_ids[0])
    assert any(reason["code"] == "run_next" for reason in selected["reasons"])

    assert client.delete(f"/api/v1/jobs/{job_ids[0]}/run-next").status_code == 200
    restored = client.get(decision_url)
    assert restored.status_code == 200
    assert restored.json()["selectedJobId"] == job_ids[1]
