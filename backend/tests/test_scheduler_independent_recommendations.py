from fastapi.testclient import TestClient


def test_available_printers_can_independently_recommend_the_same_job(client: TestClient) -> None:
    for printer_id in ("p1", "p2"):
        assert client.put(
            f"/api/v1/printers/{printer_id}", json={"enclosure": False}
        ).status_code == 200
        assert client.patch(
            f"/api/v1/printers/{printer_id}/state", json={"availability": "available"}
        ).status_code == 200
    assert client.post(
        "/api/v1/inventory/materials",
        json={"materialType": "PLA", "color": "black", "amountGrams": 100},
    ).status_code == 201
    imported = client.post(
        "/api/v1/import", files={"file": ("part.gcode", b"G28\n", "text/x.gcode")}
    )
    assert imported.status_code == 201
    created = client.post(
        f"/api/v1/import/{imported.json()['artifact']['id']}/jobs",
        json={"material": "PLA", "requirements": {"material": {"color": "black", "amountGrams": 100}}},
    )
    assert created.status_code == 201
    job_id = created.json()["id"]

    for printer_id in ("p1", "p2", "p1"):
        response = client.get(f"/api/v1/printers/{printer_id}/scheduler-decision")
        assert response.status_code == 200
        assert response.json()["selectedJobId"] == job_id
