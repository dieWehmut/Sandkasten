// Desktop search stays in the bridge. Browser search only reads the scratch
// workspace, preferring the editor buffer even when it has not been saved.
import { desktopBridge } from './desktopBridge';

export interface WorkspaceSearchMatch {
  line: number;
  text: string;
}

export interface WorkspaceSearchFile {
  path: string;
  name: string;
  matches: WorkspaceSearchMatch[];
}

export interface WorkspaceSearchResult {
  query: string;
  caseSensitive: boolean;
  files: WorkspaceSearchFile[];
  fileCount: number;
  matchCount: number;
  truncated: boolean;
}

export async function searchScratchWorkspace(
  query: string,
  caseSensitive: boolean,
  paths: readonly string[],
  read: (path: string) => Promise<string>,
  limit = 500,
): Promise<WorkspaceSearchResult> {
  const result: WorkspaceSearchResult = {
    query, caseSensitive, files: [], fileCount: 0, matchCount: 0, truncated: false,
  };
  const normalize = (text: string) => caseSensitive ? text : text.toLowerCase();
  const needle = normalize(query);
  if (!needle.trim()) return result;

  for (const path of paths) {
    const lines = (await read(path)).split(/\r\n?|\n/);
    const matches: WorkspaceSearchMatch[] = [];
    for (const [index, text] of lines.entries()) {
      if (!normalize(text).includes(needle)) continue;
      if (result.matchCount >= limit) {
        result.truncated = true;
        return result;
      }
      if (!matches.length) {
        result.files.push({ path, name: path.split('/').at(-1) ?? path, matches });
        result.fileCount++;
      }
      matches.push({ line: index + 1, text });
      result.matchCount++;
    }
  }
  return result;
}

export const SEARCH_NEEDS_DESKTOP = 'Search needs the desktop app: it reads the folder you opened.';

export async function searchWorkspace(query: string, caseSensitive = false): Promise<WorkspaceSearchResult> {
  const bridge = desktopBridge();
  if (!bridge) throw new Error(SEARCH_NEEDS_DESKTOP);
  return bridge.workspace.search({ query, caseSensitive });
}
