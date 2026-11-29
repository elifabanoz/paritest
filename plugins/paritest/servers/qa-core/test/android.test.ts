import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adbPath, androidSdkRoot, parseAdbDevices } from '../src/driver/android.js';
import type { LeaseInfo } from '../src/driver/gateway.js';
import { BLOCKED_MOBILE_TOOLS, pinMobileArgs } from '../src/driver/mobile.js';
import { saveSpec } from '../src/spec/store.js';
import { pickAndroidDevice } from '../src/tools/device.js';
import { createRun } from '../src/tools/run.js';
import { fixture, tempDir, testContext } from './helpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

describe('Android SDK discovery', () => {
  it('prefers ANDROID_HOME, then ANDROID_SDK_ROOT, then the per-OS default, and needs platform-tools', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    const sdk = path.join(t.dir, 'sdk');
    const local = path.join(t.dir, 'Local');
    mkdirSync(path.join(sdk, 'platform-tools'), { recursive: true });
    mkdirSync(path.join(local, 'Android', 'Sdk', 'platform-tools'), { recursive: true });
    expect(androidSdkRoot({ ANDROID_HOME: sdk }, 'win32', t.dir)).toBe(sdk);
    expect(androidSdkRoot({ ANDROID_SDK_ROOT: sdk }, 'win32', t.dir)).toBe(sdk);
    expect(androidSdkRoot({ LOCALAPPDATA: local }, 'win32', t.dir)).toBe(path.join(local, 'Android', 'Sdk'));
    expect(androidSdkRoot({ ANDROID_HOME: path.join(t.dir, 'missing') }, 'linux', t.dir)).toBeUndefined();
    expect(adbPath(sdk, 'win32')).toBe(path.join(sdk, 'platform-tools', 'adb.exe'));
    expect(adbPath(null, 'linux')).toBe('adb');
  });

  it('parses adb devices -l and keeps only ready devices', () => {
    const out = [
      'List of devices attached',
      'emulator-5554          device product:sdk_gphone64_x86_64 model:Pixel_7 device:panther transport_id:1',
      'R58M12345AB            unauthorized usb:1-1 transport_id:2',
      '0A1B2C3D               device usb:1-2 product:oriole model:Pixel_6 device:oriole transport_id:3',
      '',
    ].join('\r\n');
    expect(parseAdbDevices(out)).toEqual([
      { deviceId: 'emulator-5554', model: 'Pixel 7', emulator: true },
      { deviceId: '0A1B2C3D', model: 'Pixel 6', emulator: false },
    ]);
  });
});

describe('mobile driver arguments', () => {
  const lease = { leaseId: 'ls_1', runId: 'r', platform: 'android', deviceId: 'emulator-5554', acquiredAt: '', expiresAt: '' } satisfies LeaseInfo;

  it('pins every mobile tool to the leased device', () => {
    expect(pinMobileArgs(lease, 'mobile_click_on_screen_at_coordinates', { device: 'emulator-5556', ref: '@e3' })).toEqual({ device: 'emulator-5554', ref: '@e3' });
    expect(pinMobileArgs(lease, 'mobile_take_screenshot', {})).toEqual({ device: 'emulator-5554' });
  });

  it('refuses cloud-device tools', () => {
    for (const tool of BLOCKED_MOBILE_TOOLS) expect(() => pinMobileArgs(lease, tool, {})).toThrow(/not available through paritest/);
  });
});

describe('pickAndroidDevice', () => {
  const devices = async () => [
    { deviceId: 'emulator-5554', model: 'Pixel 7', emulator: true },
    { deviceId: 'emulator-5556', model: 'Medium Phone', emulator: true },
  ];

  it('picks the first free device, or the requested one if attached', async () => {
    const t = testContext();
    cleanups.push(t.cleanup);
    saveSpec(t.ctx, fixture('paywall-monthly.yaml'));
    const { runId } = createRun(t.ctx, { specIds: ['paywall-monthly-purchase'], platforms: ['android'], mode: 'agentic' });
    expect(await pickAndroidDevice(t.ctx, undefined, devices)).toBe('emulator-5554');
    t.ctx.repos().leases.insert({ leaseId: 'ls_a', runId, platform: 'android', deviceId: 'emulator-5554', acquiredAt: 'now', expiresAt: '9999-01-01T00:00:00.000Z' });
    expect(await pickAndroidDevice(t.ctx, undefined, devices)).toBe('emulator-5556');
    expect(await pickAndroidDevice(t.ctx, 'emulator-5554', devices)).toBe('emulator-5554'); // the gateway's mutex decides
    await expect(pickAndroidDevice(t.ctx, 'emulator-9999', devices)).rejects.toThrow(/not attached/);
    t.ctx.repos().leases.insert({ leaseId: 'ls_b', runId, platform: 'android', deviceId: 'emulator-5556', acquiredAt: 'now', expiresAt: '9999-01-01T00:00:00.000Z' });
    await expect(pickAndroidDevice(t.ctx, undefined, devices)).rejects.toThrow(/every attached Android device is leased/);
    await expect(pickAndroidDevice(t.ctx, undefined, async () => [])).rejects.toThrow(/no Android device or emulator is attached/);
  });
});
