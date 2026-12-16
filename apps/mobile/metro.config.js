const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');
const rootReact = path.resolve(monorepoRoot, 'node_modules/react');

const config = getDefaultConfig(projectRoot);
// api-client / dto export ESM dist — need package exports.
config.resolver.unstable_enablePackageExports = true;
config.watchFolders = [monorepoRoot];
// Walk from the importing file so pnpm nested deps (expo-router → @expo/metro-runtime)
// resolve. `react` stays pinned via extraNodeModules to avoid a duplicate dispatcher.
config.resolver.disableHierarchicalLookup = false;
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];
config.resolver.extraNodeModules = {
  react: rootReact,
};

// Match TS bundler resolution for ESM relative .js specifiers in app source.
// Keep package, native module and generated entry-point resolution untouched.
const sourceRoots = ['app', 'src'].map((dir) => path.join(projectRoot, dir) + path.sep);
config.resolver.resolveRequest = (context, name, platform) => {
  const fromSource = sourceRoots.some((root) => context.originModulePath.startsWith(root));
  const local = name.startsWith('./') || name.startsWith('../');
  const specifier = fromSource && local && name.endsWith('.js') ? name.slice(0, -3) : name;
  return context.resolveRequest(context, specifier, platform);
};

module.exports = config;
