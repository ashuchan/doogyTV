const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");

const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- Preserve cleartext HTTP support for legacy M3U / LAN IPTV playlists with system-only roots -->
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
  <!-- Strictly enforce HTTPS with system-only trust anchors for all JioTV domains -->
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="true">jio.com</domain>
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </domain-config>
</network-security-config>
`;

const PROGUARD_BEGIN = "# BEGIN JIOTV_KEEP";
const PROGUARD_END = "# END JIOTV_KEEP";
const PROGUARD_BLOCK = `${PROGUARD_BEGIN}
# Keep Expo Modules API entry points & DSL-reflected module/view classes
-keep class icu.jehadurre.jiotv.JioTVModule { *; }
-keep class icu.jehadurre.jiotv.JioTVPlayerView { *; }
-keep class icu.jehadurre.jiotv.JioTVPlaybackController { public *; }
-keepclassmembers class icu.jehadurre.jiotv.JioErrorCode { *; }
-keepclassmembers class icu.jehadurre.jiotv.JioDiagEventCode { *; }
# Keep Media3 DRM callback & load-error policy subclasses
-keep class icu.jehadurre.jiotv.JioMediaDrmCallback { *; }
-keep class icu.jehadurre.jiotv.JioLoadErrorHandlingPolicy { *; }
-keep class icu.jehadurre.jiotv.JioHttpDataSource { *; }
${PROGUARD_END}`;

function upsertProguardBlock(existingContent) {
  const escapedBegin = PROGUARD_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = PROGUARD_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blockRe = new RegExp(`${escapedBegin}[\\s\\S]*?${escapedEnd}`, "m");
  if (blockRe.test(existingContent)) {
    return existingContent.replace(blockRe, PROGUARD_BLOCK);
  }
  const trimmed = existingContent.replace(/\s+$/, "");
  return `${trimmed}\n\n${PROGUARD_BLOCK}\n`;
}

function assertNoJioTvIntentScheme(manifest) {
  const apps = manifest?.manifest?.application ?? [];
  for (const app of apps) {
    const entries = [...(app.activity ?? []), ...(app["activity-alias"] ?? [])];
    for (const act of entries) {
      const filters = act["intent-filter"] ?? [];
      for (const filter of filters) {
        const datas = filter.data ?? [];
        for (const d of datas) {
          const scheme = d?.$?.["android:scheme"];
          if (typeof scheme === "string" && scheme.toLowerCase() === "jiotv") {
            throw new Error(
              'Forbidden android:scheme="jiotv" intent-filter detected. ' +
                "jiotv://channel/<id> is strictly an internal sentinel."
            );
          }
        }
      }
    }
  }
}

function applyJioTvManifest(manifest) {
  manifest.manifest = manifest.manifest || {};
  manifest.manifest["uses-permission"] = manifest.manifest["uses-permission"] || [];
  const perms = manifest.manifest["uses-permission"];
  const hasNetState = perms.some(
    (p) => p?.$?.["android:name"] === "android.permission.ACCESS_NETWORK_STATE"
  );
  if (!hasNetState) {
    perms.push({
      $: { "android:name": "android.permission.ACCESS_NETWORK_STATE" },
    });
  }

  manifest.manifest.application = manifest.manifest.application || [{ $: {} }];
  const app = manifest.manifest.application[0];
  app.$ = app.$ || {};
  app.$["android:networkSecurityConfig"] = "@xml/network_security_config";

  assertNoJioTvIntentScheme(manifest);
  return manifest;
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

function applyJioTvDangerousFiles(projectRoot) {
  const nscPath = path.join(
    projectRoot,
    "android",
    "app",
    "src",
    "main",
    "res",
    "xml",
    "network_security_config.xml"
  );
  writeFileIfChanged(nscPath, NETWORK_SECURITY_CONFIG_XML);

  const proguardPath = path.join(projectRoot, "android", "app", "proguard-rules.pro");
  const existingProguard = fs.existsSync(proguardPath)
    ? fs.readFileSync(proguardPath, "utf8")
    : "";
  writeFileIfChanged(proguardPath, upsertProguardBlock(existingProguard));
}

function withJioTv(config) {
  config = withAndroidManifest(config, (cfg) => {
    cfg.modResults = applyJioTvManifest(cfg.modResults);
    return cfg;
  });

  config = withDangerousMod(config, [
    "android",
    async (cfg) => {
      applyJioTvDangerousFiles(cfg.modRequest.projectRoot);
      return cfg;
    },
  ]);

  return config;
}

module.exports = withJioTv;
module.exports.NETWORK_SECURITY_CONFIG_XML = NETWORK_SECURITY_CONFIG_XML;
module.exports.PROGUARD_BLOCK = PROGUARD_BLOCK;
module.exports.upsertProguardBlock = upsertProguardBlock;
module.exports.assertNoJioTvIntentScheme = assertNoJioTvIntentScheme;
module.exports.applyJioTvManifest = applyJioTvManifest;
module.exports.applyJioTvDangerousFiles = applyJioTvDangerousFiles;
