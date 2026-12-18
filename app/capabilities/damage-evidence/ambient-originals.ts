import { open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ambientReportSha256,
  ambientReportSize,
  ambientReportUrl,
} from '../research/assessment/ambient-report.js';
import { phaseoutSources } from '../research/assessment/phaseout-report.js';
import { evidenceSha256 } from './archive.js';

export interface AmbientDirectories {
  crea2019Directory?: string;
  bmj2019Directory?: string;
}

export function ambientDirectories(env: NodeJS.ProcessEnv): AmbientDirectories {
  const directories: AmbientDirectories = {};
  if (env.HAZE_CREA_2019_DIRECTORY !== undefined)
    directories.crea2019Directory = env.HAZE_CREA_2019_DIRECTORY;
  if (env.HAZE_BMJ_2019_DIRECTORY !== undefined)
    directories.bmj2019Directory = env.HAZE_BMJ_2019_DIRECTORY;
  return directories;
}

const originals = [
  {
    id: 'crea-malaysia-2019',
    url: ambientReportUrl,
    file: 'CREAMY.pdf',
    size: ambientReportSize,
    sha256: ambientReportSha256,
    directory: 'crea2019Directory' as const,
    mediaType: 'application/pdf',
  },
  ...phaseoutSources.map((source) => ({
    ...source,
    file: source.url.split('/').at(-1)!,
    directory: 'bmj2019Directory' as const,
    mediaType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })),
];

export function isAmbientOriginal(id: string) {
  return originals.some((entry) => entry.id === id);
}

// Bind paths to the registered publication, never a URL or filename from chat.
export function localAmbientReader(
  url: string,
  options: AmbientDirectories,
  signal: AbortSignal,
) {
  const pin = originals.find((entry) => entry.url === url);
  if (!pin) return;
  const directory = options[pin.directory];
  if (directory === undefined) return;
  return async () => {
    signal.throwIfAborted();
    if (!directory.trim())
      throw new Error('Missing publication directory for ' + pin.file + '.');
    const handle = await open(join(directory, pin.file), 'r').catch(() => {
      throw new Error('Missing or unreadable original ' + pin.file + '.');
    });
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== pin.size)
        throw new Error('Unexpected file size for ' + pin.file + '.');
      // Keep the byte bound even if the source file grows during the read.
      const bytes = Buffer.alloc(pin.size);
      let offset = 0;
      while (offset < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!bytesRead)
          throw new Error('Incomplete publication ' + pin.file + '.');
        offset += bytesRead;
      }
      if (
        (await handle.stat()).size !== pin.size ||
        evidenceSha256(bytes) !== pin.sha256
      )
        throw new Error('SHA-256 mismatch for ' + pin.file + '.');
      return {
        bytes,
        response: {
          status: null,
          headers: new Headers({ 'content-type': pin.mediaType }),
        },
        redirects: [],
      };
    } finally {
      await handle.close();
    }
  };
}
