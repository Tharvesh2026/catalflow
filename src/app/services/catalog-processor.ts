import { Injectable, OnDestroy } from '@angular/core';
import { analyzeCatalogBytes } from '../core/catalog-analyzer';
import { MAX_CACHE_ENTRIES, WORKER_TIMEOUT_MS } from '../core/limits';
import { CatalogAnalysisResult } from '../core/models';
import { WorkerRequest, WorkerResponse } from '../core/catalog.worker';

@Injectable({
  providedIn: 'root',
})
export class CatalogProcessor implements OnDestroy {
  private activeWorker: Worker | null = null;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;
  private activeReject: ((reason?: unknown) => void) | null = null;
  private currentRequestId = 0;

  // Bounded LRU cache keyed by SHA-256 + package + version; holds only parsed analysis objects.
  private readonly cache = new Map<string, CatalogAnalysisResult>();

  // Holds only the currently open upload bytes so switching package/version does not require re-uploading.
  private currentBytes: Uint8Array | null = null;
  private currentFileName = '';
  private currentSha256 = '';

  ngOnDestroy(): void {
    this.cancelInFlight('Component destroyed');
    this.currentBytes = null;
    this.cache.clear();
  }

  hasActiveFile(): boolean {
    return this.currentBytes !== null;
  }

  clearCurrent(): void {
    this.cancelInFlight('Cleared by user');
    this.currentBytes = null;
    this.currentFileName = '';
    this.currentSha256 = '';
  }

  async processFile(file: File): Promise<CatalogAnalysisResult> {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    return this.processBytes(bytes, file.name);
  }

  async processBytes(
    bytes: Uint8Array,
    fileName: string,
    selectedPackage?: string,
    selectedVersion?: string
  ): Promise<CatalogAnalysisResult> {
    this.cancelInFlight('Superseded by newer upload');
    const requestId = ++this.currentRequestId;

    this.currentBytes = bytes;
    this.currentFileName = fileName;
    const sha256 = await this.computeSha256(bytes);
    if (requestId !== this.currentRequestId) {
      throw new DOMException('Cancelled', 'AbortError');
    }
    this.currentSha256 = sha256;

    const cacheKey = `${sha256}:${selectedPackage ?? ''}:${selectedVersion ?? ''}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // Refresh LRU order
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    const result = await this.runInWorker(requestId, bytes, fileName, selectedPackage, selectedVersion);
    if (requestId !== this.currentRequestId) {
      throw new DOMException('Cancelled', 'AbortError');
    }

    // Store in bounded LRU cache (also store under exact resolved package/version key)
    const resolvedKey = `${sha256}:${result.packageName}:${result.version}`;
    this.putCache(cacheKey, result);
    this.putCache(resolvedKey, result);
    return result;
  }

  async switchSelection(selectedPackage: string, selectedVersion?: string): Promise<CatalogAnalysisResult> {
    if (!this.currentBytes) {
      throw new Error('No catalog file is currently loaded.');
    }

    const cacheKey = `${this.currentSha256}:${selectedPackage}:${selectedVersion ?? ''}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    return this.processBytes(this.currentBytes, this.currentFileName, selectedPackage, selectedVersion);
  }

  private putCache(key: string, value: CatalogAnalysisResult): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  private async computeSha256(bytes: Uint8Array): Promise<string> {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (const b of arr) {
        hex += b.toString(16).padStart(2, '0');
      }
      return hex;
    }
    // Deterministic fallback hash for environments without WebCrypto subtle
    let hash = 2166136261;
    for (let i = 0; i < bytes.byteLength; i++) {
      hash ^= bytes[i];
      hash = Math.imul(hash, 16777619);
    }
    return `fnv-${bytes.byteLength}-${hash >>> 0}`;
  }

  private cancelInFlight(reason: string): void {
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    if (this.activeWorker) {
      this.activeWorker.terminate();
      this.activeWorker = null;
    }
    if (this.activeReject) {
      this.activeReject(new DOMException(reason, 'AbortError'));
      this.activeReject = null;
    }
  }

  private runInWorker(
    requestId: number,
    bytes: Uint8Array,
    fileName: string,
    selectedPackage?: string,
    selectedVersion?: string
  ): Promise<CatalogAnalysisResult> {
    if (typeof Worker === 'undefined') {
      return Promise.resolve(
        analyzeCatalogBytes({
          bytes,
          fileName,
          selectedPackage,
          selectedVersion,
        })
      );
    }

    return new Promise<CatalogAnalysisResult>((resolve, reject) => {
      let settled = false;
      this.activeReject = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      const worker = new Worker(new URL('../core/catalog.worker', import.meta.url), {
        type: 'module',
      });
      this.activeWorker = worker;

      this.activeTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          worker.terminate();
          if (this.activeWorker === worker) {
            this.activeWorker = null;
          }
          this.activeTimer = null;
          this.activeReject = null;
          resolve({
            ok: false,
            fatalError: `Analysis timed out after ${WORKER_TIMEOUT_MS / 1000} seconds. The file may be too complex or malformed.`,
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
            findings: [
              {
                severity: 'error',
                entry: fileName,
                message: `Analysis timed out after ${WORKER_TIMEOUT_MS / 1000} seconds.`,
              },
            ],
            edges: [],
            reducedEdges: [],
            serviceOutputLinks: [],
            hasServiceOutputs: false,
            screenReaderSummary: 'Analysis timed out.',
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
          });
        }
      }, WORKER_TIMEOUT_MS);

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        if (settled || event.data.requestId !== requestId) {
          return;
        }
        settled = true;
        if (this.activeTimer !== null) {
          clearTimeout(this.activeTimer);
          this.activeTimer = null;
        }
        worker.terminate();
        if (this.activeWorker === worker) {
          this.activeWorker = null;
        }
        this.activeReject = null;
        resolve(event.data.result);
      };

      worker.onerror = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.activeTimer !== null) {
          clearTimeout(this.activeTimer);
          this.activeTimer = null;
        }
        worker.terminate();
        if (this.activeWorker === worker) {
          this.activeWorker = null;
        }
        this.activeReject = null;
        resolve({
          ok: false,
          fatalError: 'The background parser worker stopped unexpectedly while processing this file.',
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
          findings: [
            {
              severity: 'error',
              entry: fileName,
              message: 'The background parser worker stopped unexpectedly while processing this file.',
            },
          ],
          edges: [],
          reducedEdges: [],
          serviceOutputLinks: [],
          hasServiceOutputs: false,
          screenReaderSummary: 'Worker failed.',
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
        });
      };

      // Transfer a slice copy so the main thread retains currentBytes for version/package switching
      const transferableBuffer = bytes.slice().buffer;
      const request: WorkerRequest = {
        requestId,
        bytes: transferableBuffer,
        fileName,
        selectedPackage,
        selectedVersion,
      };
      worker.postMessage(request, [transferableBuffer]);
    });
  }
}
