import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('validation', type=Path)
parser.add_argument('remote', type=Path)
parser.add_argument('--draft', action='store_true')
args = parser.parse_args()
local = json.loads(args.validation.read_text())
remote = json.loads(args.remote.read_text())
tag = f'v{local["version"]}'
if isinstance(remote, list):
    matches = [release for release in remote if release['tag_name'] == tag]
    assert len(matches) == 1, tag
    remote = matches[0]
assert remote['tag_name'] == tag
assert remote['draft'] is args.draft and remote['prerelease'] is True
base_url = f'https://github.com/OnePix-ai/onePix/releases/download/{tag}/'
assets = {entry['name']: entry for entry in remote['assets']}
assert len(assets) == len(local['assets']) + 1
assert 'SHA256SUMS.txt' in assets and assets['SHA256SUMS.txt']['state'] == 'uploaded'
for expected in local['assets']:
    name = expected['name']
    asset = assets[name]
    assert asset['state'] == 'uploaded', name
    assert asset['size'] == expected['bytes'], name
    assert asset['digest'] == f'sha256:{expected["sha256"]}', name
    assert asset['browser_download_url'] == f'{base_url}{name}', asset['browser_download_url']
print(f'{tag} draft={args.draft} release assets verified {remote["html_url"]}')
