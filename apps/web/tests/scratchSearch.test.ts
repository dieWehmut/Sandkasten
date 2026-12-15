import { expect, test } from 'vitest';
import { searchScratchWorkspace } from '../src/services/workspaceSearch';

test('searches nested scratch paths by literal text, preserving line numbers and case', async () => {
  const result = await searchScratchWorkspace('a.b', false, ['src/main.py', 'notes'], async (path) =>
    path === 'notes' ? 'unused' : 'axb\r\nA.B + a.b\nprint(a.b)\n');
  expect(result).toMatchObject({
    fileCount: 1, matchCount: 2, truncated: false,
    files: [{ name: 'main.py', path: 'src/main.py', matches: [
      { line: 2, text: 'A.B + a.b' }, { line: 3, text: 'print(a.b)' },
    ] }],
  });
});

test('marks partial results without adding an empty group at a file boundary', async () => {
  const result = await searchScratchWorkspace('a', true, ['one', 'two'], async () => 'A\na', 1);
  expect(result).toMatchObject({ fileCount: 1, matchCount: 1, truncated: true });
  expect(result.files).toHaveLength(1);
  expect(result.files[0].matches).toEqual([{ line: 2, text: 'a' }]);
});
