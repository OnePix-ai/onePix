from __future__ import annotations

import json
from pathlib import Path

import pytest
from scripts.characterization.run_asset_reference import (
    run_asset_reference_characterization,
)

ONEPIX_ROOT = Path(__file__).resolve().parents[4]
INPUT_FIXTURE = ONEPIX_ROOT / "tests" / "fixtures" / "m6a" / "asset-mixed.input.json"


@pytest.mark.asyncio
async def test_asset_based_reference_runs_exact_eight_stage_offline_fixture_twice():
    fixture = json.loads(INPUT_FIXTURE.read_text(encoding="utf-8"))

    first = await run_asset_reference_characterization(fixture)
    second = await run_asset_reference_characterization(fixture)

    assert first == second
    assert [stage["stage"] for stage in first["trace"]] == [
        "setup_environment",
        "determine_title",
        "generate_content",
        "plan_visuals",
        "initialize_storyboard",
        "produce_assets",
        "post_production",
        "finalize",
    ]
    assert first["output"]["duration_seconds"] == 4
    assert first["output"]["frame_count"] == 3
    assert first["output"]["resolved_assets"] == [
        "asset:image:1",
        "asset:video:2",
        "asset:image:1",
    ]
    assert first["output"]["warnings"] == ["storyboard"]
    assert first["safety"] == {"network_calls": 0, "paid_provider_calls": 0}
