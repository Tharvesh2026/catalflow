import { MAX_MERMAID_EDGES, MAX_MERMAID_TEXT_LENGTH } from './limits';
import { DiagramEdge, DiagramMode, OrderRow, ServiceOutputLink } from './models';

export type DiagramDirection = 'LR' | 'TB';

export const MAX_DIAGRAM_LINE_LENGTH = 26;
export const ELLIPSIS_THRESHOLD = 40;

export interface StagePaletteEntry {
  stageMod: number;
  label: string;
  lightFill: string;
  lightStroke: string;
  lightText: string;
  darkFill: string;
  darkStroke: string;
  darkText: string;
}

/**
 * Okabe-Ito-inspired color-blind-safe stage palette with high text contrast.
 */
export const STAGE_PALETTE: StagePaletteEntry[] = [
  {
    stageMod: 1,
    label: 'Blue',
    lightFill: '#dbeafe',
    lightStroke: '#1d4ed8',
    lightText: '#0f172a',
    darkFill: '#1e3a8a',
    darkStroke: '#60a5fa',
    darkText: '#f8fafc',
  },
  {
    stageMod: 2,
    label: 'Teal',
    lightFill: '#ccfbf1',
    lightStroke: '#0f766e',
    lightText: '#0f172a',
    darkFill: '#134e4a',
    darkStroke: '#2dd4bf',
    darkText: '#f8fafc',
  },
  {
    stageMod: 3,
    label: 'Amber',
    lightFill: '#fef3c7',
    lightStroke: '#b45309',
    lightText: '#0f172a',
    darkFill: '#451a03',
    darkStroke: '#fbbf24',
    darkText: '#f8fafc',
  },
  {
    stageMod: 4,
    label: 'Purple',
    lightFill: '#f3e8ff',
    lightStroke: '#7e22ce',
    lightText: '#0f172a',
    darkFill: '#3b0764',
    darkStroke: '#c084fc',
    darkText: '#f8fafc',
  },
  {
    stageMod: 5,
    label: 'Sky',
    lightFill: '#e0f2fe',
    lightStroke: '#0369a1',
    lightText: '#0f172a',
    darkFill: '#0c4a6e',
    darkStroke: '#38bdf8',
    darkText: '#f8fafc',
  },
  {
    stageMod: 6,
    label: 'Orange',
    lightFill: '#ffedd5',
    lightStroke: '#c2410c',
    lightText: '#0f172a',
    darkFill: '#431407',
    darkStroke: '#fb923c',
    darkText: '#f8fafc',
  },
  {
    stageMod: 7,
    label: 'Rose',
    lightFill: '#ffe4e6',
    lightStroke: '#be123c',
    lightText: '#0f172a',
    darkFill: '#4c0519',
    darkStroke: '#fb7185',
    darkText: '#f8fafc',
  },
  {
    stageMod: 0,
    label: 'Slate',
    lightFill: '#f1f5f9',
    lightStroke: '#475569',
    lightText: '#0f172a',
    darkFill: '#1e293b',
    darkStroke: '#94a3b8',
    darkText: '#f8fafc',
  },
];

export function stripUnsafeLabelChars(raw: string): string {
  let stripped = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      stripped += ' ';
      continue;
    }
    if (
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      continue;
    }
    stripped += raw[i];
  }
  return stripped.trim();
}

export function encodeMermaidEntities(text: string): string {
  let encoded = '';
  for (const ch of text) {
    switch (ch) {
      case '&':
        encoded += '&amp;';
        break;
      case '"':
        encoded += '&quot;';
        break;
      case "'":
        encoded += '&#39;';
        break;
      case '<':
        encoded += '&lt;';
        break;
      case '>':
        encoded += '&gt;';
        break;
      case '[':
        encoded += '&#91;';
        break;
      case ']':
        encoded += '&#93;';
        break;
      case '{':
        encoded += '&#123;';
        break;
      case '}':
        encoded += '&#125;';
        break;
      case '(':
        encoded += '&#40;';
        break;
      case ')':
        encoded += '&#41;';
        break;
      case '|':
        encoded += '&#124;';
        break;
      case '#':
        encoded += '&#35;';
        break;
      case '%':
        encoded += '&#37;';
        break;
      case '`':
        encoded += '&#96;';
        break;
      case '\\':
        encoded += '&#92;';
        break;
      case ';':
        encoded += '&#59;';
        break;
      default:
        encoded += ch;
    }
  }
  return encoded;
}

