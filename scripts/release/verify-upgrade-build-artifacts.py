import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

parser = argparse.ArgumentParser()
parser.add_argument('version')
parser.add_argument('source')
parser.add_argument('downloaded', type=Path)
parser.add_argument('publish_dir', type=Path)
args = parser.parse_args()

platforms = {
    'darwin-arm64': ('mac-arm64', {'dmg', 'zip'}, 'dmg'),
    'darwin-x64': ('mac-x64', {'dmg', 'zip'}, 'dmg'),
    'win32-x64': ('win-x64', {'exe'}, 'exe'),
}

def sha256(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()

verified = []
for target, (platform, extensions, release_ext) in platforms.items():
    name = f'onepix-{args.version}-{target}-unsigned-{args.source}'
    directory = args.downloaded / name
    report_file = directory / 'BUILD-INFO.json'
    report = json.loads(report_file.read_text())
    metadata = {key: report[key] for key in report if key != 'assets'}
    assert metadata == {
        'schema_version': 1, 'unsigned_test_package': True, 'developer_signed': False,
        'notarized': False, 'source_commit': args.source, 'version': args.version,
        'target': target,
    }, metadata
    assets = {asset['name']: asset for asset in report['assets']}
    expected = {f'onePix-{args.version}-{platform}-unsigned.{ext}' for ext in extensions}
    assert set(assets) == expected and len(report['assets']) == len(expected), assets
    checksums = {'BUILD-INFO.json': sha256(report_file)}
    for filename, asset in assets.items():
        package = directory / filename
        assert package.is_file() and not package.is_symlink(), package
        assert package.stat().st_size == asset['bytes'] > 0, filename
        assert re.fullmatch(r'[0-9a-f]{64}', asset['sha256']), filename
        checksums[filename] = sha256(package)
        assert checksums[filename] == asset['sha256'], filename
        if package.suffix == f'.{release_ext}':
            verified.append((package, asset))
    recorded = dict((value[1], value[0]) for value in (
        line.split('  ', 1) for line in (directory / 'SHA256SUMS.txt').read_text().splitlines()
    ))
    assert recorded == checksums, target
    print(f'{args.version} {target} verified {len(assets)} CI assets')

args.publish_dir.mkdir(parents=True)
for package, asset in verified:
    copied = args.publish_dir / package.name
    shutil.copyfile(package, copied)
    assert sha256(copied) == asset['sha256'], package.name
(args.publish_dir / 'SHA256SUMS.txt').write_text(''.join(
    f'{asset["sha256"]}  {asset["name"]}\n' for _, asset in verified
))
(args.publish_dir.parent / f'{args.version}-validated.json').write_text(json.dumps(
    {'version': args.version, 'source_commit': args.source, 'assets': [asset for _, asset in verified]},
    indent=2,
) + '\n')
