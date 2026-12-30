from fastapi.testclient import TestClient


def test_unavailable_printer_does_not_select_an_eligible_job_and_explains_why(
    client: TestClient,
) -> None:
    assert client.put("/api/v1/printers/p1", json={"enclosure": False}).status_code == 200
    assert client.patch(
        "/api/v1/printers/p1/state", json={"availability": "unavailable"}
    ).status_code == 200
    assert client.post(
        "/api/v1/inventory/materials",
        json={"materialType": "PLA", "color": "black", "amountGrams": 500},
    ).status_code == 201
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

    response = client.get("/api/v1/printers/p1/scheduler-decision")

    assert response.status_code == 200
    assert response.json()["selectedJobId"] is None
    job = next(item for item in response.json()["jobs"] if item["jobId"] == created.json()["id"])
    assert job["status"] in ("blocked", "skipped")
    assert any(reason["code"] == "printer_unavailable" for reason in job["reasons"])
