import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FILE_ACCEPT,
  classifyDroppedFiles,
  classifyFileList,
  fileMatchesAccept,
  formatDropRejections,
  hasFilePayload,
} from './fileAccept.ts';

test('FILE_ACCEPT lists images, office docs, and zip', () => {
  assert.match(FILE_ACCEPT, /image\/\*/);
  assert.match(FILE_ACCEPT, /application\/pdf/);
  assert.match(FILE_ACCEPT, /\.zip/);
});

test('fileMatchesAccept accepts listed MIME wildcards and extensions', () => {
  assert.equal(fileMatchesAccept({ name: 'shot.png', type: 'image/png' }), true);
  assert.equal(fileMatchesAccept({ name: 'clip.mp3', type: 'audio/mpeg' }), true);
  assert.equal(fileMatchesAccept({ name: 'clip.mp4', type: 'video/mp4' }), true);
  assert.equal(fileMatchesAccept({ name: 'doc.pdf', type: 'application/pdf' }), true);
  assert.equal(fileMatchesAccept({ name: 'notes.md', type: '' }), true);
  assert.equal(fileMatchesAccept({ name: 'sheet.XLSX', type: '' }), true);
  assert.equal(fileMatchesAccept({ name: 'archive.zip', type: 'application/zip' }), true);
});

test('fileMatchesAccept rejects types outside FILE_ACCEPT', () => {
  assert.equal(fileMatchesAccept({ name: 'payload.exe', type: 'application/x-msdownload' }), false);
  assert.equal(fileMatchesAccept({ name: 'secret.bin', type: 'application/octet-stream' }), false);
  assert.equal(fileMatchesAccept({ name: 'no-extension', type: '' }), false);
});

test('classifyFileList queues every accepted file and rejects the rest', () => {
  const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
  const pdf = new File([new Uint8Array([1])], 'b.pdf', { type: 'application/pdf' });
  const exe = new File([new Uint8Array([1])], 'c.exe', { type: 'application/x-msdownload' });
  const result = classifyFileList([
    { file: png },
    { file: pdf },
    { file: exe },
    { isDirectory: true, directoryName: 'Photos' },
  ]);
  assert.deepEqual(
    result.files.map((file) => file.name),
    ['a.png', 'b.pdf'],
  );
  assert.deepEqual(result.rejected, [
    { name: 'c.exe', reason: 'type' },
    { name: 'Photos', reason: 'directory' },
  ]);
});

test('formatDropRejections explains type and folder skips', () => {
  const text = formatDropRejections([
    { name: 'c.exe', reason: 'type' },
    { name: 'Photos', reason: 'directory' },
  ]);
  assert.match(text, /c\.exe: type is not accepted/);
  assert.match(text, /Photos: folders cannot be attached/);
});

test('hasFilePayload ignores text drags', () => {
  assert.equal(hasFilePayload({ types: ['text/plain', 'text/uri-list'] } as DataTransfer), false);
  assert.equal(hasFilePayload({ types: ['Files'] } as DataTransfer), true);
  assert.equal(hasFilePayload(null), false);
});

function dropTransfer(items: Array<{
  kind?: string;
  file?: File | null;
  directoryName?: string;
}>): DataTransfer {
  return {
    items: items.map((item) => ({
      kind: item.kind ?? 'file',
      getAsFile: () => item.file ?? null,
      webkitGetAsEntry: () =>
        item.directoryName
          ? { isDirectory: true, isFile: false, name: item.directoryName }
          : item.file
            ? { isDirectory: false, isFile: true, name: item.file.name }
            : null,
    })),
    files: items.map((item) => item.file).filter((file): file is File => Boolean(file)),
  } as unknown as DataTransfer;
}

test('classifyDroppedFiles queues every file from one drop', () => {
  const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
  const pdf = new File([new Uint8Array([1])], 'b.pdf', { type: 'application/pdf' });
  const result = classifyDroppedFiles(dropTransfer([{ file: png }, { file: pdf }]));
  assert.deepEqual(
    result.files.map((file) => file.name),
    ['a.png', 'b.pdf'],
  );
  assert.equal(result.rejected.length, 0);
});

test('classifyDroppedFiles rejects a directory without reading children', () => {
  const folder = new File([], 'Photos');
  const result = classifyDroppedFiles(dropTransfer([{ file: folder, directoryName: 'Photos' }]));
  assert.equal(result.files.length, 0);
  assert.deepEqual(result.rejected, [{ name: 'Photos', reason: 'directory' }]);
});

test('classifyDroppedFiles falls back to dataTransfer.files', () => {
  const png = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
  const result = classifyDroppedFiles({ items: [], files: [png] } as unknown as DataTransfer);
  assert.deepEqual(
    result.files.map((file) => file.name),
    ['a.png'],
  );
});
