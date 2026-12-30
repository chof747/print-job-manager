from fastapi.testclient import TestClient


def test_confirmed_loaded_material_precedes_preferred_printer(client: TestClient) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state", json={"availability": "available"}
    ).status_code == 200
    for color in ("black", "white"):
        assert client.post(
            "/api/v1/inventory/materials",
            json={"materialType": "PLA", "color": color, "amountGrams": 500},
        ).status_code == 201

    job_ids = []
    for color in ("black", "white"):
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
        if color == "white":
            assert client.patch(
                f"/api/v1/jobs/{job['id']}/scheduling",
                json={"expectedVersion": job["version"], "printerAssignment": {"mode": "preferred", "printerId": "p1"}},
            ).status_code == 200

    updated = client.patch(
        "/api/v1/printers/p1/state",
        json={"loadedMaterial": {"materialType": "PLA", "color": "black"}},
    )
    assert updated.status_code == 200
    state = client.get("/api/v1/printers/p1/state")
    assert state.status_code == 200
    assert state.json()["loadedMaterial"] == {"materialType": "PLA", "color": "black"}
    decision = client.get("/api/v1/printers/p1/scheduler-decision")
    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] == job_ids[0]
    behind = next(job for job in decision.json()["jobs"] if job["jobId"] == job_ids[1])
    assert behind["status"] == "ranked_behind"
    assert any(reason["code"] == "loaded_material" for reason in behind["reasons"])
