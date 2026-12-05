import { Inflate } from 'fflate';
import {
  MAX_COMPRESSION_RATIO,
  MAX_ENTRY_UNPACKED_BYTES,
  MAX_TOTAL_UNPACKED_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  RATIO_CHECK_MIN_BYTES,
} from './limits';

export interface ExtractedYamlFile {
  path: string;
  text: string;
}

export class ZipSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipSecurityError';
  }
}

export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) {
    return false;
  }
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function readUint16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function isDrivePrefix(path: string): boolean {
  if (path.length < 2) {
    return false;
  }
  const c = path.charCodeAt(0);
  const isLetter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  return isLetter && path[1] === ':';
}

function validateAndClassifyPath(rawName: string): {
  safePath: string;
  shouldIgnore: boolean;
} {
  if (rawName.includes('\0')) {
    throw new ZipSecurityError('Archive entry path contains a null byte, which is not permitted.');
  }

  if (rawName.startsWith('/') || rawName.startsWith('\\') || isDrivePrefix(rawName)) {
    throw new ZipSecurityError(
      `Archive contains an absolute path ("${sanitizeForError(rawName)}"), which is not permitted.`
    );
  }

  const normalized = rawName.replaceAll('\\', '/');
  const rawSegments = normalized.split('/');
  const cleanSegments: string[] = [];

  for (const seg of rawSegments) {
    if (seg === '' || seg === '.') {
      continue;
    }
    if (seg === '..') {
      throw new ZipSecurityError(
        `Archive contains a path traversal segment ("..") in "${sanitizeForError(rawName)}", which is not permitted.`
      );
    }
    cleanSegments.push(seg);
  }

  // Ignore dotfiles/dotfolders and __MACOSX metadata folders
  for (const seg of cleanSegments) {
    if (seg === '__MACOSX' || seg.startsWith('.')) {
      return { safePath: cleanSegments.join('/'), shouldIgnore: true };
    }
  }

  return {
    safePath: cleanSegments.join('/'),
    shouldIgnore: false,
  };
}

function sanitizeForError(text: string): string {
  let out = '';
  for (let i = 0; i < text.length && out.length < 80; i++) {
    const code = text.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += text[i];
    }
  }
  return out;
}

function isYamlFilePath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.yaml') || lower.endsWith('.yml');
}

