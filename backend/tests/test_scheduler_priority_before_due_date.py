from fastapi.testclient import TestClient


def test_priority_precedes_earlier_nonurgent_due_date(client: TestClient) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state", json={"availability": "available"}
    ).status_code == 200
    assert client.post(
        "/api/v1/inventory/materials",
        json={"materialType": "PLA", "color": "black", "amountGrams": 500},
    ).status_code == 201
    job_ids = []
    for priority, due_date in ((0, "2098-01-01"), (10, "2099-01-01")):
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
            json={"expectedVersion": job["version"], "priority": priority, "dueDate": due_date},
        ).status_code == 200

    response = client.get("/api/v1/printers/p1/scheduler-decision")
    assert response.status_code == 200
    assert response.json()["selectedJobId"] == job_ids[1]
    behind = next(job for job in response.json()["jobs"] if job["jobId"] == job_ids[0])
    assert any(reason["code"] == "priority" for reason in behind["reasons"])
