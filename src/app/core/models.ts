export type InputSourceKind =
  | 'customer characteristic'
  | 'output of another entry'
  | 'order context'
  | 'literal'
  | 'text template'
  | 'other reference';

export type InputStatus =
  | 'mapped'
  | 'declared and required but not mapped'
  | 'mapped but not declared';

export type FindingSeverity = 'error' | 'warning' | 'note';

export type DiagramMode = 'order' | 'data-flow' | 'full';

export interface ParsedReference {
  raw: string;
  kind: 'characteristic' | 'rfs_output' | 'context' | 'other';
  characteristic?: string;
  entry?: string;
  output?: string;
  indexExpr?: string;
}

export interface EvaluatedInput {
  rawText: string;
  kind: InputSourceKind;
  references: ParsedReference[];
}

export interface OrderRow {
  nodeId: string;
  stage: number | null;
  entry: string;
  part: string;
  dependsOn: string[];
  conditional: boolean;
  whenExpr: string | null;
  repeated: boolean;
  countExpr: string | null;
  external: boolean;
  inCycle: boolean;
}

export interface StageGroup {
  stage: number | null;
  title: string;
  canStartTogether: boolean;
  rows: OrderRow[];
}

export interface InputRow {
  entry: string;
  inputName: string;
  source: string;
  kind: InputSourceKind;
  declaredType: string | null;
  required: boolean | null;
  status: InputStatus;
}

export interface OutputUsage {
  entry: string;
  inputName: string;
  isServiceOutput: boolean;
}

export interface OutputRow {
  entry: string;
  outputName: string;
  usedBy: string[];
  sensitive: boolean | null;
}

export interface FindingRow {
  severity: FindingSeverity;
  entry: string;
  message: string;
}

export interface DiagramEdge {
  fromNodeId: string;
  fromEntry: string;
  toNodeId: string;
  toEntry: string;
  mappings: { output: string; input: string }[];
  dependsOnly: boolean;
}

export interface ServiceOutputLink {
  fromNodeId: string;
  fromEntry: string;
  outputNames: string[];
}

export interface PackageOption {
  packageName: string;
  versions: string[];
}

export interface CatalogAnalysisResult {
  ok: boolean;
  fatalError: string | null;
  sourceKind: 'zip' | 'yaml';
  fileName: string;
  hasPartSpecs: boolean;
  packageName: string;
  version: string;
  availablePackages: PackageOption[];
  orderRows: OrderRow[];
  stageGroups: StageGroup[];
  inputRows: InputRow[];
  outputRows: OutputRow[];
  findings: FindingRow[];
  edges: DiagramEdge[];
  reducedEdges: DiagramEdge[];
  serviceOutputLinks: ServiceOutputLink[];
  hasServiceOutputs: boolean;
  screenReaderSummary: string;
  plainOrderText: string;
  mermaidLR: string | null;
  mermaidTB: string | null;
  diagramSkippedReason: string | null;
  stats: {
    entryCount: number;
    stageCount: number;
    errorCount: number;
    warningCount: number;
    noteCount: number;
  };
}
