#!/usr/bin/env node
// Inspect a built NSIS installer and fail when its embedded payload would not
// install completely. The nsis7z plugin ships an older 7-Zip than the build
// tooling, so a payload entry compressed with a filter the plugin cannot decode
// is skipped silently at install time: the app lands without its executable.
// Listing the payload with the same 7-Zip build that produced it catches that
// regression before the artifact is published.
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getPath7za } from 'app-builder-lib/out/toolsets/7zip.js';

import { parseSevenZipListing, verifyPayloadsFromFile } from '../src/installer-payload.mjs';
import { readDefaultInstallerPaths } from '../src/installer-path.mjs';

// Resolve the default artifact from the repository root so the script works
// from apps/desktop (npm script) and from the repository root alike.
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(desktopRoot, '..', '..');

function listEntries(sevenZip, archive) {
  const result = spawnSync(sevenZip, ['l', '-slt', archive], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`7za failed for ${archive}: ${result.stderr || result.stdout}`);
  return parseSevenZipListing(result.stdout, archive);
}

async function main() {
  const args = process.argv.slice(2);
  const explicitInstallers = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--file') {
      const installer = args[index + 1];
      if (!installer) throw new Error('--file requires an installer path');
      explicitInstallers.push(installer);
      index += 1;
    } else {
      explicitInstallers.push(args[index]);
    }
  }
  const installers = explicitInstallers.length > 0
    ? explicitInstallers
    : readDefaultInstallerPaths(repositoryRoot, path.join(desktopRoot, 'package.json'));
  let failed = false;

  for (const requestedInstaller of installers) {
    const installer = path.resolve(requestedInstaller);
    const stats = statSync(installer, { throwIfNoEntry: false });
    if (!stats?.isFile()) {
      process.stderr.write(`verify-installer: missing installer: ${installer}\n`);
      failed = true;
      continue;
    }

    try {
      const sevenZip = await getPath7za();
      const result = await verifyPayloadsFromFile(installer, { sevenZip, listEntries });
      result.entriesByPayload.forEach((entries, index) => {
        const problems = result.problems.filter((problem) => problem.index === index).length;
        process.stdout.write(`payload ${index}: entries=${entries.length} problems=${problems}\n`);
      });
      for (const problem of result.problems) {
        process.stderr.write(`  payload ${problem.index} ${problem.kind}: ${problem.names.join(', ')}\n`);
      }
      process.stdout.write(`verify-installer: ok (${result.entriesByPayload.length} payload(s)) ${installer}\n`);
    } catch (error) {
      process.stderr.write(`verify-installer: ${installer}: ${error instanceof Error ? error.message : String(error)}\n`);
      failed = true;
    }
  }

  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`verify-installer: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
