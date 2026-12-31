const fs = require("fs");
const path = require("path");
const {
  withProjectBuildGradle,
  withAppBuildGradle,
  withMainApplication,
  withGradleProperties,
  withDangerousMod,
} = require("@expo/config-plugins");

const PROGUARD_TV_MEMORY_BEGIN = "# BEGIN TV_MEMORY_KEEP";
const PROGUARD_TV_MEMORY_END = "# END TV_MEMORY_KEEP";
const PROGUARD_TV_MEMORY_BLOCK = `${PROGUARD_TV_MEMORY_BEGIN}
# Keep Glide AppGlideModule and generated Glide classes
-keep public class com.ashuchan.doggytv.DoggyTvAppGlideModule { *; }
-keep public class * extends com.bumptech.glide.module.AppGlideModule { *; }
-keep class com.bumptech.glide.GeneratedAppGlideModuleImpl { *; }
-keep public class * implements com.bumptech.glide.module.GlideModule { *; }

# Keep TvMemory module classes and registry
-keep class com.ashuchan.tvmemory.** { *; }
-keepclasseswithmembers class com.ashuchan.tvmemory.** { *; }

# Keep Glide annotations and enum values for DecodeFormat
-keepattributes *Annotation*
-keepclassmembers enum com.bumptech.glide.load.DecodeFormat { *; }

# Keep React Native 0.76 Fabric Binding interface referenced via JNI descriptor (FabricUIManager.mBinding)
-keep class com.facebook.react.fabric.Binding { *; }
${PROGUARD_TV_MEMORY_END}`;

const DOGGY_APP_GLIDE_MODULE_KT = `package com.ashuchan.doggytv

import android.content.Context
import com.ashuchan.tvmemory.DoggyGlidePolicy
import com.bumptech.glide.GlideBuilder
import com.bumptech.glide.annotation.GlideModule
import com.bumptech.glide.module.AppGlideModule

@GlideModule
class DoggyTvAppGlideModule : AppGlideModule() {
  override fun applyOptions(context: Context, builder: GlideBuilder) {
    super.applyOptions(context, builder)
    DoggyGlidePolicy.applyBounds(context, builder)
  }

  override fun isManifestParsingEnabled(): Boolean = false
}
`;

function upsertTvMemoryProguardBlock(existingContent) {
  const escapedBegin = PROGUARD_TV_MEMORY_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = PROGUARD_TV_MEMORY_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockRe = new RegExp(`${escapedBegin}[\\s\\S]*?${escapedEnd}`, "m");
  if (blockRe.test(existingContent)) {
    return existingContent.replace(blockRe, PROGUARD_TV_MEMORY_BLOCK);
  }
  const trimmed = existingContent.replace(/\s+$/, "");
  return `${trimmed}\n\n${PROGUARD_TV_MEMORY_BLOCK}\n`;
}

