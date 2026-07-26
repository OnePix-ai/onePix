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
    "standard.bgm.loop",
    "standard.bgm.none",
    "standard.bgm.truncate",
    "standard.persistence-warning",
    "standard.runninghub.concurrent",
    "template.image.landscape",
    "template.static.portrait",
    "template.video.square",
}
SCENARIO_FIELDS = {
    "expected_capabilities",
    "input",
    "mode",
    "params",
    "pipeline",
    "tags",
}


def _load_catalog():
    def reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
        catalog: dict[str, object] = {}
        for key, value in pairs:
            if key in catalog:
                raise ValueError(f"Duplicate JSON key: {key}")
            catalog[key] = value
        return catalog

    return json.loads(
        CATALOG_PATH.read_text(encoding="utf-8"),
        object_pairs_hook=reject_duplicate_keys,
    )


def test_scenario_catalog_has_stable_versioned_ids():
    catalog = _load_catalog()
    scenarios = catalog["scenarios"]

    assert catalog["schema_version"] == 1
    assert isinstance(scenarios, dict)
    assert set(scenarios) == EXPECTED_SCENARIOS
    assert len(scenarios) == len(EXPECTED_SCENARIOS)
    assert all(
        set(scenario) == SCENARIO_FIELDS
        and isinstance(scenario["pipeline"], str)
        and isinstance(scenario["mode"], str)
        and isinstance(scenario["input"], str | list)
        and isinstance(scenario["params"], dict)
        and isinstance(scenario["expected_capabilities"], list)
        and all(isinstance(capability, str) for capability in scenario["expected_capabilities"])
        and isinstance(scenario["tags"], list)
        and all(isinstance(tag, str) for tag in scenario["tags"])
        for scenario in scenarios.values()
    )


def test_scenario_catalog_contains_no_credentials_or_machine_paths():
    serialized = CATALOG_PATH.read_text(encoding="utf-8").lower()

    assert "/users/" not in serialized
    assert "api_key" not in serialized
    assert "authorization" not in serialized
    assert "password" not in serialized
