// Starts one pinned @mobilenext/mobile-mcp child per Android (later iOS) lease. Every mobile-mcp
// tool takes a `device` argument; the gateway pins it to the leased device, so a runner can never
// drive another device.
import { PINNED_MOBILE_DRIVER } from './browsers.js';
import type { DriverFactory, LeaseInfo } from './gateway.js';
import { androidSdkRoot } from './android.js';
import { DriverInstaller } from './install.js';
import { assertPinned, nodeLauncher, npxCommand, npxLauncher, resolveInstalledBin, startDriverSession } from './session.js';

/** Cloud-device and account tools that have nothing to do with the leased device. */
export const BLOCKED_MOBILE_TOOLS = new Set([
  'mobile_login_to_cloud_provider',
  'mobile_list_remote_devices',
  'mobile_allocate_remote_device',
  'mobile_release_remote_device',
]);

export function pinMobileArgs(lease: LeaseInfo, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (BLOCKED_MOBILE_TOOLS.has(tool)) throw new Error(`${tool} is not available through paritest (leases use local devices only)`);
  return tool.startsWith('mobile_') && tool !== 'mobile_list_available_devices' ? { ...args, device: lease.deviceId } : args;
}

export interface MobileFactoryOptions {
  packageSpec?: string;
  dataDir?: string | undefined;
  installer?: DriverInstaller;
  log?: (message: string) => void;
  env?: NodeJS.ProcessEnv;
}

export function createMobileFactory(options: MobileFactoryOptions = {}): DriverFactory {
  const packageSpec = assertPinned(options.packageSpec ?? PINNED_MOBILE_DRIVER);
  const log = options.log ?? (() => {});
  const installer = options.installer ?? (options.dataDir ? new DriverInstaller({ dataDir: options.dataDir, log }) : undefined);
  if (!installer) log(`no plugin data folder; ${packageSpec} will be started through ${npxCommand()} (slower start)`);

  return async (launch) => {
    const binPath = await resolveInstalledBin(installer, packageSpec, log);
    const launcher = binPath ? nodeLauncher(binPath, []) : npxLauncher(packageSpec, []);
    const sdk = androidSdkRoot(options.env ?? process.env);
    return startDriverSession({
      launcher,
      launch,
      label: packageSpec,
      log,
      // The driver finds adb through ANDROID_HOME; telemetry stays off.
      // Legacy robot = adb + uiautomator: devices are adb serials (emulator-5554), the same ids
      // device_list and the lease mutex use. The default mobilecli robot names emulators by AVD.
      env: { MOBILEMCP_DISABLE_TELEMETRY: '1', MOBILEMCP_LEGACY_ROBOT: '1', ...(sdk ? { ANDROID_HOME: sdk } : {}) },
    });
  };
}
