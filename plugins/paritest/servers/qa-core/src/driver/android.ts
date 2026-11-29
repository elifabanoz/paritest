// Android SDK discovery and attached devices (adb). ANDROID_HOME is read from the environment,
// with the per-OS default SDK location as a fallback.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function androidSdkRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string | undefined {
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    platform === 'win32' ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Android', 'Sdk') : undefined,
    platform === 'darwin' ? path.join(home, 'Library', 'Android', 'sdk') : undefined,
    platform === 'linux' ? path.join(home, 'Android', 'Sdk') : undefined,
  ].filter((c): c is string => !!c && c.trim() !== '');
  return candidates.find((c) => existsSync(path.join(c, 'platform-tools')));
}

export function adbPath(sdk: string | null | undefined = androidSdkRoot(), platform: NodeJS.Platform = process.platform): string {
  const exe = platform === 'win32' ? 'adb.exe' : 'adb';
  return sdk ? path.join(sdk, 'platform-tools', exe) : exe;
}

export interface AndroidDevice {
  deviceId: string;
  model: string | null;
  emulator: boolean;
}

/** Parses `adb devices -l`; only devices in the `device` state are usable. */
export function parseAdbDevices(output: string): AndroidDevice[] {
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(/\s+/))
    .filter((parts) => parts[1] === 'device')
    .map((parts) => ({
      deviceId: parts[0]!,
      model: parts.find((p) => p.startsWith('model:'))?.slice('model:'.length).replace(/_/g, ' ') ?? null,
      emulator: parts[0]!.startsWith('emulator-'),
    }));
}

export function listAndroidDevices(adb = adbPath()): Promise<AndroidDevice[]> {
  return new Promise((resolve) => {
    execFile(adb, ['devices', '-l'], { windowsHide: true, timeout: 10_000 }, (err, stdout) => resolve(err ? [] : parseAdbDevices(stdout)));
  });
}
