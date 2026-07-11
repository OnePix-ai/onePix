import hashlib
import os
import socket
from pathlib import Path

from scripts.characterization.run_reference import REPRESENTATIVE_SCENARIOS, run_scenario

REFERENCE_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE_ROOT = REFERENCE_ROOT.parents[2] / "Pixelle-Video"
RUNTIME_PATHS = ("output", "data", "config.yaml")


def snapshot_runtime_paths(root: Path) -> dict[str, str | None]:
    snapshot: dict[str, str | None] = {}
    for relative in RUNTIME_PATHS:
        path = root / relative
        if not path.exists():
            snapshot[relative] = None
            continue
        digest = hashlib.sha256()
        items = sorted(path.rglob("*")) if path.is_dir() else [path]
        for item in items:
            digest.update(item.relative_to(root).as_posix().encode())
            if item.is_symlink():
                digest.update(b"L")
                digest.update(str(item.readlink()).encode())
            elif item.is_dir():
                digest.update(b"D")
            elif item.is_file():
                digest.update(b"F")
                digest.update(item.read_bytes())
        snapshot[relative] = digest.hexdigest()
    return snapshot


def reject_connection(*args, **kwargs):
    target = args[0] if args else kwargs
    raise AssertionError(f"external connection attempted: {target}")


def test_reference_scenarios_do_not_use_network_or_user_state(monkeypatch, tmp_path: Path):
    source_root = Path(os.environ.get("PIXELLE_REFERENCE_ROOT", DEFAULT_SOURCE_ROOT)).resolve()
    roots = (REFERENCE_ROOT, source_root)
    before = {str(root): snapshot_runtime_paths(root) for root in roots}
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setattr(socket, "create_connection", reject_connection)
    monkeypatch.setattr(socket.socket, "connect", reject_connection)
    monkeypatch.setattr(socket.socket, "connect_ex", reject_connection)

    for scenario_id in REPRESENTATIVE_SCENARIOS:
        run_scenario(scenario_id, tmp_path / "runs" / scenario_id, seed=1)

    assert {str(root): snapshot_runtime_paths(root) for root in roots} == before
    assert not any(home.iterdir())
