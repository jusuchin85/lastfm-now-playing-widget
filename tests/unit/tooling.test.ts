import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);

it("rejects browser imports of server source and server dependencies before emission", async () => {
  const cacheDirectory = fileURLToPath(new URL("../../node_modules/.cache/", import.meta.url));
  await mkdir(cacheDirectory, { recursive: true });
  const directory = await mkdtemp(join(cacheDirectory, "lastfm-widget-boundary-"));
  try {
    await mkdir(join(directory, "src/browser"), { recursive: true });
    await mkdir(join(directory, "src/shared"), { recursive: true });
    const config = {
      extends: fileURLToPath(new URL("../../tsconfig.browser.json", import.meta.url)),
      compilerOptions: {
        rootDir: "./src",
        outDir: "./output",
        tsBuildInfoFile: "./cache/browser.tsbuildinfo",
      },
      include: ["src/browser/**/*.ts", "src/shared/**/*.ts"],
      exclude: [],
    };
    await Promise.all([
      writeFile(join(directory, "package.json"), '{"type":"module"}'),
      writeFile(join(directory, "tsconfig.json"), JSON.stringify(config)),
      writeFile(join(directory, "src/shared/value.ts"), 'export const value = "browser-safe";\n'),
      writeFile(join(directory, "src/server.ts"), 'export const value = "server-only";\n'),
      writeFile(
        join(directory, "src/browser/entry.ts"),
        'export { value } from "../shared/value.js";\n',
      ),
    ]);

    const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
    const args = [tsc, "-p", join(directory, "tsconfig.json"), "--pretty", "false"];
    await execute(process.execPath, args);
    expect(await readFile(join(directory, "output/browser/entry.js"), "utf8")).toContain(
      "../shared/value.js",
    );

    for (const specifier of ["../server.js", "node:buffer", "express"]) {
      await writeFile(
        join(directory, "src/browser/entry.ts"),
        `import * as dependency from "${specifier}";\nexport { dependency };\n`,
      );
      await expect(
        execute(process.execPath, args),
        `Browser import: ${specifier}`,
      ).rejects.toMatchObject({
        stdout: expect.stringMatching(/TS(?:6307|2307|2591)/u),
      });
    }
    await expect(stat(join(directory, "output/server.js"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

it("pins CI workflow actions to full commit SHAs with least-privilege permissions and no live-service steps", async () => {
  const workflowPath = fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url));
  const workflow = await readFile(workflowPath, "utf8");

  expect(workflow).toContain("permissions:\n  contents: read");
  expect(workflow).toContain("runs-on: ubuntu-24.04");
  expect(workflow).toContain("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
  expect(workflow).toContain("persist-credentials: false");
  expect(workflow).toContain("actions/setup-node@820762786026740c76f36085b0efc47a31fe5020");
  expect(workflow).toContain('node-version: "24"');
  expect(workflow).toContain("npx playwright install --with-deps chromium firefox webkit");
  expect(workflow).toContain("npm run verify");
  expect(workflow).not.toContain("test:redis");
  expect(workflow).not.toContain("LASTFM_API_KEY");
  expect(workflow).not.toContain("UPSTASH_REDIS_REST_TOKEN");
});

it("validates Vercel bundle packaging, static asset boundaries, and Linux native binding checks", async () => {
  const rootDir = fileURLToPath(new URL("../..", import.meta.url));
  const checkBundlePath = fileURLToPath(new URL("../../scripts/check-bundle.mjs", import.meta.url));
  const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
  await execute(process.execPath, [tsc, "-p", join(rootDir, "tsconfig.server.json")]);
  await execute(process.execPath, [tsc, "-p", join(rootDir, "tsconfig.browser.json")]);

  const { stdout } = await execute(process.execPath, [checkBundlePath]);
  expect(JSON.parse(stdout.trim())).toMatchObject({
    event: "BUNDLE_VERIFIED",
    fontGitBlobSha1: "f56224957fb13a81b4c14bac34f2f058a017f9fb",
  });

  const cacheDirectory = fileURLToPath(new URL("../../node_modules/.cache/", import.meta.url));
  await mkdir(cacheDirectory, { recursive: true });
  const fakeVercelDir = await mkdtemp(join(cacheDirectory, "lastfm-vercel-output-"));
  try {
    await expect(
      execute(process.execPath, [
        checkBundlePath,
        "--require-vercel-output",
        "--vercel-output",
        fakeVercelDir,
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("missing assets/fonts/NotoSansCJKjp-Regular.otf"),
    });
  } finally {
    await rm(fakeVercelDir, { recursive: true, force: true });
  }
}, 20_000);
