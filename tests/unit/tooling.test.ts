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
