import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FolioConfigData {
  url?: string;
  apiKey?: string;
}

export type ConfigValueSource = 'flag' | 'env' | 'file' | 'unset';

export interface ResolvedConfig {
  url?: string;
  urlSource: ConfigValueSource;
  apiKey?: string;
  apiKeySource: ConfigValueSource;
  configPath: string;
}

export interface ConfigFlags {
  url?: string;
  key?: string;
}

export function getConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.FOLIO_CONFIG_PATH?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.config', 'folio', 'config.json');
}

export function normalizeServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid server URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid server URL protocol "${parsed.protocol}"; expected http: or https:`);
  }
  return trimmed;
}

export function readConfigFile(configPath: string = getConfigPath()): FolioConfigData {
  if (!existsSync(configPath)) {
    return {};
  }

  let rawText: string;
  try {
    rawText = readFileSync(configPath, 'utf8');
  } catch (err) {
    throw new Error(
      `Failed to read config file at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`Invalid JSON in config file at ${configPath}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Config file at ${configPath} must contain a JSON object`);
  }

  const record = parsed as Record<string, unknown>;
  const result: FolioConfigData = {};

  if (typeof record.url === 'string' && record.url.trim()) {
    result.url = normalizeServerUrl(record.url);
  }
  if (typeof record.apiKey === 'string' && record.apiKey.trim()) {
    result.apiKey = record.apiKey.trim();
  }

  return result;
}

export function writeConfigFile(
  data: FolioConfigData,
  configPath: string = getConfigPath(),
): FolioConfigData {
  const dir = path.dirname(configPath);
  const dirExisted = existsSync(dir);

  if (!dirExisted) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }

  const payload: FolioConfigData = {};
  if (data.url?.trim()) {
    payload.url = normalizeServerUrl(data.url);
  }
  if (data.apiKey?.trim()) {
    payload.apiKey = data.apiKey.trim();
  }

  writeFileSync(configPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  chmodSync(configPath, 0o600);

  return payload;
}

export function updateConfigFile(
  patch: FolioConfigData,
  configPath: string = getConfigPath(),
): FolioConfigData {
  const current = readConfigFile(configPath);
  const next: FolioConfigData = { ...current };

  if (patch.url !== undefined) {
    next.url = patch.url.trim() ? normalizeServerUrl(patch.url) : undefined;
  }
  if (patch.apiKey !== undefined) {
    next.apiKey = patch.apiKey.trim() ? patch.apiKey.trim() : undefined;
  }

  return writeConfigFile(next, configPath);
}

export function resolveConfig(
  flags: ConfigFlags = {},
  env: NodeJS.ProcessEnv = process.env,
  configPath?: string,
): ResolvedConfig {
  const effectivePath = configPath ? path.resolve(configPath) : getConfigPath(env);
  const fileConfig = readConfigFile(effectivePath);

  let url: string | undefined;
  let urlSource: ConfigValueSource = 'unset';
  if (flags.url?.trim()) {
    url = normalizeServerUrl(flags.url);
    urlSource = 'flag';
  } else if (env.FOLIO_URL?.trim()) {
    url = normalizeServerUrl(env.FOLIO_URL);
    urlSource = 'env';
  } else if (fileConfig.url?.trim()) {
    url = normalizeServerUrl(fileConfig.url);
    urlSource = 'file';
  }

  let apiKey: string | undefined;
  let apiKeySource: ConfigValueSource = 'unset';
  if (flags.key?.trim()) {
    apiKey = flags.key.trim();
    apiKeySource = 'flag';
  } else if (env.FOLIO_API_KEY?.trim()) {
    apiKey = env.FOLIO_API_KEY.trim();
    apiKeySource = 'env';
  } else if (fileConfig.apiKey?.trim()) {
    apiKey = fileConfig.apiKey.trim();
    apiKeySource = 'file';
  }

  return {
    url,
    urlSource,
    apiKey,
    apiKeySource,
    configPath: effectivePath,
  };
}

export function maskApiKey(apiKey?: string | null): string | null {
  const trimmed = apiKey?.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length <= 8) {
    return '*'.repeat(trimmed.length);
  }
  if (trimmed.length <= 12) {
    return `${trimmed.slice(0, 3)}...${trimmed.slice(-2)}`;
  }
  if (trimmed.startsWith('flo_')) {
    return `${trimmed.slice(0, 8)}...${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}
