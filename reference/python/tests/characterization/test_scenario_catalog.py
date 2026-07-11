import json
from pathlib import Path

CATALOG_PATH = Path(__file__).parents[1] / "fixtures" / "scenarios.json"
EXPECTED_SCENARIOS = {
    "action-transfer.duration-limit",
    "asset.image",
    "asset.mixed",
    "asset.video",
    "batch.continue-after-failure",
    "digital-human.character",
    "digital-human.custom",
    "digital-human.product",
    "error.auth",
    "error.cancel",
    "error.disk",
    "error.rate-limit",
    "error.timeout",
    "history.legacy-v1",
    "i2v.first-image-only",
    "resource.custom-override",
    "standard.fixed.empty",
    "standard.fixed.line",
    "standard.fixed.paragraph",
    "standard.fixed.sentence",
    "standard.generate.single",
    "template.image.landscape",
    "template.static.portrait",
    "template.video.square",
}


def test_scenario_catalog_has_stable_versioned_ids():
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    scenarios = catalog["scenarios"]

    assert catalog["schema_version"] == 1
    assert {scenario["id"] for scenario in scenarios} == EXPECTED_SCENARIOS
    assert all(
        set(scenario)
        == {"expected_capabilities", "id", "input", "mode", "params", "pipeline", "tags"}
        for scenario in scenarios
    )


def test_scenario_catalog_contains_no_credentials_or_machine_paths():
    serialized = CATALOG_PATH.read_text(encoding="utf-8").lower()

    assert "/users/" not in serialized
    assert "api_key" not in serialized
    assert "authorization" not in serialized
    assert "password" not in serialized
