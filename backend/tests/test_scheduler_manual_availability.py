from fastapi.testclient import TestClient


def test_manually_setting_available_enables_scheduler_selection(client: TestClient) -> None:
    printer = client.put("/api/v1/printers/printer-1", json={"enclosure": False})
    assert printer.status_code == 200
    material = client.post(
        "/api/v1/inventory/materials",
        json={"materialType": "PLA", "color": "black", "amountGrams": 500},
    )
    assert material.status_code == 201
    imported = client.post(
        "/api/v1/import",
        files={"file": ("part.gcode", b"G28\n", "text/x.gcode")},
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

    updated = client.patch(
        "/api/v1/printers/printer-1/state", json={"availability": "available"}
    )
    assert updated.status_code == 200
    state = client.get("/api/v1/printers/printer-1/state")
    assert state.status_code == 200
    assert state.json()["availability"] == "available"
    decision = client.get("/api/v1/printers/printer-1/scheduler-decision")
    assert decision.status_code == 200
    assert decision.json()["selectedJobId"] == created.json()["id"]
