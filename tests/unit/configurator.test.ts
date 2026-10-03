import { describe, expect, it, vi } from "vitest";
import { copySnippet, parseConfiguration } from "../../src/browser/configurator.js";
import { renderConfiguratorPage } from "../../src/render/configurator.js";
import { SNIPPET_TYPES } from "../../src/shared/snippets.js";
import { serviceConfig } from "../helpers/service-fixture.js";

const inputs = { user: "  Demo_User  ", count: "10", theme: "dark", width: "600" };

describe("configurator controls", () => {
  it("trims only the username and uses the shared option grammar", () => {
    expect(parseConfiguration(inputs)).toEqual({
      user: "Demo_User",
      count: 10,
      theme: "dark",
      width: 600,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { user: "" },
    { count: "0" },
    { count: "1e1" },
    { count: "1.5" },
    { count: " 10 " },
    { theme: "auto" },
    { width: "321" },
  ])("rejects invalid settings before generating URLs: %j", (override) => {
    expect(() => parseConfiguration({ ...inputs, ...override })).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("copies exact snippet text without HTML escaping it again", async () => {
    const clipboard = { writeText: vi.fn(async () => {}) };
    await copySnippet(
      '<img src="https://widget.example/widget.png?user=demo&amp;count=10">',
      clipboard,
    );
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith(
      '<img src="https://widget.example/widget.png?user=demo&amp;count=10">',
    );
  });

  it("rejects missing or denied clipboard access for visible UI handling", async () => {
    await expect(copySnippet("snippet", undefined)).rejects.toThrow(
      "Clipboard access is unavailable.",
    );
    await expect(
      copySnippet("snippet", {
        writeText: async () => {
          throw new Error("Denied");
        },
      }),
    ).rejects.toThrow("Denied");
  });
});

describe("configurator page", () => {
  it("provides labelled controls and no initial provider/image request", () => {
    const html = renderConfiguratorPage(serviceConfig());
    for (const name of ["user", "count", "theme", "width"]) expect(html).toContain(`for="${name}"`);
    expect(html).toContain('<button type="submit">Generate widget</button>');
    expect(html).not.toMatch(/<input id="user"[^>]*value=/u);
    expect(html).not.toMatch(/<img[^>]*\ssrc=/u);
    expect(html).toContain('src="/assets/browser/configurator.js"');
    expect(html).toContain('id="form-feedback" role="alert" tabindex="-1"');
    expect(html).toContain('id="copy-feedback" role="status" aria-live="polite"');
    for (const type of SNIPPET_TYPES) {
      expect(html).toContain(`id="snippet-${type.id}"`);
      expect(html).toContain(`data-copy="${type.id}" disabled`);
    }
    expect(html).toContain("in addition to any current track");
    expect(html).toContain("experimental and unverified");
    expect(html).toContain("there is no guaranteed profile-image refresh interval");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("emits only the configured public origin and the enabled flag", () => {
    const html = renderConfiguratorPage(serviceConfig());
    expect(html).toContain('data-public-origin="https://widget.example"');
    for (const secret of [
      "synthetic-api-key",
      "synthetic-redis-token",
      "synthetic-salt",
      "redis.example",
    ])
      expect(html).not.toContain(secret);
    expect(html).not.toMatch(/<script(?![^>]*src=)[^>]*>|\son[a-z]+="/u);
  });

  it.each([null, serviceConfig({ serviceEnabled: false })])(
    "keeps maintenance configuration non-interactive",
    (config) => {
      const html = renderConfiguratorPage(config);
      expect(html).toContain('data-service-enabled="false"');
      expect(html).toContain("<fieldset disabled>");
      expect(html).toContain("generation is temporarily disabled");
      expect(fetch).not.toHaveBeenCalled();
    },
  );
});
