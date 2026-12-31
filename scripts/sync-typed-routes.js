const fs = require("fs");
const path = require("path");
const { EXPO_ROUTER_CTX_IGNORE } = require("expo-router/_ctx-shared");
const requireContext = require("expo-router/build/testing-library/require-context-ponyfill").default;
const { getTypedRoutesDeclarationFile } = require("expo-router/build/typed-routes/generate");

function syncTypedRoutes(projectRoot = path.resolve(__dirname, "..")) {
  const appJsonPath = path.join(projectRoot, "app.json");
  const appConfig = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
  if (appConfig?.expo?.experiments?.typedRoutes !== true) {
    return { updated: false, skipped: true };
  }

  const routerOptions = appConfig.expo.extra?.router || {};
  const routerRoot = typeof routerOptions.root === "string" ? routerOptions.root : "app";
  const appDir = path.resolve(projectRoot, routerRoot);

  const prevAppRoot = process.env.EXPO_ROUTER_APP_ROOT;
  let content;
  try {
    process.env.EXPO_ROUTER_APP_ROOT = appDir;
    const ctx = requireContext(appDir, true, EXPO_ROUTER_CTX_IGNORE);
    content = getTypedRoutesDeclarationFile(ctx, routerOptions);
  } finally {
    if (prevAppRoot === undefined) {
      delete process.env.EXPO_ROUTER_APP_ROOT;
    } else {
      process.env.EXPO_ROUTER_APP_ROOT = prevAppRoot;
    }
  }

  if (!content) {
    throw new Error(`Failed to generate Expo Router typed routes for ${appDir}`);
  }

  const typesDir = path.join(projectRoot, ".expo", "types");
  const outputPath = path.join(typesDir, "router.d.ts");
  fs.mkdirSync(typesDir, { recursive: true });

  const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, "utf8") : null;
  if (existing === content) {
    return { updated: false, skipped: false, outputPath };
  }

  fs.writeFileSync(outputPath, content, "utf8");
  return { updated: true, skipped: false, outputPath };
}

if (require.main === module) {
  try {
    const result = syncTypedRoutes();
    if (result.skipped) {
      process.exit(0);
    }
    if (result.updated) {
      console.log(`Synced Expo Router typed routes: ${result.outputPath}`);
    }
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

module.exports = { syncTypedRoutes };
