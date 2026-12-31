const fs = require("fs");
const os = require("os");
const path = require("path");
const withTvMemory = require("../with-tv-memory");

const {
  PROGUARD_TV_MEMORY_BLOCK,
  DOGGY_APP_GLIDE_MODULE_KT,
  upsertTvMemoryProguardBlock,
  applyExcludeAppGlideModule,
  applyAppGlideCompiler,
  applyHermesMmapPackaging,
  applyMainApplicationHooks,
  applyGradlePropertiesMod,
  applyTvMemoryDangerousFiles,
} = withTvMemory;

describe("plugins/with-tv-memory", () => {
  it("disables Fresco GIF and WebP in gradle.properties mod", () => {
    const input = [
      { type: "property", key: "expo.gif.enabled", value: "true" },
      { type: "property", key: "expo.webp.enabled", value: "true" },
      { type: "property", key: "android.useAndroidX", value: "true" },
    ];
    const out = applyGradlePropertiesMod(input);
    const gif = out.find((p) => p.key === "expo.gif.enabled");
    const webp = out.find((p) => p.key === "expo.webp.enabled");
    const androidx = out.find((p) => p.key === "android.useAndroidX");
    const proguard = out.find((p) => p.key === "android.enableProguardInReleaseBuilds");

    expect(gif).toEqual({ type: "property", key: "expo.gif.enabled", value: "false" });
    expect(webp).toEqual({ type: "property", key: "expo.webp.enabled", value: "false" });
    expect(androidx).toEqual({ type: "property", key: "android.useAndroidX", value: "true" });
    expect(proguard).toEqual({ type: "property", key: "android.enableProguardInReleaseBuilds", value: "true" });

    // Idempotency
    const out2 = applyGradlePropertiesMod(out);
    expect(out2).toEqual(out);
  });

  it("injects excludeAppGlideModule = true into root build.gradle", () => {
    const base = `buildscript {
    ext {
        buildToolsVersion = '35.0.0'
    }
}`;
    const modified = applyExcludeAppGlideModule(base);
    expect(modified).toContain("excludeAppGlideModule = true");

    const twice = applyExcludeAppGlideModule(modified);
    expect(twice).toBe(modified);
  });

  it("injects kapt plugin and Glide compiler dependency into app build.gradle", () => {
    const base = `apply plugin: "com.android.application"
apply plugin: "org.jetbrains.kotlin.android"

dependencies {
    implementation("com.facebook.react:react-android")
}`;
    const modified = applyAppGlideCompiler(base);
    expect(modified).toContain('apply plugin: "kotlin-kapt"');
    expect(modified).toContain('kapt "com.github.bumptech.glide:compiler:4.16.0"');

    const twice = applyAppGlideCompiler(modified);
    expect(twice).toBe(modified);
  });

  it("injects Hermes mmap uncompressed bundle configuration", () => {
    const base = `android {
    androidResources {
        ignoreAssetsPattern '!.svn:!.git'
    }
}`;
    const modified = applyHermesMmapPackaging(base);
    expect(modified).toContain('noCompress += ["bundle"]');

    const twice = applyHermesMmapPackaging(modified);
    expect(twice).toBe(modified);
  });

  it("injects onTrimMemory and onLowMemory into MainApplication.kt", () => {
    const base = `class MainApplication : Application(), ReactApplication {
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}`;
    const modified = applyMainApplicationHooks(base);
    expect(modified).toContain("TvMemoryGovernor.onTrimMemory(this, level)");
    expect(modified).toContain("TvMemoryGovernor.onLowMemory(this)");

    const twice = applyMainApplicationHooks(modified);
    expect(twice).toBe(modified);
  });

  it("upserts TV_MEMORY ProGuard block idempotently", () => {
    const base = `# BEGIN JIOTV_KEEP\n-keep class com.ashuchan.jiotv.** { *; }\n# END JIOTV_KEEP\n`;
    const once = upsertTvMemoryProguardBlock(base);
    const twice = upsertTvMemoryProguardBlock(once);

    expect(once).toContain(PROGUARD_TV_MEMORY_BLOCK);
    expect(PROGUARD_TV_MEMORY_BLOCK).toContain("-keep class com.facebook.react.fabric.Binding { *; }");
    expect(once).toContain("# BEGIN JIOTV_KEEP");
    expect(twice).toBe(once);
    expect(twice.match(/# BEGIN TV_MEMORY_KEEP/g)).toHaveLength(1);
  });

  it("writes DoggyTvAppGlideModule.kt and proguard-rules.pro into projectRoot", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tv-memory-test-"));
    try {
      applyTvMemoryDangerousFiles(tmp);
      const glidePath = path.join(
        tmp,
        "android",
        "app",
        "src",
        "main",
        "java",
        "com",
        "ashuchan",
        "doggytv",
        "DoggyTvAppGlideModule.kt"
      );
      const pgPath = path.join(tmp, "android", "app", "proguard-rules.pro");

      expect(fs.existsSync(glidePath)).toBe(true);
      expect(fs.readFileSync(glidePath, "utf8")).toBe(DOGGY_APP_GLIDE_MODULE_KT);

      expect(fs.existsSync(pgPath)).toBe(true);
      expect(fs.readFileSync(pgPath, "utf8")).toContain("DoggyTvAppGlideModule");

      // Running again should be identical
      applyTvMemoryDangerousFiles(tmp);
      expect(fs.readFileSync(glidePath, "utf8")).toBe(DOGGY_APP_GLIDE_MODULE_KT);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles fallback cases when blocks are missing in build files", () => {
    // Missing buildscript block in root build.gradle
    const fallbackBuildGradle = applyExcludeAppGlideModule("// Empty file\n");
    expect(fallbackBuildGradle).toContain("buildscript {\n    ext.excludeAppGlideModule = true\n}\n");

    // Missing androidResources block in app build.gradle
    const fallbackAppBuild = applyHermesMmapPackaging("android {\n    compileSdk 35\n}\n");
    expect(fallbackAppBuild).toContain('androidResources {\n        noCompress += ["bundle"]\n    }');
  });

  it("registers and executes all configured android mods via withTvMemory", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tv-memory-mods-"));
    try {
      const cfg = withTvMemory({ name: "doggyTv", slug: "doggytv" });
      expect(cfg.mods && cfg.mods.android).toBeDefined();

      // Execute gradleProperties mod
      const gpRes = await cfg.mods.android.gradleProperties({
        modResults: [{ type: "property", key: "expo.gif.enabled", value: "true" }],
        modRequest: { projectRoot: tmp },
      });
      expect(gpRes.modResults.find((p) => p.key === "expo.gif.enabled")?.value).toBe("false");

      // Execute projectBuildGradle mod
      const pbgRes = await cfg.mods.android.projectBuildGradle({
        modResults: { contents: "buildscript {\n    ext {\n        buildToolsVersion = '35.0.0'\n    }\n}\n" },
        modRequest: { projectRoot: tmp },
      });
      expect(pbgRes.modResults.contents).toContain("excludeAppGlideModule = true");

      // Execute appBuildGradle mod
      const abgRes = await cfg.mods.android.appBuildGradle({
        modResults: { contents: 'apply plugin: "org.jetbrains.kotlin.android"\nandroid {\n    androidResources {}\n}\ndependencies {}\n' },
        modRequest: { projectRoot: tmp },
      });
      expect(abgRes.modResults.contents).toContain('apply plugin: "kotlin-kapt"');
      expect(abgRes.modResults.contents).toContain('noCompress += ["bundle"]');

      // Execute mainApplication mod
      const maRes = await cfg.mods.android.mainApplication({
        modResults: { contents: "override fun onConfigurationChanged(newConfig: Configuration) {\n  }\n" },
        modRequest: { projectRoot: tmp },
      });
      expect(maRes.modResults.contents).toContain("TvMemoryGovernor.onTrimMemory(this, level)");

      // Execute dangerous mod
      await cfg.mods.android.dangerous({
        modResults: {},
        modRequest: { projectRoot: tmp },
      });
      const glidePath = path.join(
        tmp,
        "android",
        "app",
        "src",
        "main",
        "java",
        "com",
        "ashuchan",
        "doggytv",
        "DoggyTvAppGlideModule.kt"
      );
      expect(fs.existsSync(glidePath)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
