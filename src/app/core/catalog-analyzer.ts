import {
  evaluateInputValue,
  extractReferencesFromText,
  formatScalarDisplay,
} from './expression-parser';
import {
  MAX_MERMAID_EDGES,
  MAX_YAML_BYTES,
} from './limits';
import { buildModeDiagramDefinition } from './mermaid-builder';
import {
  CatalogAnalysisResult,
  DiagramEdge,
  FindingRow,
  InputRow,
  InputStatus,
  OrderRow,
  OutputRow,
  PackageOption,
  ServiceOutputLink,
  StageGroup,
} from './models';
import { parseSafeYamlDocument, SafeYamlMap, SafeYamlValue } from './safe-yaml';
import { extractSafeZipYamlFiles, hasZipSignature } from './safe-zip';

interface PartInputProp {
  type: string;
}

interface ParsedPartSpec {
  name: string;
  path: string;
  inputProperties: Map<string, PartInputProp>;
  requiredInputs: Set<string>;
  outputs: Map<string, { sensitive: boolean }>;
}

interface ParsedRootSpec {
  packageName: string;
  version: string;
  path: string;
  dirPrefix: string;
  doc: SafeYamlMap;
}

interface CompositionEntry {
  nodeId: string;
  index: number;
  rfs: string;
  partName: string;
  entryName: string;
  external: boolean;
  dependsOn: string[];
  whenExpr: string | null;
  countExpr: string | null;
  inputs: Map<string, SafeYamlValue>;
}

function getString(map: SafeYamlMap, key: string): string | null {
  const val = map.get(key);
  if (typeof val === 'string') {
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  return null;
}

function getDirPrefix(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx + 1);
}

function getParentFolderName(filePath: string): string | null {
  const parts = filePath.split('/').filter((p) => p.length > 0);
  if (parts.length >= 2) {
    return parts[parts.length - 2];
  }
  return null;
}

export function compareVersionsDesc(a: string, b: string): number {
  const segsA = a.split(/[.-]/);
  const segsB = b.split(/[.-]/);
  const maxLen = Math.max(segsA.length, segsB.length);

  for (let i = 0; i < maxLen; i++) {
    const sa = segsA[i] ?? '0';
    const sb = segsB[i] ?? '0';
    const numA = isDigitsOnly(sa) ? Number(sa) : NaN;
    const numB = isDigitsOnly(sb) ? Number(sb) : NaN;

    if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
      if (numA !== numB) {
        return numB - numA;
      }
    } else if (sa !== sb) {
      return sb.localeCompare(sa);
    }
  }
  return b.localeCompare(a);
}

function isDigitsOnly(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) {
      return false;
    }
  }
  return true;
}

function parsePartSpec(doc: SafeYamlMap, path: string): ParsedPartSpec {
  const metadata = doc.get('metadata');
  const metaName = metadata instanceof Map ? getString(metadata, 'name') : null;
  const name = metaName || getParentFolderName(path) || path;

  const inputProperties = new Map<string, PartInputProp>();
  const requiredInputs = new Set<string>();

  const inputsNode = doc.get('inputs');
  if (inputsNode instanceof Map) {
    const propsNode = inputsNode.get('properties');
    if (propsNode instanceof Map) {
      for (const [propName, propDef] of propsNode.entries()) {
        let typeStr = 'unknown';
        if (propDef instanceof Map) {
          const rawType = getString(propDef, 'type');
          if (rawType) {
            typeStr = rawType;
          }
        }
        inputProperties.set(propName, { type: typeStr });
      }
    }
    const reqNode = inputsNode.get('required');
    if (Array.isArray(reqNode)) {
      for (const item of reqNode) {
        if (typeof item === 'string' && item.length > 0) {
          requiredInputs.add(item);
        }
      }
    }
  }

  const outputs = new Map<string, { sensitive: boolean }>();
  const outputsNode = doc.get('outputs');
  if (outputsNode instanceof Map) {
    for (const [outName, outDef] of outputsNode.entries()) {
      let sensitive = false;
      if (outDef instanceof Map) {
        sensitive = outDef.get('sensitive') === true;
      }
      outputs.set(outName, { sensitive });
    }
  }

  return {
    name,
    path,
    inputProperties,
    requiredInputs,
    outputs,
  };
}

function buildErrorResult(
  fileName: string,
  sourceKind: 'zip' | 'yaml',
  message: string
): CatalogAnalysisResult {
  return {
    ok: false,
    fatalError: message,
    sourceKind,
    fileName,
    hasPartSpecs: false,
    packageName: '',
    version: '',
    availablePackages: [],
    orderRows: [],
    stageGroups: [],
    inputRows: [],
    outputRows: [],
    findings: [{ severity: 'error', entry: fileName, message }],
    edges: [],
    reducedEdges: [],
    serviceOutputLinks: [],
    hasServiceOutputs: false,
    screenReaderSummary: message,
    plainOrderText: '',
    mermaidLR: null,
    mermaidTB: null,
    diagramSkippedReason: null,
    stats: {
      entryCount: 0,
      stageCount: 0,
      errorCount: 1,
      warningCount: 0,
      noteCount: 0,
    },
  };
}

