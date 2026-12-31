const fs = require("fs");
const os = require("os");
const path = require("path");
const { syncTypedRoutes } = require("../sync-typed-routes");

describe("syncTypedRoutes", () => {
  const tempDirs = [];

  function makeTempProject(typedRoutes) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doggytv-typed-routes-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "app.json"),
      JSON.stringify({ expo: { experiments: { typedRoutes } } }, null, 2),
      "utf8"
    );
    const routeDir = path.join(dir, "app", "settings");
    fs.mkdirSync(routeDir, { recursive: true });
    fs.writeFileSync(
      path.join(routeDir, "memory-inspector.tsx"),
      "export default function MemoryInspector() { return null; }\n",
      "utf8"
    );
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("generates router.d.ts including /settings/memory-inspector and is idempotent", () => {
    const projectDir = makeTempProject(true);
    const first = syncTypedRoutes(projectDir);
    expect(first.skipped).toBe(false);
    expect(first.updated).toBe(true);
    expect(fs.existsSync(first.outputPath)).toBe(true);

    const dts = fs.readFileSync(first.outputPath, "utf8");
    expect(dts).toContain("`/settings/memory-inspector`");

    const second = syncTypedRoutes(projectDir);
    expect(second.skipped).toBe(false);
    expect(second.updated).toBe(false);
    expect(second.outputPath).toBe(first.outputPath);
  });

  it("skips generation when experiments.typedRoutes is false", () => {
    const projectDir = makeTempProject(false);
    const result = syncTypedRoutes(projectDir);
    expect(result).toEqual({ updated: false, skipped: true });
    expect(fs.existsSync(path.join(projectDir, ".expo", "types", "router.d.ts"))).toBe(false);
  });
});
