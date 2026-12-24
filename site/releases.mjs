import { createHash } from "node:crypto";

const repo = "OnePix-ai/onePix";
const stable = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const targets = [["mac-arm64","dmg"], ["mac-x64","dmg"], ["win-x64","exe"]];

function compare(a, b) {
  const left = a.slice(1).split(".").map(BigInt);
  const right = b.slice(1).split(".").map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

export async function fetchReleases(request = fetch) {
  const releases = [];
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GH_TOKEN) headers.Authorization = "Bearer " + process.env.GH_TOKEN;
  for (let page = 1; ; page++) {
    const url = "https://api.github.com/repos/" + repo + "/releases?per_page=100&page=" + page;
    const response = await request(url, { headers, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error("GitHub releases HTTP " + response.status);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error("Invalid release list");
    releases.push(...batch);
    if (batch.length < 100) return releases;
  }
}

// Keep the stable channel and filename preference aligned with the desktop updater.
export function chooseRelease(releases) {
  const latest = releases.filter(r => r.draft === false && r.prerelease === false &&
    typeof r.tag_name === "string" && stable.test(r.tag_name))
    .sort((a, b) => compare(b.tag_name, a.tag_name))[0];
  if (!latest) throw new Error("No public stable vX.Y.Z release");
  const {tag_name: tag, assets} = latest;
  const base = "https://github.com/" + repo + "/releases/download/" + tag + "/";
  function lookup(name) {
    const matches = assets.filter(a => a.name === name);
    if (!matches.length) return;
    const [file] = matches;
    if (matches.length !== 1 || file.state !== "uploaded" || file.browser_download_url !== base + name ||
        !Number.isSafeInteger(file.size) || file.size <= 0 || typeof file.digest !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(file.digest)) {
      throw new Error("Invalid release asset " + name);
    }
    return {name, size: file.size, url: base + name, hash: file.digest.slice(7)};
  }
  const installers = targets.map(([platform, extension]) => {
    const stem = "onePix-" + tag.slice(1) + "-" + platform;
    const file = lookup(stem + "." + extension) ?? lookup(stem + "-unsigned." + extension);
    if (!file) throw new Error("Missing installer " + stem);
    return {...file, platform, unsigned: file.name.endsWith("-unsigned." + extension)};
  });
  const manifest = lookup("SHA256SUMS.txt");
  const checksums = installers.map(f => f.hash + "  " + f.name + "\n").join("");
  const fingerprint = createHash("sha256").update(JSON.stringify({installers, manifest})).digest("hex");
  return {tag, installers, manifest, checksums, fingerprint,
    checksumURL: manifest?.url ?? "SHA256SUMS-" + tag + ".txt"};
}

// Stream the public files without saving or executing the installers. Never forward GH_TOKEN.
async function verify(file, request, keepText = false) {
  if (keepText && file.size > 1024 * 1024) throw new Error("Unexpected checksum list size");
  const res = await request(file.url, {signal: AbortSignal.timeout(keepText ? 30000 : 300000)});
  if (res.status !== 200 || !res.body) throw new Error(file.name + " HTTP " + res.status);
  const hash = createHash("sha256");
  let size = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > file.size) throw new Error("Unexpected download size for " + file.name);
    hash.update(chunk);
    if (keepText) chunks.push(chunk);
  }
  if (size !== file.size || hash.digest("hex") !== file.hash) {
    throw new Error("Size or SHA-256 mismatch for " + file.name);
  }
  if (keepText) return Buffer.concat(chunks).toString("utf8");
}

export async function checkFiles(release, request = fetch, verifyInstallers = false) {
  if (release.manifest) {
    const text = await verify(release.manifest, request, true);
    const entries = text.split(/\r?\n/).map(line => line.match(/^([\da-f]{64}) [ *](?:\.\/)?(.+)$/i));
    for (const file of release.installers) {
      const matches = entries.filter(entry => entry?.[2] === file.name);
      if (matches.length !== 1 || matches[0][1].toLowerCase() !== file.hash) {
        throw new Error("SHA256SUMS.txt mismatch for " + file.name);
      }
    }
  }
  if (verifyInstallers) {
    for (const file of release.installers) {
      await verify(file, request);
      console.log("Verified", file.name, file.size, "bytes");
    }
  }
}

export function canPublish(release, liveHTML, skipUnchanged) {
  const current = liveHTML.match(/<meta name="onepix-release" content="([^"]+)"/)?.[1];
  if (!current) return true; // First deployment over the original static site.
  if (!stable.test(current) || compare(release.tag, current) < 0) {
    throw new Error("Refusing a downgrade from " + current + " to " + release.tag);
  }
  const fingerprint = liveHTML.match(/<meta name="onepix-assets" content="([a-f0-9]{64})"/)?.[1];
  return !skipUnchanged || current !== release.tag || fingerprint !== release.fingerprint;
}

export function renderRelease(template, release) {
  const {tag, installers, checksumURL, fingerprint} = release;
  const count = installers.filter(f => f.unsigned).length;
  const [notice, noticeEN] = count === installers.length
    ? ["以下安装包均标为未签名。", "All installers are marked unsigned."]
    : count === 0
      ? ["安装包的签名状态请以发行说明为准。", "See the release notes for signing details."]
      : ["部分安装包标为未签名，详情见发行说明。", "Some installers are marked unsigned. See the release notes."];
  const values = {
    tag, checksumURL, fingerprint, notice, noticeEN,
    notes: "https://github.com/" + repo + "/releases/tag/" + tag,
  };
  for (const file of installers) values[file.platform] = file.url;
  return template.replace(/\{\{([\w-]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error("Unknown release template field " + key);
    return values[key];
  });
}