export function computeTransitiveReduction(edges: DiagramEdge[]): DiagramEdge[] {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.fromNodeId === edge.toNodeId) {
      continue;
    }
    const list = adj.get(edge.fromNodeId);
    if (list) {
      if (!list.includes(edge.toNodeId)) {
        list.push(edge.toNodeId);
      }
    } else {
      adj.set(edge.fromNodeId, [edge.toNodeId]);
    }
  }

  const isReachableThroughOther = (start: string, target: string): boolean => {
    const directNeighbors = adj.get(start) ?? [];
    const visited = new Set<string>([start]);
    const queue: string[] = [];

    for (const neighbor of directNeighbors) {
      if (neighbor !== target && !visited.has(neighbor)) {
        visited.add(neighbor);
        queue.push(neighbor);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      if (current === target) {
        return true;
      }
      const nextList = adj.get(current) ?? [];
      for (const next of nextList) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };

  return edges.filter((edge) => !isReachableThroughOther(edge.fromNodeId, edge.toNodeId));
}

function findCycles(
  remainingIndices: number[],
  depsByIndex: Map<number, number[]>
): number[][] {
  const remainingSet = new Set(remainingIndices);
  const color = new Map<number, number>(); // 0 = unvisited, 1 = visiting, 2 = done
  const stack: number[] = [];
  const cycles: number[][] = [];
  const seenCycleKeys = new Set<string>();

  function dfs(u: number): void {
    color.set(u, 1);
    stack.push(u);

    const deps = depsByIndex.get(u) ?? [];
    for (const v of deps) {
      if (!remainingSet.has(v)) {
        continue;
      }
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const startIdx = stack.indexOf(v);
        if (startIdx !== -1) {
          const cycleNodes = stack.slice(startIdx);
          const sortedKey = [...cycleNodes].sort((a, b) => a - b).join(',');
          if (!seenCycleKeys.has(sortedKey)) {
            seenCycleKeys.add(sortedKey);
            cycles.push(cycleNodes);
          }
        }
      } else if (c === 0) {
        dfs(v);
      }
    }

    stack.pop();
    color.set(u, 2);
  }

  for (const idx of remainingIndices) {
    if ((color.get(idx) ?? 0) === 0) {
      dfs(idx);
    }
  }

  return cycles;
}

