import type { ExpoConfig } from 'expo/config';
import {
  type ConfigPlugin,
  withAndroidManifest,
  withMainActivity,
  withAppBuildGradle,
} from '@expo/config-plugins';

const version = process.env.APP_VERSION_NAME ?? '0.1.0';
const parsedVersionCode = Number(process.env.APP_VERSION_CODE ?? 100);
const versionCode =
  Number.isFinite(parsedVersionCode) && parsedVersionCode >= 1
    ? Math.trunc(parsedVersionCode)
    : 100;

const SIGNING_BLOCK = `// --- begin folio env signing (injected by withEnvReleaseSigning) ---
android {
    signingConfigs {
        release {
            def storeFilePath = System.getenv("RELEASE_STORE_FILE")
            if (storeFilePath != null) {
                storeFile file(storeFilePath)
                storePassword System.getenv("RELEASE_STORE_STORE_PASSWORD")
                keyAlias System.getenv("RELEASE_KEY_ALIAS")
                keyPassword System.getenv("RELEASE_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            signingConfig System.getenv("RELEASE_STORE_FILE") != null ? signingConfigs.release : signingConfigs.debug
        }
    }
}
// --- end folio env signing ---`;

const withEnvReleaseSigning: ConfigPlugin = (config) => {
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('RELEASE_STORE_FILE')) {
      mod.modResults.contents += `\n${SIGNING_BLOCK}\n`;
    }
    return mod;
  });
};

// RN 0.81's enableEdgeToEdge() runs during super.onCreate and turns
// Android's contrast scrim back on, overriding the Expo theme resource.
const withTransparentNavigation: ConfigPlugin = (config) => withMainActivity(config, mod => {
  const activity = mod.modResults;
  if (activity.language !== 'kt' || activity.contents.includes('window.isNavigationBarContrastEnforced = false')) return mod;
  activity.contents = activity.contents.replace(/super\.onCreate\([^)]*\)/, value => value + `
    if (android.os.Build.VERSION.SDK_INT >= 29) {
      window.isNavigationBarContrastEnforced = false
    } else if (android.os.Build.VERSION.SDK_INT >= 26) {
      window.navigationBarColor = android.graphics.Color.TRANSPARENT
    }`);
  return mod;
});

const withCleartextTraffic: ConfigPlugin = (config) => {
  return withAndroidManifest(config, (mod) => {
    const app = mod.modResults.manifest.application?.[0];
    if (app) {
      app.$ = {
        ...app.$,
        'android:usesCleartextTraffic': 'true',
      };
    }
    return mod;
  });
};

const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? 'https://folio.aimo.plus';

const config: ExpoConfig = {
  name: 'Folio',
  slug: 'folio',
  scheme: 'folio',
  version,
  userInterfaceStyle: 'automatic',
  platforms: ['ios', 'android'],
  icon: './assets/icon.png',
  splash: {
    image: './assets/splash-icon.png',
    resizeMode: 'contain',
    backgroundColor: '#F7F7F2',
  },
  ios: {
    bundleIdentifier: 'plus.aimo.folio',
    supportsTablet: true,
  },
  androidNavigationBar: { enforceContrast: false },
  android: {
    package: 'plus.aimo.folio',
    versionCode,
    permissions: ['android.permission.REQUEST_INSTALL_PACKAGES'],
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundImage: './assets/adaptive-background.png',
      monochromeImage: './assets/monochrome-icon.png',
    },
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    withEnvReleaseSigning as unknown as string,
    withCleartextTraffic as unknown as string,
    withTransparentNavigation as unknown as string,
  ],
  experiments: { typedRoutes: false },
  extra: { apiUrl },
};

export default config;
