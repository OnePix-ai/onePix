import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { loadCompiledAgentSkills } from "../../src/utility/agent/compiled-skills.js";

const temporaryRoots: string[] = [];

afterEach(async context => {
  const roots = temporaryRoots.splice(0);
  if (context.task.result?.state !== "pass") {
    console.error("Retained failed compiled-skill fixtures", roots);
    return;
  }
  await Promise.all(roots.map(root => rm(root, { force: true, recursive: true })));
});

describe("compiled built-in Agent Skills", () => {
  it("ships directing, cinematography and screenwriting as separately selectable text methods with practice cases", async () => {
    const root = join(process.cwd(), "resources");
    const { loadPackagedResourceExamples } = await import("@onepix/resources/node");
    const [loaded, examples] = await Promise.all([loadCompiledAgentSkills(root), loadPackagedResourceExamples(root)]);
    for (const [id, role, outputs] of [
      ["film-directing", "导演", ["blocking", "eyeline", "cut cue"]],
      ["cinematography", "摄影", ["screen direction", "key light", "depth of field"]],
      ["screenwriting", "编剧", ["subtext", "source span", "measured audio"]],
    ] as const) {
      const bundle = loaded.bundles.find(candidate => candidate.manifest.id === id);
      expect(bundle?.manifest).toMatchObject({
        version:"1.0.0", description:expect.stringContaining(role), capabilities:["text"],
        dependencies:{commands:[], skills:[]}, execution:{completion_artifact_kinds:["text"]},
        permissions:{browser:false, scripts:false, credential_slots:[], network_hosts:[], workspace_prefixes:[]},
      });
      expect(bundle?.manifest.effect_requirements).toBeUndefined();
      expect(loaded.manifests.some(manifest => manifest.id === id)).toBe(false);
      const instructions = bundle?.files.find(file => file.path === "SKILL.md")?.content.toLowerCase();
      for (const term of outputs) expect(instructions).toContain(term);
      const cases = examples.body.skills[id]!;
      expect(cases.length).toBeGreaterThanOrEqual(2);
      for (const example of cases) {
        expect(example.execution).toEqual({kind:"text"});
        expect(example.criteria.length).toBeGreaterThan(1);
      }
    }
  });
  it("ships motion planning guidance for scoped HappyWan multi-input generation", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));
    const motion = loaded.bundles.find(bundle => bundle.manifest.id === "image-to-video");
    const instructions = motion?.files.find(file => file.path === "SKILL.md")?.content;
    expect(instructions).toContain("reference_task_type");
    expect(instructions).toContain("return_last_frame");
    expect(instructions).toContain("execution policy");
  });
  it("ships the selectable FFmpeg method without making it a pipeline or granting media effects", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));
    const ffmpeg = loaded.bundles.find(bundle => bundle.manifest.id === "ffmpeg");
    expect(ffmpeg?.manifest).toMatchObject({
      version: "1.0.0",
      dependencies: { commands: [], skills: [] },
      permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
    });
    expect(loaded.manifests.some(manifest => manifest.id === "ffmpeg")).toBe(false);
    expect(ffmpeg?.manifest.effect_requirements).toBeUndefined();
    const guidance = ffmpeg?.files.find(file => file.path === "SKILL.md")?.content;
    for (const entry of ["creation.media.inspect", "audio-levels", "video-properties", "creation.asset.analyze", "transition_frames", "creation.quality.review", "ready-prefix"]) {
      expect(guidance).toContain(entry);
    }
  });
  it("loads the current short-drama cue contract and recovery rules from its actual packaged main guidance",async()=>{
    const loaded=await loadCompiledAgentSkills(join(process.cwd(),"resources")),bundle=loaded.bundles.find(row=>row.manifest.id==="short-drama")!;
    expect(bundle.manifest).toMatchObject({version:"2.0.0",planning:{input_schema_id:"onepix.execution.short-drama.v2"}});
    const main=bundle.files.find(file=>file.path==="SKILL.md")!;expect(main.encoding).toBe("utf8");
    for(const rule of ["dialogue_cues","speaker_targets","driving_audio_left","driving_audio_right","video.silent","video.fallback","UNKNOWN","A/B/A","not-assessed"])expect(main.content).toContain(rule);
    expect(main.content).not.toContain("keep a single visible speaking mouth");
    expect(bundle.manifest.permissions).toMatchObject({browser:false,credential_slots:[],network_hosts:[],scripts:false});
  });
  it("covers every shipped skill with its exact packaged example", async () => {
    const { loadPackagedResourceExamples } = await import("@onepix/resources/node");
    const root = join(process.cwd(), "resources"), loaded = await loadCompiledAgentSkills(root), examples = await loadPackagedResourceExamples(root);
    expect(Object.keys(examples.body.skills).sort()).toEqual(loaded.bundles.map(bundle => bundle.manifest.id).sort());
  });
  it("loads primary planning policy directly from the current skill package", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));
    const primary = loaded.bundles.find(bundle => bundle.manifest.id === "script-to-video");
    expect(primary?.manifest).toMatchObject({
      planning: {
        pipeline: { id: "standard", version: "1.0.0" },
        allowed_tools: expect.arrayContaining([{ id: "media.render", version: "1.0.0" }]),
        input_schema: { type: "object" },
        output_schema: { type: "object" },
      },
    });
  });
  it("restores V1 compatibility manifests and verified V2 runtime bundles", async () => {
    const loaded = await loadCompiledAgentSkills(join(process.cwd(), "resources"));

    expect(loaded.manifests).toHaveLength(10);
    expect(loaded.bundles).toHaveLength(22);
    expect(loaded.bundles.find(({ manifest }) => manifest.id === "web-research"))
      .toMatchObject({ manifest: { schema_version: 2, version: "1.0.0" } });
    expect(loaded.bundles.find(({ manifest }) => manifest.id === "browser-research"))
      .toMatchObject({
        manifest: {
          dependencies: {
            commands: expect.arrayContaining([
              { id: "browser.open", version: "1.0.0" },
              { id: "browser.follow", version: "1.0.0" },
            ]),
          },
          permissions: { browser: true },
        },
      });
    expect(loaded.bundles.filter(({ manifest }) =>
      manifest.id === "exa-search-connector" || manifest.id === "tavily-search-connector"
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({
        manifest: expect.objectContaining({
          permissions: expect.objectContaining({ browser: false }),
        }),
      }),
    ]));
  });

  it("rejects bundle byte drift before registration", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-compiled-skills-"));
    temporaryRoots.push(root);
    await cp(join(process.cwd(), "resources", "compiled-skills"), join(root, "compiled-skills"), {
      recursive: true,
    });
    const index = JSON.parse(await readFile(join(root, "compiled-skills", "index.v2.json"), "utf8")) as {
      entries: Array<{ path: string }>;
    };
    const path = join(root, "compiled-skills", index.entries[0]!.path);
    await writeFile(path, `${await readFile(path, "utf8")}\n`, "utf8");

    await expect(loadCompiledAgentSkills(root)).rejects.toThrow("invalid");
  });
});
