from fastapi.testclient import TestClient


def test_earlier_nonurgent_due_date_precedes_loaded_material_preference(client: TestClient) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state",
        json={"availability": "available", "loadedMaterial": {"materialType": "PLA", "color": "black"}},
    ).status_code == 200
    for color in ("black", "white"):
        assert client.post(
            "/api/v1/inventory/materials",
            json={"materialType": "PLA", "color": color, "amountGrams": 500},
        ).status_code == 201

    job_ids = []
    for color, due_date in (("black", "2099-01-01"), ("white", "2098-01-01")):
        imported = client.post(
            "/api/v1/import",
            files={"file": (f"{color}.gcode", f"; {color}\nG28\n".encode(), "text/x.gcode")},
        )
        assert imported.status_code == 201
        created = client.post(
            f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
            json={"material": "PLA", "requirements": {"material": {"color": color, "amountGrams": 100}}},
        )
        assert created.status_code == 201
        job = created.json()
        job_ids.append(job["id"])
        assert client.patch(
            f"/api/v1/jobs/{job['id']}/scheduling",
            json={"expectedVersion": job["version"], "dueDate": due_date},
        ).status_code == 200

    decision = client.get("/api/v1/printers/p1/scheduler-decision")
    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] == job_ids[1]
    behind = next(job for job in decision.json()["jobs"] if job["jobId"] == job_ids[0])
    assert any(reason["code"] == "due_date" for reason in behind["reasons"])
