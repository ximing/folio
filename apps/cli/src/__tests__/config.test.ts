import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import {
  getConfigPath,
  maskApiKey,
  readConfigFile,
  resolveConfig,
  updateConfigFile,
  writeConfigFile,
} from '../config.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'folio-cli-cfg-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('config', () => {
  it('writes and reads config via FOLIO_CONFIG_PATH with strict 0o700/0o600 permissions', () => {
    const baseDir = makeTempDir();
    const configDir = path.join(baseDir, 'nested', 'folio');
    const configPath = path.join(configDir, 'config.json');

    writeConfigFile(
      { url: 'https://folio.example.com///', apiKey: 'flo_1234567890abcdef' },
      configPath,
    );

    const dirMode = statSync(configDir).mode & 0o777;
    const fileMode = statSync(configPath).mode & 0o777;
    expect(dirMode).toBe(0o700);
    expect(fileMode).toBe(0o600);

    const loaded = readConfigFile(configPath);
    expect(loaded).toEqual({
      url: 'https://folio.example.com',
      apiKey: 'flo_1234567890abcdef',
    });
  });

  it('merges partial updates via updateConfigFile', () => {
    const baseDir = makeTempDir();
    const configPath = path.join(baseDir, 'config.json');

    updateConfigFile({ url: 'http://localhost:3000/' }, configPath);
    updateConfigFile({ apiKey: 'flo_abcdef1234567890' }, configPath);

    expect(readConfigFile(configPath)).toEqual({
      url: 'http://localhost:3000',
      apiKey: 'flo_abcdef1234567890',
    });
  });

  it('resolves priority: CLI flag > env var > config file', () => {
    const baseDir = makeTempDir();
    const configPath = path.join(baseDir, 'config.json');
    writeConfigFile(
      { url: 'https://file.example.com', apiKey: 'flo_file_key_1234' },
      configPath,
    );

    // 1. From file only
    const fromFile = resolveConfig({}, { FOLIO_CONFIG_PATH: configPath });
    expect(fromFile.url).toBe('https://file.example.com');
    expect(fromFile.urlSource).toBe('file');
    expect(fromFile.apiKey).toBe('flo_file_key_1234');
    expect(fromFile.apiKeySource).toBe('file');

    // 2. Env overrides file
    const fromEnv = resolveConfig(
      {},
      {
        FOLIO_CONFIG_PATH: configPath,
        FOLIO_URL: 'https://env.example.com/',
        FOLIO_API_KEY: 'flo_env_key_5678',
      },
    );
    expect(fromEnv.url).toBe('https://env.example.com');
    expect(fromEnv.urlSource).toBe('env');
    expect(fromEnv.apiKey).toBe('flo_env_key_5678');
    expect(fromEnv.apiKeySource).toBe('env');

    // 3. Flag overrides env and file
    const fromFlag = resolveConfig(
      { url: 'https://flag.example.com/', key: 'flo_flag_key_9999' },
      {
        FOLIO_CONFIG_PATH: configPath,
        FOLIO_URL: 'https://env.example.com/',
        FOLIO_API_KEY: 'flo_env_key_5678',
      },
    );
    expect(fromFlag.url).toBe('https://flag.example.com');
    expect(fromFlag.urlSource).toBe('flag');
    expect(fromFlag.apiKey).toBe('flo_flag_key_9999');
    expect(fromFlag.apiKeySource).toBe('flag');
    expect(getConfigPath({ FOLIO_CONFIG_PATH: configPath })).toBe(configPath);
  });

  it('throws clear error on malformed config JSON', () => {
    const baseDir = makeTempDir();
    const configPath = path.join(baseDir, 'config.json');
    writeFileSync(configPath, '{broken json', 'utf8');

    expect(() => readConfigFile(configPath)).toThrow(/Invalid JSON/);
  });

  it('masks API keys without ever exposing full key', () => {
    expect(maskApiKey(undefined)).toBeNull();
    expect(maskApiKey('')).toBeNull();
    expect(maskApiKey('flo_1234567890abcdef')).toBe('flo_1234...cdef');
    expect(maskApiKey('short')).toBe('*****');
    expect(maskApiKey('1234567890')).toBe('123...90');
  });

  it('config show never prints the full API key in text or JSON mode', async () => {
    const baseDir = makeTempDir();
    const configPath = path.join(baseDir, 'config.json');
    const secretKey = 'flo_supersecret_9876543210';
    writeConfigFile({ url: 'https://folio.example.com', apiKey: secretKey }, configPath);

    const prevConfigEnv = process.env.FOLIO_CONFIG_PATH;
    process.env.FOLIO_CONFIG_PATH = configPath;
    try {
      const textLines: string[] = [];
      await runCli(['node', 'folio', 'config', 'show'], {
        stdout: (line) => textLines.push(line),
        stderr: (line) => textLines.push(line),
      });
      const textOutput = textLines.join('\n');
      expect(textOutput).not.toContain(secretKey);
      expect(textOutput).toContain('flo_supe...3210');

      const jsonLines: string[] = [];
      await runCli(['node', 'folio', '--json', 'config', 'show'], {
        stdout: (line) => jsonLines.push(line),
        stderr: (line) => jsonLines.push(line),
      });
      const jsonOutput = jsonLines.join('\n');
      expect(jsonOutput).not.toContain(secretKey);
      expect(JSON.parse(jsonOutput)).toMatchObject({
        url: 'https://folio.example.com',
        apiKey: 'flo_supe...3210',
      });
    } finally {
      if (prevConfigEnv === undefined) {
        delete process.env.FOLIO_CONFIG_PATH;
      } else {
        process.env.FOLIO_CONFIG_PATH = prevConfigEnv;
      }
    }
  });
});