/**
 * Wraps a catalog entry or part name onto explicit lines of <= 26 characters.
 * Breaks only after '-' or '.' (or spaces), never in the middle of a word,
 * and shortens with '...' only when the raw name exceeds 40 characters.
 */
export function wrapLabelName(
  raw: string,
  maxLineLen = MAX_DIAGRAM_LINE_LENGTH,
  ellipsisThreshold = ELLIPSIS_THRESHOLD
): string[] {
  const clean = stripUnsafeLabelChars(raw);
  if (clean.length === 0) {
    return [''];
  }

  const shortened =
    clean.length > ellipsisThreshold ? `${clean.slice(0, ellipsisThreshold - 3)}...` : clean;

  if (shortened.length <= maxLineLen) {
    return [shortened];
  }

  // Split into tokens keeping trailing '-', '.', or '/' attached so breaks occur ONLY after them
  const tokens: string[] = [];
  let start = 0;
  for (let i = 0; i < shortened.length; i++) {
    const ch = shortened[i];
    if (ch === '-' || ch === '.' || ch === '/') {
      tokens.push(shortened.slice(start, i + 1));
      start = i + 1;
    } else if (ch === ' ') {
      if (i > start) {
        tokens.push(shortened.slice(start, i));
      }
      start = i + 1;
    }
  }
  if (start < shortened.length) {
    tokens.push(shortened.slice(start));
  }

  const lines: string[] = [];
  let current = '';

  for (const token of tokens) {
    if (current.length === 0) {
      current = token;
    } else if (current.length + token.length <= maxLineLen) {
      current += token;
    } else {
      lines.push(current);
      current = token;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }

  return lines;
}

function wrapBadgeLine(badges: string[], maxLineLen = MAX_DIAGRAM_LINE_LENGTH): string[] {
  if (badges.length === 0) {
    return [];
  }
  const lines: string[] = [];
  let current = '';
  for (const badge of badges) {
    const candidate = current.length === 0 ? badge : `${current}, ${badge}`;
    if (candidate.length <= maxLineLen) {
      current = candidate;
    } else {
      if (current.length > 0) {
        lines.push(current);
      }
      current = badge;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

export function sanitizeMermaidLabel(raw: string, maxLen = ELLIPSIS_THRESHOLD): string {
  const clean = stripUnsafeLabelChars(raw);
  const cut = clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
  return encodeMermaidEntities(cut);
}

export function buildNodeLabelLines(row: OrderRow): string[] {
  const lines: string[] = [];
  // Line 1: stage
  lines.push(row.stage !== null ? `Stage ${row.stage}` : 'Cycle');

  // Line 2: entry name (explicit breaks, <= 26 chars per line, ellipsis only > 40)
  for (const line of wrapLabelName(row.entry)) {
    lines.push(encodeMermaidEntities(line));
  }

  // Line 3: part name when it differs from entry name
  if (row.part !== row.entry) {
    for (const line of wrapLabelName(row.part)) {
      lines.push(encodeMermaidEntities(line));
    }
  }

  // Line 4: badges
  const badges: string[] = [];
  if (row.conditional) {
    badges.push('conditional');
  }
  if (row.repeated) {
    badges.push('repeated');
  }
  if (row.external) {
    badges.push('external');
  }
  for (const bLine of wrapBadgeLine(badges)) {
    lines.push(encodeMermaidEntities(bLine));
  }

  return lines;
}

function wrapEdgeMapping(output: string, input: string): string[] {
  const outClean = stripUnsafeLabelChars(output);
  const inClean = stripUnsafeLabelChars(input);
  const combined = `${outClean} -> ${inClean}`;
  if (combined.length <= MAX_DIAGRAM_LINE_LENGTH) {
    return [`${encodeMermaidEntities(outClean)} -&gt; ${encodeMermaidEntities(inClean)}`];
  }
  const result: string[] = [];
  const outLines = wrapLabelName(outClean, MAX_DIAGRAM_LINE_LENGTH - 3, ELLIPSIS_THRESHOLD);
  for (let i = 0; i < outLines.length; i++) {
    const suffix = i === outLines.length - 1 ? ' -&gt;' : '';
    result.push(`${encodeMermaidEntities(outLines[i])}${suffix}`);
  }
  for (const inLine of wrapLabelName(inClean, MAX_DIAGRAM_LINE_LENGTH, ELLIPSIS_THRESHOLD)) {
    result.push(encodeMermaidEntities(inLine));
  }
  return result;
}

export function getStageClassName(stage: number | null): string {
  if (stage === null) {
    return 'cycleNode';
  }
  const paletteIdx = (stage - 1) % STAGE_PALETTE.length;
  return `stage${paletteIdx + 1}`;
}

export interface BuiltDiagramResult {
  definition: string | null;
  skippedReason: string | null;
  needsFocusSelection: boolean;
  edgeCount: number;
  nodeCount: number;
}

export function buildModeDiagramDefinition(options: {
  mode: DiagramMode;
  direction: DiagramDirection;
  orderRows: OrderRow[];
  edges: DiagramEdge[];
  reducedEdges: DiagramEdge[];
  serviceOutputLinks: ServiceOutputLink[];
  showServiceOutputs: boolean;
  focusEntry: string | null;
  darkTheme: boolean;
}): BuiltDiagramResult {
  const {
    mode,
    direction,
    orderRows,
    edges,
    reducedEdges,
    serviceOutputLinks,
    showServiceOutputs,
    focusEntry,
    darkTheme,
  } = options;

  if (orderRows.length === 0) {
    return {
      definition: null,
      skippedReason: 'No RFS entries are present to draw a diagram.',
      needsFocusSelection: false,
      edgeCount: 0,
      nodeCount: 0,
    };
  }

  let activeNodes: OrderRow[] = orderRows;
  let activeEdges: DiagramEdge[] = [];
  let activeServiceOutputs: ServiceOutputLink[] = [];
  let includeEdgeLabels = false;

  if (mode === 'order') {
    activeEdges = reducedEdges;
    includeEdgeLabels = false;
    activeServiceOutputs = [];
  } else if (mode === 'data-flow') {
    if (!focusEntry) {
      return {
        definition: null,
        skippedReason: null,
        needsFocusSelection: true,
        edgeCount: 0,
        nodeCount: 0,
      };
    }
    const focusRow = orderRows.find((r) => r.entry === focusEntry);
    if (!focusRow) {
      return {
        definition: null,
        skippedReason: null,
        needsFocusSelection: true,
        edgeCount: 0,
        nodeCount: 0,
      };
    }
    const directEdges = edges.filter(
      (e) => e.fromNodeId === focusRow.nodeId || e.toNodeId === focusRow.nodeId
    );
    const keepNodeIds = new Set<string>([focusRow.nodeId]);
    for (const e of directEdges) {
      keepNodeIds.add(e.fromNodeId);
      keepNodeIds.add(e.toNodeId);
    }
    activeNodes = orderRows.filter((r) => keepNodeIds.has(r.nodeId));
    activeEdges = directEdges;
    includeEdgeLabels = true;
    activeServiceOutputs = showServiceOutputs
      ? serviceOutputLinks.filter((l) => l.fromNodeId === focusRow.nodeId)
      : [];
  } else {
    // Full graph mode
    activeEdges = edges;
    includeEdgeLabels = true;
    activeServiceOutputs = showServiceOutputs ? serviceOutputLinks : [];
  }

  const totalEdges = activeEdges.length + activeServiceOutputs.length;
  if (totalEdges > MAX_MERMAID_EDGES) {
    return {
      definition: null,
      skippedReason: `Diagram skipped: graph has ${totalEdges} edges, exceeding the display limit of ${MAX_MERMAID_EDGES} edges. Try Order only or Data flow mode.`,
      needsFocusSelection: false,
      edgeCount: totalEdges,
      nodeCount: activeNodes.length,
    };
  }

  const lines: string[] = [];
  lines.push(`flowchart ${direction}`);

  // Emit node definitions directly (no stage subgraphs)
  for (const row of activeNodes) {
    const label = buildNodeLabelLines(row).join('\n');
    lines.push(`  ${row.nodeId}["${label}"]`);
  }

  // Deduplicate/merge edges defensively just in case, ensuring at most one arrow per pair
  const mergedEdges = mergeEdgesByPair(activeEdges);

  for (const edge of mergedEdges) {
    if (!includeEdgeLabels) {
      lines.push(`  ${edge.fromNodeId} --> ${edge.toNodeId}`);
    } else if (edge.dependsOnly || edge.mappings.length === 0) {
      lines.push(`  ${edge.fromNodeId} -.->|"depends on"| ${edge.toNodeId}`);
    } else {
      const labelLines: string[] = [];
      for (const m of edge.mappings) {
        for (const l of wrapEdgeMapping(m.output, m.input)) {
          labelLines.push(l);
        }
      }
      lines.push(`  ${edge.fromNodeId} -->|"${labelLines.join('\n')}"| ${edge.toNodeId}`);
    }
  }

  if (activeServiceOutputs.length > 0) {
    lines.push('  n_outputs["Service outputs"]');
    for (const link of activeServiceOutputs) {
      const labelLines: string[] = [];
      for (const name of link.outputNames) {
        for (const wrapped of wrapLabelName(name)) {
          labelLines.push(encodeMermaidEntities(wrapped));
        }
      }
      lines.push(`  ${link.fromNodeId} -->|"${labelLines.join('\n')}"| n_outputs`);
    }
  }

  // Color-blind-safe stage class definitions
  const usedStages = new Set<number>();
  const stageNodeGroups = new Map<string, string[]>();
  const externalIds: string[] = [];

  for (const row of activeNodes) {
    if (row.stage !== null) {
      usedStages.add((row.stage - 1) % STAGE_PALETTE.length);
    }
    const cls = getStageClassName(row.stage);
    const list = stageNodeGroups.get(cls);
    if (list) {
      list.push(row.nodeId);
    } else {
      stageNodeGroups.set(cls, [row.nodeId]);
    }
    if (row.external) {
      externalIds.push(row.nodeId);
    }
  }

  for (const paletteIdx of Array.from(usedStages).sort((a, b) => a - b)) {
    const p = STAGE_PALETTE[paletteIdx];
    const fill = darkTheme ? p.darkFill : p.lightFill;
    const stroke = darkTheme ? p.darkStroke : p.lightStroke;
    const text = darkTheme ? p.darkText : p.lightText;
    lines.push(`  classDef stage${paletteIdx + 1} fill:${fill},stroke:${stroke},color:${text},stroke-width:1.5px`);
  }

  if (stageNodeGroups.has('cycleNode')) {
    const cycleFill = darkTheme ? '#450a0a' : '#fee2e2';
    const cycleText = darkTheme ? '#fecaca' : '#7f1d1d';
    lines.push(`  classDef cycleNode fill:${cycleFill},stroke:#dc2626,color:${cycleText},stroke-width:2px`);
  }

  for (const [cls, ids] of stageNodeGroups.entries()) {
    lines.push(`  class ${ids.join(',')} ${cls}`);
  }

  if (externalIds.length > 0) {
    lines.push('  classDef externalNode stroke-dasharray: 5 5');
    lines.push(`  class ${externalIds.join(',')} externalNode`);
  }

  if (activeServiceOutputs.length > 0) {
    const outFill = darkTheme ? '#0f172a' : '#f8fafc';
    const outStroke = darkTheme ? '#94a3b8' : '#334155';
    const outText = darkTheme ? '#f8fafc' : '#0f172a';
    lines.push(`  classDef serviceOut fill:${outFill},stroke:${outStroke},color:${outText},stroke-width:1.5px`);
    lines.push('  class n_outputs serviceOut');
  }

  const definition = lines.join('\n');
  if (definition.length > MAX_MERMAID_TEXT_LENGTH) {
    return {
      definition: null,
      skippedReason: `Diagram skipped: generated Mermaid definition (${definition.length} characters) exceeds the ${MAX_MERMAID_TEXT_LENGTH} character limit. Try Order only or Data flow mode.`,
      needsFocusSelection: false,
      edgeCount: totalEdges,
      nodeCount: activeNodes.length,
    };
  }

  return {
    definition,
    skippedReason: null,
    needsFocusSelection: false,
    edgeCount: totalEdges,
    nodeCount: activeNodes.length,
  };
}

function mergeEdgesByPair(edges: DiagramEdge[]): DiagramEdge[] {
  const map = new Map<string, DiagramEdge>();
  for (const edge of edges) {
    const key = `${edge.fromNodeId}\0${edge.toNodeId}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        ...edge,
        mappings: [...edge.mappings],
      });
    } else {
      if (!edge.dependsOnly && edge.mappings.length > 0) {
        existing.dependsOnly = false;
      }
      for (const m of edge.mappings) {
        if (!existing.mappings.some((em) => em.output === m.output && em.input === m.input)) {
          existing.mappings.push(m);
        }
      }
    }
  }
  return Array.from(map.values());
}