export function analyzeCatalogBytes(options: {
  bytes: Uint8Array;
  fileName: string;
  selectedPackage?: string;
  selectedVersion?: string;
}): CatalogAnalysisResult {
  const { bytes, fileName, selectedPackage, selectedVersion } = options;
  const isZip = hasZipSignature(bytes);
  const sourceKind: 'zip' | 'yaml' = isZip ? 'zip' : 'yaml';

  let extractedFiles: { path: string; text: string }[];

  if (isZip) {
    try {
      extractedFiles = extractSafeZipYamlFiles(bytes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to extract ZIP archive.';
      return buildErrorResult(fileName, 'zip', msg);
    }
    if (extractedFiles.length === 0) {
      return buildErrorResult(
        fileName,
        'zip',
        'No YAML catalog files were found in the uploaded ZIP archive.'
      );
    }
  } else {
    if (bytes.byteLength > MAX_YAML_BYTES) {
      return buildErrorResult(
        fileName,
        'yaml',
        `File exceeds the maximum allowed YAML size of ${Math.round(MAX_YAML_BYTES / (1024 * 1024))} MB.`
      );
    }
    let decoded: string;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      const msg = fileName.toLowerCase().endsWith('.zip')
        ? 'File does not start with a valid ZIP signature (PK) and is not valid UTF-8 YAML.'
        : 'Uploaded file is not valid UTF-8 text.';
      return buildErrorResult(fileName, 'yaml', msg);
    }
    extractedFiles = [{ path: fileName, text: decoded }];
  }

  const rootSpecs: ParsedRootSpec[] = [];
  const allPartSpecs: ParsedPartSpec[] = [];

  for (const file of extractedFiles) {
    let doc: SafeYamlMap;
    try {
      doc = parseSafeYamlDocument(file.text, file.path);
    } catch (err) {
      const baseMsg = err instanceof Error ? err.message : `Failed to parse YAML file "${file.path}".`;
      const msg =
        !isZip && fileName.toLowerCase().endsWith('.zip')
          ? `File does not start with a valid ZIP signature (PK). ${baseMsg}`
          : baseMsg;
      return buildErrorResult(fileName, sourceKind, msg);
    }

    const kind = getString(doc, 'kind');
    if (kind === 'CustomerFacingServiceSpec') {
      const metadata = doc.get('metadata');
      const metaName = metadata instanceof Map ? getString(metadata, 'name') : null;
      const metaVersion = metadata instanceof Map ? getString(metadata, 'version') : null;
      const parentName = getParentFolderName(file.path);

      rootSpecs.push({
        packageName: metaName || parentName || 'catalog',
        version: metaVersion || '0.0.0',
        path: file.path,
        dirPrefix: getDirPrefix(file.path),
        doc,
      });
    } else if (kind === 'ResourceFacingServiceSpec') {
      allPartSpecs.push(parsePartSpec(doc, file.path));
    }
  }

  if (rootSpecs.length === 0) {
    const msg =
      sourceKind === 'zip'
        ? 'No root specification with kind: CustomerFacingServiceSpec was found in the ZIP archive.'
        : 'Document does not have kind: CustomerFacingServiceSpec.';
    return buildErrorResult(fileName, sourceKind, msg);
  }

  // Group packages and sort versions numerically descending
  const packageVersionsMap = new Map<string, ParsedRootSpec[]>();
  for (const root of rootSpecs) {
    const list = packageVersionsMap.get(root.packageName);
    if (list) {
      list.push(root);
    } else {
      packageVersionsMap.set(root.packageName, [root]);
    }
  }

  const availablePackages: PackageOption[] = Array.from(packageVersionsMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pkg, specs]) => {
      specs.sort((a, b) => compareVersionsDesc(a.version, b.version));
      const uniqueVersions: string[] = [];
      for (const s of specs) {
        if (!uniqueVersions.includes(s.version)) {
          uniqueVersions.push(s.version);
        }
      }
      return { packageName: pkg, versions: uniqueVersions };
    });

  // Select active root spec
  let activeRoot: ParsedRootSpec | undefined;
  if (selectedPackage) {
    const pkgSpecs = packageVersionsMap.get(selectedPackage);
    if (pkgSpecs && pkgSpecs.length > 0) {
      activeRoot = selectedVersion
        ? pkgSpecs.find((s) => s.version === selectedVersion) ?? pkgSpecs[0]
        : pkgSpecs[0];
    }
  }
  if (!activeRoot) {
    const firstPkg = availablePackages[0].packageName;
    activeRoot = packageVersionsMap.get(firstPkg)![0];
  }

  // Associate RFS part specs to the active root spec
  const partSpecsByName = new Map<string, ParsedPartSpec>();
  if (rootSpecs.length === 1) {
    for (const part of allPartSpecs) {
      partSpecsByName.set(part.name, part);
    }
  } else {
    // Assign each RFS part spec to the root spec with the longest matching dirPrefix
    for (const part of allPartSpecs) {
      let bestMatch: ParsedRootSpec | null = null;
      let bestLen = -1;
      for (const candidate of rootSpecs) {
        if (
          candidate.dirPrefix === '' ||
          part.path.startsWith(candidate.dirPrefix)
        ) {
          if (candidate.dirPrefix.length > bestLen) {
            bestLen = candidate.dirPrefix.length;
            bestMatch = candidate;
          }
        }
      }
      if (bestMatch === activeRoot) {
        partSpecsByName.set(part.name, part);
      }
    }
  }

  const hasPartSpecs = sourceKind === 'zip' && partSpecsByName.size > 0;
  return analyzeRootDocument({
    rootSpec: activeRoot,
    partSpecsByName,
    hasPartSpecs,
    sourceKind,
    fileName,
    availablePackages,
  });
}

