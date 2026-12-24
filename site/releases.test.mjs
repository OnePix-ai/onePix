import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chooseRelease, checkFiles, renderRelease, canPublish, fetchReleases } from "./releases.mjs";

const hash = body => createHash("sha256").update(body).digest("hex");
const base = "https://github.com/OnePix-ai/onePix/releases/download/";
function fixture(version = "0.10.0", suffix = "-unsigned") {
  const tag_name = "v" + version;
  const asset = (name, body) => ({ name, state: "uploaded", size: body.length, digest: "sha256:" + hash(body),
    browser_download_url: base + tag_name + "/" + name, body });
  const assets = ["mac-arm64", "mac-x64", "win-x64"].map(target => {
    const name = "onePix-" + version + "-" + target + suffix + (target.startsWith("mac") ? ".dmg" : ".exe");
    return asset(name, target);
  });
  const list = assets.map(a => hash(a.body) + "  " + a.name).join("\r\n") + "\r\n";
  assets.push(asset("SHA256SUMS.txt", list));
  return { draft: false, prerelease: false, tag_name, assets };
}
const mockFetch = release => async url =>
  new Response(release.assets.find(a => a.browser_download_url === url).body);

test("compares stable versions numerically, ignoring drafts, RC, beta and mislabeled tags", () => {
  const releases = [fixture("0.9.9"), fixture(), fixture("4.0.0-rc.1"), fixture("3.0.0-beta"),
    {...fixture("5.0.0"), draft:true}, {...fixture("6.0.0"), prerelease:true}, fixture("05.0.0")];
  assert.equal(chooseRelease(releases).tag, "v0.10.0");
  assert.throws(() => chooseRelease(releases.slice(2)));
});

test("reads all pages and refuses a partial response", async () => {
  const pages = [Array(100).fill(fixture()), [fixture("2.0.0")]];
  const releases = await fetchReleases(async url => Response.json(pages[Number(new URL(url).searchParams.get("page")) - 1]));
  assert.equal(chooseRelease(releases).tag, "v2.0.0");
  await assert.rejects(fetchReleases(async () => new Response("", {status: 403})));
});

test("never mixes versions or publishes incomplete, malformed or foreign assets", () => {
  for (const change of [
    r => r.assets.splice(1,1),
    r => r.assets[1].state = "new",
    r => r.assets[0].size = 0,
    r => r.assets[1].browser_download_url = "https://example.org/file",
    r => delete r.assets[2].digest,
    r => r.assets.push(r.assets[2]),
    r => r.assets[3].state = "new",
  ]) {
    const latest = fixture();
    change(latest);
    assert.throws(() => chooseRelease([latest,fixture("0.9.0")]));
  }
});

test("uses the desktop updater's preference, labels unsigned files and never asserts a signature", async () => {
  const template = await readFile(new URL("index.html",import.meta.url),"utf8");
  const data = fixture();
  const plain = fixture("0.10.0","");
  plain.assets.push(...data.assets.slice(0,3));
  const html = renderRelease(template, chooseRelease([plain]));
  assert.match(html,/v0\.10\.0\/onePix-0\.10\.0-mac-arm64\.dmg/);
  assert.doesNotMatch(html,/-unsigned|已签名|\{\{|v0\.1\.0/);
  const unsigned = renderRelease(template, chooseRelease([data]));
  assert.match(unsigned,/未签名/);
  assert.match(unsigned,/unsigned/);
  assert.match(unsigned,/v0\.10\.0\/SHA256SUMS.txt/);
  data.assets[0] = plain.assets[0];
  const mixed = renderRelease(template,chooseRelease([data]));
  assert.match(mixed,/部分/);
});

test("checks the manifest itself, its three entries and the streamed installer bytes", async () => {
  const valid = fixture();
  await checkFiles(chooseRelease([valid]),mockFetch(valid),true);
  for (const change of [
    r => r.assets[3].body = r.assets[3].body.replace(/^./, "X"),
    r => r.assets[2].body = "xxxxxxx",
    r => r.assets[2].body = "",
    r => r.assets[1].digest = "sha256:" + "0".repeat(64),
    r => {const m = r.assets[3]; m.body += m.body; m.size = m.body.length; m.digest = "sha256:" + hash(m.body);},
  ]) {
    const broken = fixture();
    change(broken);
    await assert.rejects(checkFiles(chooseRelease([broken]),mockFetch(broken),true));
  }
  await assert.rejects(checkFiles(chooseRelease([valid]),async () => new Response("",{status:404}),true));
});

test("without an upstream list, builds a versioned checksum file from verified assets", async () => {
  const data = fixture();
  const expected = data.assets.pop();
  const release = chooseRelease([data]);
  await checkFiles(release,mockFetch(data),true);
  assert.equal(release.checksums,expected.body.replaceAll("\r",""));
  assert.equal(release.checksumURL,"SHA256SUMS-v0.10.0.txt");
});

test("prevents downgrades and skips unchanged automatic builds, but allows initial and forced deployments", () => {
  const release = chooseRelease([fixture()]);
  const live = '<meta name="onepix-release" content="v0.10.0"><meta name="onepix-assets" content="' + release.fingerprint + '">';
  assert.equal(canPublish(release,live,true),false);
  assert.equal(canPublish(release,"",true),true);
  assert.equal(canPublish(release,live,false),true);
  assert.equal(canPublish(release,live.replace("0.10","0.9"),true),true);
  assert.throws(() => canPublish(release,live.replace("0.10","0.11"),false));
});

test("refreshes the same version after an asset is replaced or a missing checksum file arrives", () => {
  const data = fixture();
  const current = chooseRelease([data]);
  const live = '<meta name="onepix-release" content="' + current.tag + '"><meta name="onepix-assets" content="' + current.fingerprint + '">';
  data.assets[1].digest = "sha256:" + hash("new file");
  assert.equal(canPublish(chooseRelease([data]),live,true),true);
  const noList = fixture();
  noList.assets.pop();
  const old = live.replace(current.fingerprint, chooseRelease([noList]).fingerprint);
  assert.equal(canPublish(current,old,true),true);
});
