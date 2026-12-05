import { readFileSync } from 'node:fs';
import path from 'node:path';

export function defaultInstallerPath(repositoryRoot, version) {
  return path.join(repositoryRoot, 'tmp', 'desktop-dist', `Sandkasten-${version}-Setup.exe`);
}

export function readDefaultInstallerPath(repositoryRoot, packageFile) {
  const { version } = JSON.parse(readFileSync(packageFile, 'utf8'));
  return defaultInstallerPath(repositoryRoot, version);
}