export function extractSafeZipYamlFiles(bytes: Uint8Array): ExtractedYamlFile[] {
  if (bytes.byteLength > MAX_ZIP_BYTES) {
    throw new ZipSecurityError(
      `Archive exceeds the maximum allowed size of ${Math.round(MAX_ZIP_BYTES / (1024 * 1024))} MB.`
    );
  }

  if (!hasZipSignature(bytes)) {
    throw new ZipSecurityError('File does not start with a valid ZIP signature (PK).');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD)
  const minEocdOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
    if (readUint32LE(view, pos) === 0x06054b50) {
      const commentLen = readUint16LE(view, pos + 20);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new ZipSecurityError('Archive is truncated or missing its End of Central Directory record.');
  }

  const diskNum = readUint16LE(view, eocdOffset + 4);
  const cdDisk = readUint16LE(view, eocdOffset + 6);
  const totalEntriesHeader = readUint16LE(view, eocdOffset + 10);
  const cdSize = readUint32LE(view, eocdOffset + 12);
  const cdOffset = readUint32LE(view, eocdOffset + 16);

  if (diskNum !== 0 || cdDisk !== 0) {
    throw new ZipSecurityError('Multi-disk ZIP archives are not supported.');
  }

  if (totalEntriesHeader > MAX_ZIP_ENTRIES) {
    throw new ZipSecurityError(`Archive contains too many entries (maximum ${MAX_ZIP_ENTRIES}).`);
  }

  if (
    totalEntriesHeader === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > eocdOffset
  ) {
    throw new ZipSecurityError('Archive central directory bounds are invalid or unsupported.');
  }

  const nameDecoder = new TextDecoder('utf-8', { fatal: false });
  const textDecoder = new TextDecoder('utf-8', { fatal: true });
  const yamlFiles: ExtractedYamlFile[] = [];

  let cursor = cdOffset;
  let actualEntryCount = 0;
  let totalUnpackedBytes = 0;

  while (cursor < cdOffset + cdSize) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new ZipSecurityError('Archive central directory entry is truncated.');
    }
    if (readUint32LE(view, cursor) !== 0x02014b50) {
      throw new ZipSecurityError('Invalid central directory header signature in archive.');
    }

    actualEntryCount++;
    if (actualEntryCount > MAX_ZIP_ENTRIES) {
      throw new ZipSecurityError(`Archive exceeds the maximum allowed ${MAX_ZIP_ENTRIES} entries.`);
    }

    const versionMadeBy = readUint16LE(view, cursor + 4);
    const flags = readUint16LE(view, cursor + 8);
    const method = readUint16LE(view, cursor + 10);
    const compressedSize = readUint32LE(view, cursor + 20);
    const nameLen = readUint16LE(view, cursor + 28);
    const extraLen = readUint16LE(view, cursor + 30);
    const commentLen = readUint16LE(view, cursor + 32);
    const externalAttrs = readUint32LE(view, cursor + 38);
    const localHeaderOffset = readUint32LE(view, cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new ZipSecurityError('Archive central directory record extends past directory bounds.');
    }

    const rawName = nameDecoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor = recordEnd;

    // 1. Refuse encrypted entries
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || method === 99) {
      throw new ZipSecurityError(
        `Archive contains an encrypted entry ("${sanitizeForError(rawName)}"), which is not permitted.`
      );
    }

    // 2. Refuse symbolic links (Unix mode S_IFLNK = 0o120000 in upper 16 bits of external attributes)
    const hostOs = versionMadeBy >> 8;
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if ((hostOs === 3 || hostOs === 19 || unixMode !== 0) && unixMode === 0o120000) {
      throw new ZipSecurityError(
        `Archive contains a symbolic link ("${sanitizeForError(rawName)}"), which is not permitted.`
      );
    }

    // 3. Reject path traversal and absolute paths; skip dot files and __MACOSX
    const { safePath, shouldIgnore } = validateAndClassifyPath(rawName);
    if (shouldIgnore) {
      continue;
    }

    // Skip directories
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\') || ((externalAttrs & 0x10) !== 0 && compressedSize === 0);
    if (isDirectory || safePath.length === 0) {
      continue;
    }

    // 4. Refuse nested zip archives by filename
    if (safePath.toLowerCase().endsWith('.zip')) {
      throw new ZipSecurityError(
        `Archive contains a nested ZIP file ("${sanitizeForError(safePath)}"), which is not permitted.`
      );
    }

    // Validate local file header
    if (localHeaderOffset + 30 > cdOffset) {
      throw new ZipSecurityError(`Invalid local header offset for "${sanitizeForError(safePath)}".`);
    }
    if (readUint32LE(view, localHeaderOffset) !== 0x04034b50) {
      throw new ZipSecurityError(`Invalid local header signature for "${sanitizeForError(safePath)}".`);
    }

    const localFlags = readUint16LE(view, localHeaderOffset + 6);
    if ((localFlags & 0x0001) !== 0 || (localFlags & 0x0040) !== 0) {
      throw new ZipSecurityError(
        `Archive contains an encrypted entry ("${sanitizeForError(safePath)}"), which is not permitted.`
      );
    }

    const localNameLen = readUint16LE(view, localHeaderOffset + 26);
    const localExtraLen = readUint16LE(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataStart > cdOffset || dataEnd > cdOffset || compressedSize === 0xffffffff) {
      throw new ZipSecurityError(`Compressed data bounds are invalid for "${sanitizeForError(safePath)}".`);
    }

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    const keepText = isYamlFilePath(safePath);

    let unpackedBytes: Uint8Array | null = null;

    if (method === 0) {
      // Stored uncompressed
      if (compressedSlice.byteLength > MAX_ENTRY_UNPACKED_BYTES) {
        throw new ZipSecurityError(
          `Entry "${sanitizeForError(safePath)}" exceeds the maximum file size of 4 MB.`
        );
      }
      totalUnpackedBytes += compressedSlice.byteLength;
      if (totalUnpackedBytes > MAX_TOTAL_UNPACKED_BYTES) {
        throw new ZipSecurityError('Archive exceeds the maximum unpacked total size of 64 MB.');
      }
      if (hasZipSignature(compressedSlice)) {
        throw new ZipSecurityError(
          `Entry "${sanitizeForError(safePath)}" contains a nested ZIP archive, which is not permitted.`
        );
      }
      if (keepText) {
        unpackedBytes = compressedSlice;
      }
    } else if (method === 8) {
      // Streaming DEFLATE decompression with real-time byte & ratio checks
      const chunks: Uint8Array[] = [];
      let entryUnpacked = 0;
      let bytesFed = 0;
      const headerProbe = new Uint8Array(4);
      let headerProbeLen = 0;

      const inflator = new Inflate((chunk) => {
        entryUnpacked += chunk.byteLength;
        totalUnpackedBytes += chunk.byteLength;

        if (entryUnpacked > MAX_ENTRY_UNPACKED_BYTES) {
          throw new ZipSecurityError(
            `Entry "${sanitizeForError(safePath)}" exceeds the maximum unpacked file size of 4 MB.`
          );
        }
        if (totalUnpackedBytes > MAX_TOTAL_UNPACKED_BYTES) {
          throw new ZipSecurityError('Archive exceeds the maximum unpacked total size of 64 MB.');
        }
        if (
          entryUnpacked > RATIO_CHECK_MIN_BYTES &&
          entryUnpacked > Math.max(bytesFed, 1) * MAX_COMPRESSION_RATIO
        ) {
          throw new ZipSecurityError(
            `Decompression aborted on "${sanitizeForError(safePath)}": compression ratio exceeded safety limit (${MAX_COMPRESSION_RATIO}:1).`
          );
        }

        if (headerProbeLen < 4 && chunk.byteLength > 0) {
          const take = Math.min(4 - headerProbeLen, chunk.byteLength);
          headerProbe.set(chunk.subarray(0, take), headerProbeLen);
          headerProbeLen += take;
          if (headerProbeLen === 4 && hasZipSignature(headerProbe)) {
            throw new ZipSecurityError(
              `Entry "${sanitizeForError(safePath)}" contains a nested ZIP archive, which is not permitted.`
            );
          }
        }

        if (keepText) {
          chunks.push(chunk);
        }
      });

      const chunkSize = 16 * 1024;
      for (let offset = 0; offset < compressedSlice.byteLength; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, compressedSlice.byteLength);
        bytesFed = end;
        const isFinal = end === compressedSlice.byteLength;
        inflator.push(compressedSlice.subarray(offset, end), isFinal);
      }
      if (compressedSlice.byteLength === 0) {
        inflator.push(new Uint8Array(0), true);
      }

      if (keepText) {
        const merged = new Uint8Array(entryUnpacked);
        let pos = 0;
        for (const c of chunks) {
          merged.set(c, pos);
          pos += c.byteLength;
        }
        unpackedBytes = merged;
      }
    } else {
      throw new ZipSecurityError(
        `Entry "${sanitizeForError(safePath)}" uses unsupported compression method (${method}).`
      );
    }

    if (keepText && unpackedBytes !== null) {
      try {
        const text = textDecoder.decode(unpackedBytes);
        yamlFiles.push({ path: safePath, text });
      } catch {
        throw new ZipSecurityError(
          `File "${sanitizeForError(safePath)}" is not valid UTF-8 text.`
        );
      }
    }
  }

  return yamlFiles;
}
