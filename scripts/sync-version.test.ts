import { describe, expect, it } from "vitest";
import { cargoPackageVersion, parseArgs } from "./sync-version.mjs";
import { parseArgs as parseSyncReleasesArgs } from "./sync-releases.mjs";

describe("sync-version helpers", () => {
  it("parses check, set, and tag CLI options strictly", () => {
    expect(parseArgs(["node", "sync-version.mjs", "--check", "--tag", "v0.3.1"])).toEqual({
      check: true,
      set: null,
      tag: "v0.3.1",
    });
    expect(parseArgs(["node", "sync-version.mjs", "--set", "0.3.2"])).toEqual({
      check: false,
      set: "0.3.2",
      tag: null,
    });
    expect(() => parseArgs(["node", "sync-version.mjs", "--check", "--set", "0.3.2"])).toThrow();
    expect(() => parseArgs(["node", "sync-version.mjs", "--unknown"])).toThrow();
  });

  it("extracts version from [package] section without confusing dependency versions", () => {
    const toml = `[package]\nname = "gp-ladder"\nversion = "0.3.1"\n\n[dependencies]\nserde = { version = "1.0" }\n`;
    expect(cargoPackageVersion(toml)).toBe("0.3.1");
    expect(() => cargoPackageVersion("[dependencies]\nserde = \"1\"")).toThrow();
  });
});

describe("sync-releases CLI argument parsing", () => {
  it("supports --out and --strict and rejects missing or unknown flags", () => {
    const res = parseSyncReleasesArgs(["--out", "tmp/rel.json", "--strict"]);
    expect(res.strict).toBe(true);
    expect(res.out.endsWith("tmp/rel.json")).toBe(true);
    expect(() => parseSyncReleasesArgs(["--out"])).toThrow();
    expect(() => parseSyncReleasesArgs(["--bogus"])).toThrow();
  });
});
