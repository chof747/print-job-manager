from fastapi.testclient import TestClient

from backend.app.api.v1 import jobs


def test_ready_job_can_be_marked_run_next(shell_client: TestClient) -> None:
    jobs.import_service = jobs.ImportService(
        storage=jobs.InMemoryStorage(),
        repository=jobs.InMemoryImportRepository(),
        job_repository=jobs.InMemoryJobRepository(),
    )
    imported = shell_client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
    )
    assert imported.status_code == 201
    created = shell_client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA"},
    )
    assert created.status_code == 201
    job_id = created.json()["id"]

    response = shell_client.put(f"/api/v1/jobs/{job_id}/run-next")

    assert response.status_code == 200
    job = shell_client.get(f"/api/v1/jobs/{job_id}")
    assert job.status_code == 200
    assert job.json()["schedulingData"]["manualDirective"] == "run_next"


def test_run_next_can_be_cleared_through_api(shell_client: TestClient) -> None:
    jobs.import_service = jobs.ImportService(
        storage=jobs.InMemoryStorage(),
        repository=jobs.InMemoryImportRepository(),
        job_repository=jobs.InMemoryJobRepository(),
    )
    imported = shell_client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
    )
    assert imported.status_code == 201
    created = shell_client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA"},
    )
    assert created.status_code == 201
    job_id = created.json()["id"]
    assert shell_client.put(f"/api/v1/jobs/{job_id}/run-next").status_code == 200

    response = shell_client.delete(f"/api/v1/jobs/{job_id}/run-next")

    assert response.status_code == 200
    job = shell_client.get(f"/api/v1/jobs/{job_id}")
    assert job.status_code == 200
    assert job.json()["schedulingData"].get("manualDirective") is None
