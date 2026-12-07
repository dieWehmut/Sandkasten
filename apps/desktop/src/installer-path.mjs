import { readFileSync } from 'node:fs';
import path from 'node:path';

export const WINDOWS_INSTALLER_ARCHITECTURES = Object.freeze(['x64', 'arm64']);

export function defaultInstallerPath(repositoryRoot, version, architecture = 'x64') {
  return path.join(repositoryRoot, 'tmp', 'desktop-dist', `Sandkasten-${version}-${architecture}-Setup.exe`);
}

export function defaultInstallerPaths(repositoryRoot, version) {
  return WINDOWS_INSTALLER_ARCHITECTURES.map((architecture) => defaultInstallerPath(repositoryRoot, version, architecture));
}

export function readDefaultInstallerPaths(repositoryRoot, packageFile) {
  const { version } = JSON.parse(readFileSync(packageFile, 'utf8'));
  return defaultInstallerPaths(repositoryRoot, version);
}