function analyzeRootDocument(options: {
  rootSpec: ParsedRootSpec;
  partSpecsByName: Map<string, ParsedPartSpec>;
  hasPartSpecs: boolean;
  sourceKind: 'zip' | 'yaml';
  fileName: string;
  availablePackages: PackageOption[];
}): CatalogAnalysisResult {
  const { rootSpec, partSpecsByName, hasPartSpecs, sourceKind, fileName, availablePackages } = options;
  const doc = rootSpec.doc;
  const findings: FindingRow[] = [];

  if (!hasPartSpecs) {
    findings.push({
      severity: 'note',
      entry: rootSpec.packageName,
      message:
        sourceKind === 'yaml'
          ? 'Only a root spec.yaml was uploaded; full declared input schemas, required flags, and unused part outputs require uploading the catalog ZIP.'
          : 'No ResourceFacingServiceSpec part files were matched for this package version; declared part input schemas and unused output checks are unavailable.',
    });
  }

  // Reject plural 'compositions'
  if (doc.has('compositions')) {
    findings.push({
      severity: 'error',
      entry: rootSpec.packageName,
      message:
        "Found plural key 'compositions' instead of 'composition'. Rename 'compositions' to 'composition'.",
    });
  }

  // Extract declared customer characteristics
  const hasCharacteristicsKey = doc.has('characteristics');
  const declaredCharacteristics = new Set<string>();
  const rawChars = doc.get('characteristics');
  if (Array.isArray(rawChars)) {
    for (const item of rawChars) {
      if (item instanceof Map) {
        const charName = getString(item, 'name');
        if (charName) {
          declaredCharacteristics.add(charName);
        }
      }
    }
  }

  // Extract composition entries
  const entries: CompositionEntry[] = [];
  const entryByName = new Map<string, CompositionEntry>();
  const duplicateNames = new Set<string>();
  const rawComposition = doc.get('composition');

  if (!doc.has('compositions')) {
    if (!Array.isArray(rawComposition) || rawComposition.length === 0) {
      findings.push({
        severity: 'error',
        entry: rootSpec.packageName,
        message: "The 'composition' list is empty or missing; at least one RFS entry is required.",
      });
    }
  }

  if (Array.isArray(rawComposition)) {
    for (let i = 0; i < rawComposition.length; i++) {
      const item = rawComposition[i];
      if (!(item instanceof Map)) {
        findings.push({
          severity: 'error',
          entry: `composition[${i}]`,
          message: `Entry at index ${i} in 'composition' must be a mapping.`,
        });
        continue;
      }

      const rfs = getString(item, 'rfs');
      if (!rfs || rfs.trim().length === 0) {
        findings.push({
          severity: 'error',
          entry: `composition[${i}]`,
          message: `Entry at index ${i} in 'composition' is missing a required 'rfs' part name.`,
        });
        continue;
      }

      const slashIdx = rfs.lastIndexOf('/');
      const external = slashIdx !== -1;
      const partName = external ? rfs.slice(slashIdx + 1) : rfs;
      const asName = getString(item, 'as');
      const entryName = asName && asName.trim().length > 0 ? asName.trim() : partName;

      if (entryByName.has(entryName)) {
        duplicateNames.add(entryName);
        findings.push({
          severity: 'error',
          entry: entryName,
          message: `Duplicate entry name '${entryName}'. Every entry in 'composition' must have a unique name (use 'as' to distinguish multiple instances of the same part).`,
        });
      }

      const dependsOn: string[] = [];
      const rawDeps = item.get('dependsOn');
      if (Array.isArray(rawDeps)) {
        for (const dep of rawDeps) {
          if (typeof dep === 'string' && dep.trim().length > 0) {
            dependsOn.push(dep.trim());
          }
        }
      }

      const rawWhen = item.get('when');
      const whenExpr = rawWhen !== undefined && rawWhen !== null ? formatScalarDisplay(rawWhen) : null;
      const rawCount = item.get('count');
      const countExpr = rawCount !== undefined && rawCount !== null ? formatScalarDisplay(rawCount) : null;

      const inputs = new Map<string, SafeYamlValue>();
      const rawInputs = item.get('inputs');
      if (rawInputs instanceof Map) {
        for (const [k, v] of rawInputs.entries()) {
          inputs.set(k, v);
        }
      }

      const entry: CompositionEntry = {
        nodeId: `n${entries.length}`,
        index: entries.length,
        rfs,
        partName,
        entryName,
        external,
        dependsOn,
        whenExpr,
        countExpr,
        inputs,
      };
      entries.push(entry);
      if (!entryByName.has(entryName)) {
        entryByName.set(entryName, entry);
      }
    }
  }

  // Track characteristics, output usages, edges, and dependencies
  const usedCharacteristics = new Set<string>();
  const outputUsedByMap = new Map<string, Map<string, string[]>>(); // entryName -> (outputName -> usage labels)
  const edgeMap = new Map<string, DiagramEdge>(); // `${fromEntry}\0${toEntry}` -> edge
  const effectiveDepsByIndex = new Map<number, number[]>();

  function recordOutputUsage(targetEntry: string, outputName: string, consumerLabel: string): void {
    let byOutput = outputUsedByMap.get(targetEntry);
    if (!byOutput) {
      byOutput = new Map<string, string[]>();
      outputUsedByMap.set(targetEntry, byOutput);
    }
    let list = byOutput.get(outputName);
    if (!list) {
      list = [];
      byOutput.set(outputName, list);
    }
    if (!list.includes(consumerLabel)) {
      list.push(consumerLabel);
    }
  }

  function addEdgeMapping(
    fromEntry: CompositionEntry,
    toEntry: CompositionEntry,
    mapping: { output: string; input: string } | null
  ): void {
    const key = `${fromEntry.nodeId}\0${toEntry.nodeId}`;
    let edge = edgeMap.get(key);
    if (!edge) {
      edge = {
        fromNodeId: fromEntry.nodeId,
        fromEntry: fromEntry.entryName,
        toNodeId: toEntry.nodeId,
        toEntry: toEntry.entryName,
        mappings: [],
        dependsOnly: mapping === null,
      };
      edgeMap.set(key, edge);
    }
    if (mapping !== null) {
      edge.dependsOnly = false;
      const already = edge.mappings.some(
        (m) => m.output === mapping.output && m.input === mapping.input
      );
      if (!already) {
        edge.mappings.push(mapping);
      }
    }
  }

  const inputRows: InputRow[] = [];

  for (const entry of entries) {
    const depSet = new Set<string>();
    const effectiveDepIndices: number[] = [];

    const addEffectiveDep = (target: CompositionEntry): void => {
      if (target.index !== entry.index && !effectiveDepIndices.includes(target.index)) {
        effectiveDepIndices.push(target.index);
      }
    };

    // Validate explicit dependsOn
    for (const depName of entry.dependsOn) {
      if (depName === entry.entryName) {
        findings.push({
          severity: 'error',
          entry: entry.entryName,
          message: `Entry '${entry.entryName}' lists itself in dependsOn.`,
        });
        continue;
      }
      const target = entryByName.get(depName);
      if (!target) {
        findings.push({
          severity: 'error',
          entry: entry.entryName,
          message: `Entry '${entry.entryName}' lists '${depName}' in dependsOn, but no entry with that name exists in composition.`,
        });
        continue;
      }
      depSet.add(depName);
      addEffectiveDep(target);
      addEdgeMapping(target, entry, null);
    }

    // Check references in 'when' and 'count' expressions
    for (const [fieldName, exprVal] of [
      ['when', entry.whenExpr],
      ['count', entry.countExpr],
    ] as const) {
      if (!exprVal) {
        continue;
      }
      const refs = extractReferencesFromText(exprVal);
      for (const ref of refs) {
        if (ref.kind === 'characteristic' && ref.characteristic) {
          usedCharacteristics.add(ref.characteristic);
          if (hasCharacteristicsKey && !declaredCharacteristics.has(ref.characteristic)) {
            findings.push({
              severity: 'error',
              entry: entry.entryName,
              message: `Entry '${entry.entryName}' (${fieldName}) references undeclared customer characteristic '${ref.characteristic}'.`,
            });
          }
        } else if (ref.kind === 'rfs_output' && ref.entry && ref.output) {
          const target = entryByName.get(ref.entry);
          if (!target) {
            findings.push({
              severity: 'error',
              entry: entry.entryName,
              message: `Entry '${entry.entryName}' (${fieldName}) references output '${ref.output}' of unknown entry '${ref.entry}'.`,
            });
          } else {
            if (ref.entry === entry.entryName) {
              findings.push({
                severity: 'error',
                entry: entry.entryName,
                message: `Entry '${entry.entryName}' (${fieldName}) cannot reference its own output '${ref.output}'.`,
              });
            } else {
              if (!depSet.has(ref.entry)) {
                findings.push({
                  severity: 'error',
                  entry: entry.entryName,
                  message: `Entry '${entry.entryName}' (${fieldName}) reads '\${rfs.${ref.entry}.outputs.${ref.output}}', but '${ref.entry}' is not in its dependsOn.`,
                });
              }
              addEffectiveDep(target);
              addEdgeMapping(target, entry, { output: ref.output, input: fieldName });
            }
            recordOutputUsage(ref.entry, ref.output, `${entry.entryName} (${fieldName})`);
            const targetSpec = partSpecsByName.get(target.partName);
            if (hasPartSpecs && targetSpec && !targetSpec.outputs.has(ref.output)) {
              findings.push({
                severity: 'error',
                entry: entry.entryName,
                message: `Entry '${entry.entryName}' (${fieldName}) references output '${ref.output}', which is not declared by '${ref.entry}' (part '${target.partName}').`,
              });
            }
          }
        }
      }
    }

    const partSpec = !entry.external ? partSpecsByName.get(entry.partName) : undefined;

    // Inspect mapped inputs
    for (const [inputName, rawValue] of entry.inputs.entries()) {
      const evaluated = evaluateInputValue(rawValue);

      for (const ref of evaluated.references) {
        if (ref.kind === 'characteristic' && ref.characteristic) {
          usedCharacteristics.add(ref.characteristic);
          if (hasCharacteristicsKey && !declaredCharacteristics.has(ref.characteristic)) {
            findings.push({
              severity: 'error',
              entry: entry.entryName,
              message: `Entry '${entry.entryName}' input '${inputName}' references undeclared customer characteristic '${ref.characteristic}'.`,
            });
          }
        } else if (ref.kind === 'rfs_output' && ref.entry && ref.output) {
          const target = entryByName.get(ref.entry);
          if (!target) {
            findings.push({
              severity: 'error',
              entry: entry.entryName,
              message: `Entry '${entry.entryName}' input '${inputName}' references output '${ref.output}' of unknown entry '${ref.entry}'.`,
            });
          } else {
            if (ref.entry === entry.entryName) {
              findings.push({
                severity: 'error',
                entry: entry.entryName,
                message: `Entry '${entry.entryName}' input '${inputName}' cannot reference its own output '${ref.output}'.`,
              });
            } else {
              if (!depSet.has(ref.entry)) {
                findings.push({
                  severity: 'error',
                  entry: entry.entryName,
                  message: `Entry '${entry.entryName}' input '${inputName}' reads '\${rfs.${ref.entry}.outputs.${ref.output}}', but '${ref.entry}' is not listed in its dependsOn.`,
                });
              }
              addEffectiveDep(target);
              addEdgeMapping(target, entry, { output: ref.output, input: inputName });
            }
            recordOutputUsage(ref.entry, ref.output, `${entry.entryName}.${inputName}`);

            const targetSpec = !target.external ? partSpecsByName.get(target.partName) : undefined;
            if (hasPartSpecs && targetSpec && !targetSpec.outputs.has(ref.output)) {
              findings.push({
                severity: 'error',
                entry: entry.entryName,
                message: `Entry '${entry.entryName}' input '${inputName}' references output '${ref.output}', which is not declared by '${ref.entry}' (part '${target.partName}').`,
              });
            }
          }
        }
      }

      let declaredType: string | null = null;
      let required: boolean | null = null;
      let status: InputStatus = 'mapped';

      if (hasPartSpecs && partSpec) {
        const prop = partSpec.inputProperties.get(inputName);
        if (!prop) {
          status = 'mapped but not declared';
          findings.push({
            severity: 'error',
            entry: entry.entryName,
            message: `Entry '${entry.entryName}' maps input '${inputName}', which is not declared by part '${entry.partName}'.`,
          });
        } else {
          declaredType = prop.type;
          required = partSpec.requiredInputs.has(inputName);
        }
      }

      inputRows.push({
        entry: entry.entryName,
        inputName,
        source: evaluated.rawText,
        kind: evaluated.kind,
        declaredType,
        required,
        status,
      });
    }

    // Check declared required inputs that were not mapped (zip only)
    if (hasPartSpecs && partSpec) {
      for (const reqInput of partSpec.requiredInputs) {
        if (!entry.inputs.has(reqInput)) {
          const prop = partSpec.inputProperties.get(reqInput);
          inputRows.push({
            entry: entry.entryName,
            inputName: reqInput,
            source: '—',
            kind: 'literal',
            declaredType: prop?.type ?? null,
            required: true,
            status: 'declared and required but not mapped',
          });
          findings.push({
            severity: 'error',
            entry: entry.entryName,
            message: `Entry '${entry.entryName}' does not map required input '${reqInput}' declared by part '${entry.partName}'.`,
          });
        }
      }
    }

    effectiveDepsByIndex.set(entry.index, effectiveDepIndices);
  }

  // Inspect root outputs
  const serviceOutputLinksMap = new Map<string, ServiceOutputLink>();
  let hasServiceOutputs = false;
  const rawRootOutputs = doc.get('outputs');

  if (rawRootOutputs instanceof Map) {
    for (const [serviceOutName, outDef] of rawRootOutputs.entries()) {
      hasServiceOutputs = true;
      const value = outDef instanceof Map ? outDef.get('value') : outDef;
      const refs = extractReferencesFromText(value);
      for (const ref of refs) {
        if (ref.kind === 'characteristic' && ref.characteristic) {
          usedCharacteristics.add(ref.characteristic);
          if (hasCharacteristicsKey && !declaredCharacteristics.has(ref.characteristic)) {
            findings.push({
              severity: 'error',
              entry: rootSpec.packageName,
              message: `Service output '${serviceOutName}' references undeclared customer characteristic '${ref.characteristic}'.`,
            });
          }
        } else if (ref.kind === 'rfs_output' && ref.entry && ref.output) {
          const target = entryByName.get(ref.entry);
          if (!target) {
            findings.push({
              severity: 'error',
              entry: rootSpec.packageName,
              message: `Service output '${serviceOutName}' references output '${ref.output}' of unknown entry '${ref.entry}'.`,
            });
          } else {
            recordOutputUsage(ref.entry, ref.output, `Service output: ${serviceOutName}`);
            const targetSpec = !target.external ? partSpecsByName.get(target.partName) : undefined;
            if (hasPartSpecs && targetSpec && !targetSpec.outputs.has(ref.output)) {
              findings.push({
                severity: 'error',
                entry: target.entryName,
                message: `Service output '${serviceOutName}' references output '${ref.output}', which is not declared by '${target.entryName}' (part '${target.partName}').`,
              });
            }

            let link = serviceOutputLinksMap.get(target.nodeId);
            if (!link) {
              link = {
                fromNodeId: target.nodeId,
                fromEntry: target.entryName,
                outputNames: [],
              };
              serviceOutputLinksMap.set(target.nodeId, link);
            }
            if (!link.outputNames.includes(serviceOutName)) {
              link.outputNames.push(serviceOutName);
            }
          }
        }
      }
    }
  }

  // Build Outputs table & check unused declared outputs
  const outputRows: OutputRow[] = [];
  for (const entry of entries) {
    const partSpec = !entry.external ? partSpecsByName.get(entry.partName) : undefined;
    const usedMap = outputUsedByMap.get(entry.entryName);
    const seenOutputs = new Set<string>();

    if (hasPartSpecs && partSpec) {
      for (const [outName, outMeta] of partSpec.outputs.entries()) {
        seenOutputs.add(outName);
        const usedBy = usedMap?.get(outName) ?? [];
        outputRows.push({
          entry: entry.entryName,
          outputName: outName,
          usedBy,
          sensitive: outMeta.sensitive,
        });
        if (usedBy.length === 0) {
          findings.push({
            severity: 'warning',
            entry: entry.entryName,
            message: `Declared output '${outName}' on '${entry.entryName}' is not used by any entry or service output.`,
          });
        }
      }
    }

    // Include any outputs referenced on this entry that weren't in partSpec (e.g. root-only mode or undeclared)
    if (usedMap) {
      for (const [outName, usedBy] of usedMap.entries()) {
        if (!seenOutputs.has(outName)) {
          outputRows.push({
            entry: entry.entryName,
            outputName: outName,
            usedBy,
            sensitive: null,
          });
        }
      }
    }
  }

  // Warn on unused customer characteristics
  for (const charName of declaredCharacteristics) {
    if (!usedCharacteristics.has(charName)) {
      findings.push({
        severity: 'warning',
        entry: rootSpec.packageName,
        message: `Customer characteristic '${charName}' is declared but not used by any entry.`,
      });
    }
  }

  // Compute topological stages (Kahn's algorithm preserving file order)
  const n = entries.length;
  const inDegree = new Array<number>(n).fill(0);
  const dependents = Array.from({ length: n }, () => [] as number[]);
  const stages = new Array<number | null>(n).fill(null);
  const maxPredStage = new Array<number>(n).fill(0);

  for (let u = 0; u < n; u++) {
    const deps = effectiveDepsByIndex.get(u) ?? [];
    inDegree[u] = deps.length;
    for (const depIdx of deps) {
      dependents[depIdx].push(u);
    }
  }

  // Use Kahn's BFS layer-by-layer while preserving original file order inside each stage
  const ready: number[] = [];
  for (let u = 0; u < n; u++) {
    if (inDegree[u] === 0) {
      stages[u] = 1;
      ready.push(u);
    }
  }

  let head = 0;
  while (head < ready.length) {
    const v = ready[head++];
    const vStage = stages[v]!;
    for (const u of dependents[v]) {
      if (vStage > maxPredStage[u]) {
        maxPredStage[u] = vStage;
      }
      inDegree[u]--;
      if (inDegree[u] === 0) {
        stages[u] = maxPredStage[u] + 1;
        ready.push(u);
      }
    }
  }

  // Detect cycles among unscheduled entries
  const unscheduled: number[] = [];
  for (let u = 0; u < n; u++) {
    if (stages[u] === null) {
      unscheduled.push(u);
    }
  }

  const inCycleSet = new Set<number>();
  if (unscheduled.length > 0) {
    const cycles = findCycles(unscheduled, effectiveDepsByIndex);
    for (const cycleIndices of cycles) {
      for (const idx of cycleIndices) {
        inCycleSet.add(idx);
      }
      const names = cycleIndices.map((idx) => entries[idx].entryName);
      findings.push({
        severity: 'error',
        entry: names[0],
        message: `Dependency cycle detected involving: ${names.join(' -> ')} -> ${names[0]}.`,
      });
    }
    // If any unscheduled node is downstream of a cycle without being on the cycle itself
    for (const idx of unscheduled) {
      if (!inCycleSet.has(idx)) {
        inCycleSet.add(idx);
      }
    }
  }

  // Build stable Order rows sorted by (stage ?? Infinity, original file index)
  const orderRows: OrderRow[] = entries.map((entry) => ({
    nodeId: entry.nodeId,
    stage: stages[entry.index],
    entry: entry.entryName,
    part: entry.rfs,
    dependsOn: entry.dependsOn,
    conditional: entry.whenExpr !== null,
    whenExpr: entry.whenExpr,
    repeated: entry.countExpr !== null,
    countExpr: entry.countExpr,
    external: entry.external,
    inCycle: inCycleSet.has(entry.index),
  }));

  const indexByNodeId = new Map<string, number>();
  for (const entry of entries) {
    indexByNodeId.set(entry.nodeId, entry.index);
  }

  orderRows.sort((a, b) => {
    const stageA = a.stage ?? Number.MAX_SAFE_INTEGER;
    const stageB = b.stage ?? Number.MAX_SAFE_INTEGER;
    if (stageA !== stageB) {
      return stageA - stageB;
    }
    return (indexByNodeId.get(a.nodeId) ?? 0) - (indexByNodeId.get(b.nodeId) ?? 0);
  });

  // Ensure deterministic edge ordering and compute transitive reduction for Order-only mode
  const edges = Array.from(edgeMap.values());
  const reducedEdges = computeTransitiveReduction(edges);
  const serviceOutputLinks = Array.from(serviceOutputLinksMap.values());

  // Build stage groups, plain-text order summary, and screen-reader summary
  const stageMap = new Map<number, OrderRow[]>();
  const cyclicRows: OrderRow[] = [];
  for (const row of orderRows) {
    if (row.stage === null) {
      cyclicRows.push(row);
    } else {
      const list = stageMap.get(row.stage);
      if (list) {
        list.push(row);
      } else {
        stageMap.set(row.stage, [row]);
      }
    }
  }

  const stageGroups: StageGroup[] = [];
  const summaryParts: string[] = [];
  const plainOrderLines: string[] = [];
  const sortedStages = Array.from(stageMap.keys()).sort((a, b) => a - b);

  for (const st of sortedStages) {
    const rows = stageMap.get(st) ?? [];
    stageGroups.push({
      stage: st,
      title: st === 1 ? 'Stage 1: created first' : `Stage ${st}`,
      canStartTogether: rows.length > 1,
      rows,
    });
    plainOrderLines.push(`Stage ${st}: ${rows.map((r) => r.entry).join(', ')}`);

    const entryDescriptions = rows.map((r) => {
      const incoming = edges
        .filter((e) => e.toNodeId === r.nodeId)
        .map((e) => e.fromEntry);
      if (incoming.length > 0) {
        return `${r.entry}, after ${incoming.join(' and ')}`;
      }
      return r.entry;
    });
    summaryParts.push(`Stage ${st}: ${entryDescriptions.join('; ')}.`);
  }

  if (cyclicRows.length > 0) {
    stageGroups.push({
      stage: null,
      title: 'Dependency cycle (unstaged)',
      canStartTogether: false,
      rows: cyclicRows,
    });
    plainOrderLines.push(`Cycle (unstaged): ${cyclicRows.map((r) => r.entry).join(', ')}`);
    summaryParts.push(
      `Entries in dependency cycle (no stage assigned): ${cyclicRows.map((r) => r.entry).join(', ')}.`
    );
  }

  const screenReaderSummary =
    summaryParts.length > 0 ? summaryParts.join(' ') : 'No RFS entries found in composition.';
  const plainOrderText = plainOrderLines.join('\n');

  // Build default Order-only Mermaid definitions & check Full graph limits
  const builtTB = buildModeDiagramDefinition({
    mode: 'order',
    direction: 'TB',
    orderRows,
    edges,
    reducedEdges,
    serviceOutputLinks,
    showServiceOutputs: false,
    focusEntry: null,
    darkTheme: false,
  });
  const builtLR = buildModeDiagramDefinition({
    mode: 'order',
    direction: 'LR',
    orderRows,
    edges,
    reducedEdges,
    serviceOutputLinks,
    showServiceOutputs: false,
    focusEntry: null,
    darkTheme: false,
  });

  const fullEdgesTotal = edges.length + serviceOutputLinks.length;
  const diagramSkippedReason =
    builtTB.skippedReason ??
    (fullEdgesTotal > MAX_MERMAID_EDGES
      ? `Full graph skipped: ${fullEdgesTotal} edges exceeds ${MAX_MERMAID_EDGES}. Use Order only or Data flow mode.`
      : null);

  let errorCount = 0;
  let warningCount = 0;
  let noteCount = 0;
  for (const f of findings) {
    if (f.severity === 'error') {
      errorCount++;
    } else if (f.severity === 'warning') {
      warningCount++;
    } else {
      noteCount++;
    }
  }

  return {
    ok: true,
    fatalError: null,
    sourceKind,
    fileName,
    hasPartSpecs,
    packageName: rootSpec.packageName,
    version: rootSpec.version,
    availablePackages,
    orderRows,
    stageGroups,
    inputRows,
    outputRows,
    findings,
    edges,
    reducedEdges,
    serviceOutputLinks,
    hasServiceOutputs,
    screenReaderSummary,
    plainOrderText,
    mermaidLR: builtLR.definition,
    mermaidTB: builtTB.definition,
    diagramSkippedReason,
    stats: {
      entryCount: entries.length,
      stageCount: sortedStages.length,
      errorCount,
      warningCount,
      noteCount,
    },
  };
}
