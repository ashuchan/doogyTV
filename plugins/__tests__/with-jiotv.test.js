const fs = require("fs");
const os = require("os");
const path = require("path");
const withJioTv = require("../with-jiotv");

const {
  NETWORK_SECURITY_CONFIG_XML,
  PROGUARD_BLOCK,
  upsertProguardBlock,
  assertNoJioTvIntentScheme,
  applyJioTvManifest,
  applyJioTvDangerousFiles,
} = withJioTv;

describe("plugins/with-jiotv", () => {
  it("adds ACCESS_NETWORK_STATE and networkSecurityConfig idempotently", () => {
    const manifest = {
      manifest: {
        "uses-permission": [{ $: { "android:name": "android.permission.INTERNET" } }],
        application: [
          {
            $: { "android:allowBackup": "false" },
            activity: [
              {
                "intent-filter": [
                  { data: [{ $: { "android:scheme": "doggytv" } }] },
                ],
              },
            ],
          },
        ],
      },
    };

    applyJioTvManifest(manifest);
    applyJioTvManifest(manifest);

    const netStateCount = manifest.manifest["uses-permission"].filter(
      (p) => p.$["android:name"] === "android.permission.ACCESS_NETWORK_STATE"
    ).length;
    expect(netStateCount).toBe(1);
    expect(manifest.manifest.application[0].$["android:networkSecurityConfig"]).toBe(
      "@xml/network_security_config"
    );
  });

  it("throws if a forbidden jiotv intent-filter scheme is present", () => {
    const manifest = {
      manifest: {
        "uses-permission": [],
        application: [
          {
            $: {},
            activity: [
              {
                "intent-filter": [
                  { data: [{ $: { "android:scheme": "jiotv" } }] },
                ],
              },
            ],
          },
        ],
      },
    };
    expect(() => assertNoJioTvIntentScheme(manifest)).toThrow(/jiotv/i);
    expect(() => applyJioTvManifest(manifest)).toThrow(/jiotv/i);
  });

  it("throws if a forbidden jiotv intent-filter scheme is present on an activity-alias", () => {
    const manifest = {
      manifest: {
        "uses-permission": [],
        application: [
          {
            $: {},
            "activity-alias": [
              {
                "intent-filter": [
                  { data: [{ $: { "android:scheme": "JIOTV" } }] },
                ],
              },
            ],
          },
        ],
      },
    };
    expect(() => assertNoJioTvIntentScheme(manifest)).toThrow(/jiotv/i);
  });

  it("upserts ProGuard block idempotently without duplicating rules", () => {
    const base = "# base rules\n-keep class com.example.Foo { *; }\n";
    const once = upsertProguardBlock(base);
    const twice = upsertProguardBlock(once);
    expect(once).toContain(PROGUARD_BLOCK);
    expect(twice).toBe(once);
    expect(twice.match(/# BEGIN JIOTV_KEEP/g)).toHaveLength(1);
  });

  it("writes network_security_config.xml and proguard-rules.pro idempotently", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jiotv-plugin-"));
    try {
      applyJioTvDangerousFiles(tmp);
      const nscPath = path.join(
        tmp,
        "android",
        "app",
        "src",
        "main",
        "res",
        "xml",
        "network_security_config.xml"
      );
      const pgPath = path.join(tmp, "android", "app", "proguard-rules.pro");
      expect(fs.readFileSync(nscPath, "utf8")).toBe(NETWORK_SECURITY_CONFIG_XML);
      const pg1 = fs.readFileSync(pgPath, "utf8");
      expect(pg1).toContain("icu.jehadurre.jiotv.JioTVModule");

      applyJioTvDangerousFiles(tmp);
      expect(fs.readFileSync(pgPath, "utf8")).toBe(pg1);
      expect(fs.readFileSync(nscPath, "utf8")).toBe(NETWORK_SECURITY_CONFIG_XML);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("registers and executes both android manifest and dangerous mods via withJioTv", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jiotv-mod-"));
    try {
      const cfg = withJioTv({ name: "doggyTV", slug: "doggy-tv" });
      expect(cfg.mods && cfg.mods.android && typeof cfg.mods.android.manifest).toBe("function");
      expect(cfg.mods && cfg.mods.android && typeof cfg.mods.android.dangerous).toBe("function");

      const manifestOut = await cfg.mods.android.manifest({
        modResults: { manifest: { "uses-permission": [], application: [{ $: {} }] } },
        modRequest: { projectRoot: tmp },
      });
      expect(manifestOut.modResults.manifest.application[0].$["android:networkSecurityConfig"]).toBe(
        "@xml/network_security_config"
      );

      await cfg.mods.android.dangerous({
        modResults: {},
        modRequest: { projectRoot: tmp },
      });
      expect(
        fs.existsSync(
          path.join(tmp, "android", "app", "src", "main", "res", "xml", "network_security_config.xml")
        )
      ).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