function applyExcludeAppGlideModule(projectBuildGradle) {
  let content = projectBuildGradle;
  if (!content.includes("excludeAppGlideModule = true")) {
    const extMatch = content.match(/buildscript\s*\{\s*ext\s*\{/m);
    if (extMatch) {
      content = content.replace(
        /buildscript\s*\{\s*ext\s*\{/m,
        "buildscript {\n    ext {\n        excludeAppGlideModule = true"
      );
    } else {
      content = `buildscript {\n    ext.excludeAppGlideModule = true\n}\n${content}`;
    }
  }
  if (!content.includes("ext.excludeAppGlideModule = true") && !/^ext\s*\{[^}]*excludeAppGlideModule/m.test(content)) {
    content = `ext {\n    excludeAppGlideModule = true\n}\n\n${content}`;
  }
  const subprojectBlock = `subprojects { subproject ->
    if (subproject.name == 'expo-image') {
        subproject.tasks.withType(org.jetbrains.kotlin.gradle.tasks.KotlinCompile).configureEach {
            exclude("**/ExpoImageAppGlideModule.kt")
        }
    }
}`;
  if (!content.includes("subproject.name == 'expo-image'")) {
    content = `${content.replace(/\s+$/, "")}\n\n${subprojectBlock}\n`;
  }
  return content;
}

function applyAppGlideCompiler(appBuildGradle) {
  let content = appBuildGradle;
  if (!content.includes('apply plugin: "kotlin-kapt"')) {
    content = content.replace(
      /apply plugin: "org\.jetbrains\.kotlin\.android"/,
      'apply plugin: "org.jetbrains.kotlin.android"\napply plugin: "kotlin-kapt"'
    );
  }
  const compilerDep = 'kapt "com.github.bumptech.glide:compiler:4.16.0"';
  if (!content.includes(compilerDep)) {
    content = content.replace(
      /dependencies\s*\{/,
      `dependencies {\n    ${compilerDep}`
    );
  }
  return content;
}

function applyHermesMmapPackaging(appBuildGradle) {
  if (appBuildGradle.includes('noCompress += ["bundle"]')) {
    return appBuildGradle;
  }
  if (appBuildGradle.includes("androidResources {")) {
    return appBuildGradle.replace(
      /androidResources\s*\{/,
      'androidResources {\n        noCompress += ["bundle"]'
    );
  }
  return appBuildGradle.replace(
    /android\s*\{/,
    'android {\n    androidResources {\n        noCompress += ["bundle"]\n    }'
  );
}

function applyMainApplicationHooks(content) {
  if (content.includes("TvMemoryGovernor.onTrimMemory")) {
    return content;
  }
  const hooks = `
  override fun onTrimMemory(level: Int) {
    super.onTrimMemory(level)
    com.ashuchan.tvmemory.TvMemoryGovernor.onTrimMemory(this, level)
  }

  override fun onLowMemory() {
    super.onLowMemory()
    com.ashuchan.tvmemory.TvMemoryGovernor.onLowMemory(this)
  }
`;
  if (content.includes("TvMemoryRegistry.onTrimMemory")) {
    return content.replace(
      /override fun onTrimMemory[\s\S]*?override fun onLowMemory[\s\S]*?\n  \}/m,
      hooks.trim()
    );
  }
  return content.replace(
    /override fun onConfigurationChanged\(newConfig: Configuration\) \{[\s\S]*?\n  \}/,
    `$&${hooks}`
  );
}

function applyGradlePropertiesMod(properties) {
  const filtered = properties.filter(
    (item) =>
      item.key !== "expo.gif.enabled" &&
      item.key !== "expo.webp.enabled" &&
      item.key !== "android.enableProguardInReleaseBuilds"
  );
  filtered.push(
    { type: "property", key: "expo.gif.enabled", value: "false" },
    { type: "property", key: "expo.webp.enabled", value: "false" },
    { type: "property", key: "android.enableProguardInReleaseBuilds", value: "true" }
  );
  return filtered;
}

function writeFileIfChanged(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const current = fs.readFileSync(filePath, "utf8");
    if (current === content) return false;
  }
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

function applyTvMemoryDangerousFiles(projectRoot) {
  const glideModulePath = path.join(
    projectRoot,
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
  writeFileIfChanged(glideModulePath, DOGGY_APP_GLIDE_MODULE_KT);

  const proguardPath = path.join(projectRoot, "android", "app", "proguard-rules.pro");
  const existingProguard = fs.existsSync(proguardPath)
    ? fs.readFileSync(proguardPath, "utf8")
    : "";
  writeFileIfChanged(proguardPath, upsertTvMemoryProguardBlock(existingProguard));
}

function withTvMemory(config) {
  config = withGradleProperties(config, (cfg) => {
    cfg.modResults = applyGradlePropertiesMod(cfg.modResults);
    return cfg;
  });

  config = withProjectBuildGradle(config, (cfg) => {
    cfg.modResults.contents = applyExcludeAppGlideModule(cfg.modResults.contents);
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    let contents = cfg.modResults.contents;
    contents = applyAppGlideCompiler(contents);
    contents = applyHermesMmapPackaging(contents);
    cfg.modResults.contents = contents;
    return cfg;
  });

  config = withMainApplication(config, (cfg) => {
    cfg.modResults.contents = applyMainApplicationHooks(cfg.modResults.contents);
    return cfg;
  });

  config = withDangerousMod(config, [
    "android",
    async (cfg) => {
      applyTvMemoryDangerousFiles(cfg.modRequest.projectRoot);
      return cfg;
    },
  ]);

  return config;
}

module.exports = withTvMemory;
module.exports.PROGUARD_TV_MEMORY_BLOCK = PROGUARD_TV_MEMORY_BLOCK;
module.exports.DOGGY_APP_GLIDE_MODULE_KT = DOGGY_APP_GLIDE_MODULE_KT;
module.exports.upsertTvMemoryProguardBlock = upsertTvMemoryProguardBlock;
module.exports.applyExcludeAppGlideModule = applyExcludeAppGlideModule;
module.exports.applyAppGlideCompiler = applyAppGlideCompiler;
module.exports.applyHermesMmapPackaging = applyHermesMmapPackaging;
module.exports.applyMainApplicationHooks = applyMainApplicationHooks;
module.exports.applyGradlePropertiesMod = applyGradlePropertiesMod;
module.exports.applyTvMemoryDangerousFiles = applyTvMemoryDangerousFiles;
