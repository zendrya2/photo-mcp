// Android access via ADB rather than MTP: it's scriptable, doesn't need a
// mounted filesystem, and can query MediaStore details (not just raw
// files) if that's ever needed later. Requires USB debugging enabled on
// the phone and `adb` installed on this machine (not bundled here, since
// it's a system package, not an npm one: `apt install android-tools-adb`
// on Debian/Ubuntu, `brew install android-platform-tools` on macOS).
//
// There is no equivalent path for iOS: Apple doesn't expose the photo
// library to third-party local tools without a Photos-framework-entitled
// companion app. iPhone support means operating on wherever iCloud Photos
// has already synced to a Mac or PC, i.e. treating it as a local_folder
// source, not a live device connection.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface AdbDevice {
  id: string;
  status: string;
}

async function runAdb(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('adb', args, { maxBuffer: 64 * 1024 * 1024 });
}

export async function isAdbAvailable(): Promise<boolean> {
  try {
    await runAdb(['version']);
    return true;
  } catch {
    return false;
  }
}

export async function listDevices(): Promise<AdbDevice[]> {
  const { stdout } = await runAdb(['devices']);
  return stdout
    .split('\n')
    .slice(1) // first line is "List of devices attached"
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, status] = line.split(/\s+/);
      return { id, status };
    });
}

// Returns absolute remote paths of every file under remoteDir. Uses
// `find -type f` rather than parsing `ls -R`, since it gives full paths
// directly and handles nested albums/folders without extra joining logic.
export async function listRemoteFiles(deviceId: string, remoteDir = '/sdcard/DCIM'): Promise<string[]> {
  const { stdout } = await runAdb(['-s', deviceId, 'shell', 'find', remoteDir, '-type', 'f']);
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

// Lightweight stat info (size, mtime) used to decide whether a remote file
// needs re-pulling, without re-pulling it. `stat -c` is coreutils syntax,
// present on stock Android toolboxes/toybox builds in practice, but not
// guaranteed on every ROM; if it fails, scan_source falls back to always
// re-pulling that file rather than erroring out the whole scan.
export async function statRemoteFile(deviceId: string, remotePath: string): Promise<{ size: number; mtime: string } | null> {
  try {
    const { stdout } = await runAdb(['-s', deviceId, 'shell', 'stat', '-c', '%s %Y', `"${remotePath}"`]);
    const [sizeStr, mtimeEpoch] = stdout.trim().split(/\s+/);
    return { size: Number(sizeStr), mtime: new Date(Number(mtimeEpoch) * 1000).toISOString() };
  } catch {
    return null;
  }
}

export async function pullFile(deviceId: string, remotePath: string, localPath: string): Promise<void> {
  await runAdb(['-s', deviceId, 'pull', remotePath, localPath]);
}
