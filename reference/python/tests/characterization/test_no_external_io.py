import hashlib
import os
import socket
from pathlib import Path

import pytest
from scripts.characterization.run_reference import (
    REPRESENTATIVE_SCENARIOS,
    run_scenario,
)

ONEPIX_ROOT = Path(__file__).resolve().parents[4]
DEFAULT_SOURCE_ROOT = ONEPIX_ROOT.parent / "Pixelle-Video"
RUNTIME_PATHS = ("output", "data", "config.yaml")


def snapshot_runtime_paths(root: Path) -> dict[str, str | None]:
    snapshot: dict[str, str | None] = {}
    for relative in RUNTIME_PATHS:
        path = root / relative
        if not path.exists() and not path.is_symlink():
            snapshot[relative] = None
            continue
        digest = hashlib.sha256()
        items = [path]
        if path.is_dir():
            items.extend(sorted(path.rglob("*")))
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


def install_network_guard(monkeypatch) -> None:
    monkeypatch.setattr(socket, "create_connection", reject_connection)
    for method in ("connect", "connect_ex", "sendto", "sendmsg"):
        if hasattr(socket.socket, method):
            monkeypatch.setattr(socket.socket, method, reject_connection)


def test_snapshot_distinguishes_absent_path_from_dangling_symlink(tmp_path: Path):
    root = tmp_path / "repo"
    root.mkdir()
    before = snapshot_runtime_paths(root)

    (root / "output").symlink_to("missing-output", target_is_directory=True)

    assert snapshot_runtime_paths(root)["output"] != before["output"]


def test_snapshot_records_runtime_root_symlink_target(tmp_path: Path):
    root = tmp_path / "repo"
    root.mkdir()
    for target_name in ("output-a", "output-b"):
        target = tmp_path / target_name
        target.mkdir()
        (target / "result.txt").write_text("same contents")

    output = root / "output"
    output.symlink_to(tmp_path / "output-a", target_is_directory=True)
    before = snapshot_runtime_paths(root)
    output.unlink()
    output.symlink_to(tmp_path / "output-b", target_is_directory=True)

    assert snapshot_runtime_paths(root)["output"] != before["output"]


def test_network_guard_rejects_stream_and_datagram_egress(monkeypatch):
    install_network_guard(monkeypatch)

    with pytest.raises(AssertionError, match="external connection attempted"):
        socket.create_connection(("fixture.invalid", 443))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as datagram:
        with pytest.raises(AssertionError, match="external connection attempted"):
            datagram.sendto(b"fixture", ("fixture.invalid", 443))
        if hasattr(datagram, "sendmsg"):
            with pytest.raises(AssertionError, match="external connection attempted"):
                datagram.sendmsg([b"fixture"], [], 0, ("fixture.invalid", 443))


def test_reference_scenarios_do_not_use_network_or_user_state(monkeypatch, tmp_path: Path):
    source_root = Path(os.environ.get("PIXELLE_REFERENCE_ROOT", DEFAULT_SOURCE_ROOT)).resolve()
    roots = (ONEPIX_ROOT, source_root)
    before = {str(root): snapshot_runtime_paths(root) for root in roots}
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    install_network_guard(monkeypatch)

    for scenario_id in REPRESENTATIVE_SCENARIOS:
        run_scenario(scenario_id, tmp_path / "runs" / scenario_id, seed=1)

    assert {str(root): snapshot_runtime_paths(root) for root in roots} == before
    assert not any(home.iterdir())
