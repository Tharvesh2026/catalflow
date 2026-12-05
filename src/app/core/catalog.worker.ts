/// <reference lib="webworker" />

import { analyzeCatalogBytes } from './catalog-analyzer';
import { CatalogAnalysisResult } from './models';

export interface WorkerRequest {
  requestId: number;
  bytes: ArrayBuffer;
  fileName: string;
  selectedPackage?: string;
  selectedVersion?: string;
}

export interface WorkerResponse {
  requestId: number;
  result: CatalogAnalysisResult;
}

addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { requestId, bytes, fileName, selectedPackage, selectedVersion } = event.data;
  try {
    const uint8 = new Uint8Array(bytes);
    const result = analyzeCatalogBytes({
      bytes: uint8,
      fileName,
      selectedPackage,
      selectedVersion,
    });
    const response: WorkerResponse = { requestId, result };
    postMessage(response);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected error while analyzing catalog.';
    const fallback: CatalogAnalysisResult = {
      ok: false,
      fatalError: message,
      sourceKind: 'yaml',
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
    postMessage({ requestId, result: fallback } satisfies WorkerResponse);
  }
});
