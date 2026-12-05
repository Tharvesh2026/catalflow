import {
  Alias,
  Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  Node,
  parseAllDocuments,
} from 'yaml';
import { MAX_YAML_ALIASES, MAX_YAML_BYTES, MAX_YAML_DEPTH } from './limits';

export type SafeYamlValue =
  | string
  | number
  | boolean
  | null
  | SafeYamlValue[]
  | SafeYamlMap;

export type SafeYamlMap = Map<string, SafeYamlValue>;

export class YamlSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YamlSecurityError';
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ALLOWED_CORE_TAGS = new Set([
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:null',
  'tag:yaml.org,2002:map',
  'tag:yaml.org,2002:seq',
]);

export function normalizeYamlText(rawText: string): string {
  // Strip UTF-8 BOM if present and normalize CRLF / CR line endings to LF
  const withoutBom = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  return withoutBom.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

function assertSafeTag(node: Node, fileLabel: string): void {
  const tag = (node as { tag?: string }).tag;
  if (tag && !ALLOWED_CORE_TAGS.has(tag)) {
    throw new YamlSecurityError(
      `File "${fileLabel}" uses a custom YAML tag ("${tag}"), which is not permitted.`
    );
  }
}

interface WalkState {
  aliasCount: number;
}

function convertNodeSafe(
  node: unknown,
  doc: Document.Parsed,
  depth: number,
  state: WalkState,
  fileLabel: string
): SafeYamlValue {
  if (depth > MAX_YAML_DEPTH) {
    throw new YamlSecurityError(
      `File "${fileLabel}" exceeds the maximum allowed YAML nesting depth of ${MAX_YAML_DEPTH}.`
    );
  }

  if (node === null || node === undefined) {
    return null;
  }

  if (isAlias(node)) {
    state.aliasCount++;
    if (state.aliasCount > MAX_YAML_ALIASES) {
      throw new YamlSecurityError(
        `File "${fileLabel}" exceeds the maximum allowed YAML alias expansions (${MAX_YAML_ALIASES}).`
      );
    }
    const resolved = (node as Alias).resolve(doc);
    if (!resolved) {
      throw new YamlSecurityError(`File "${fileLabel}" contains an unresolved YAML alias.`);
    }
    return convertNodeSafe(resolved, doc, depth + 1, state, fileLabel);
  }

  if (isScalar(node)) {
    assertSafeTag(node, fileLabel);
    const val = node.value;
    if (
      val === null ||
      val === undefined ||
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      return val ?? null;
    }
    if (typeof val === 'bigint') {
      return Number(val);
    }
    return String(val);
  }

  if (isSeq(node)) {
    assertSafeTag(node, fileLabel);
    const arr: SafeYamlValue[] = [];
    for (const item of node.items) {
      arr.push(convertNodeSafe(item, doc, depth + 1, state, fileLabel));
    }
    return arr;
  }

  if (isMap(node)) {
    assertSafeTag(node, fileLabel);
    const map: SafeYamlMap = new Map<string, SafeYamlValue>();
    for (const pair of node.items) {
      const keyVal = convertNodeSafe(pair.key, doc, depth + 1, state, fileLabel);
      const keyStr = keyVal === null ? 'null' : String(keyVal);
      if (FORBIDDEN_KEYS.has(keyStr)) {
        throw new YamlSecurityError(
          `File "${fileLabel}" contains a forbidden key ("${keyStr}"), which is not permitted.`
        );
      }
      if (map.has(keyStr)) {
        throw new YamlSecurityError(
          `File "${fileLabel}" contains a duplicate YAML key ("${keyStr}").`
        );
      }
      map.set(keyStr, convertNodeSafe(pair.value, doc, depth + 1, state, fileLabel));
    }
    return map;
  }

  throw new YamlSecurityError(`File "${fileLabel}" contains an unsupported YAML node type.`);
}

export function parseSafeYamlDocument(rawText: string, fileLabel: string): SafeYamlMap {
  const byteSize = new TextEncoder().encode(rawText).byteLength;
  if (byteSize > MAX_YAML_BYTES) {
    throw new YamlSecurityError(
      `File "${fileLabel}" exceeds the maximum allowed size of ${Math.round(MAX_YAML_BYTES / (1024 * 1024))} MB.`
    );
  }

  const normalized = normalizeYamlText(rawText);
  if (normalized.trim().length === 0) {
    throw new YamlSecurityError(`File "${fileLabel}" is empty.`);
  }

  const docs = parseAllDocuments(normalized, {
    schema: 'core',
    uniqueKeys: true,
    resolveKnownTags: false,
    customTags: [],
    strict: true,
    prettyErrors: false,
  });

  if (docs.length === 0) {
    throw new YamlSecurityError(`File "${fileLabel}" does not contain a YAML document.`);
  }

  if (docs.length > 1) {
    throw new YamlSecurityError(
      `File "${fileLabel}" contains ${docs.length} YAML documents; expected exactly one.`
    );
  }

  const doc = docs[0];

  if (doc.errors.length > 0) {
    const firstErr = doc.errors[0];
    const cleanMsg = firstErr.message.split('\n')[0].slice(0, 180);
    throw new YamlSecurityError(`Invalid YAML in "${fileLabel}": ${cleanMsg}`);
  }

  if (!doc.contents) {
    throw new YamlSecurityError(`File "${fileLabel}" does not contain a YAML mapping.`);
  }

  const state: WalkState = { aliasCount: 0 };
  const root = convertNodeSafe(doc.contents, doc, 0, state, fileLabel);

  if (!(root instanceof Map)) {
    throw new YamlSecurityError(
      `File "${fileLabel}" must have a YAML mapping at the root.`
    );
  }

  return root;
}
