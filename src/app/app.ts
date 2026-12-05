import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { CatalogTables, ResultTab } from './components/catalog-tables';
import { MermaidDiagram } from './components/mermaid-diagram';
import { CatalogAnalysisResult } from './core/models';
import { CatalogProcessor } from './services/catalog-processor';

@Component({
  selector: 'app-root',
  imports: [MatIconModule, MermaidDiagram, CatalogTables],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
})
export class App {
  private readonly processor = inject(CatalogProcessor);

  private readonly fileInputRef = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  readonly analysis = signal<CatalogAnalysisResult | null>(null);
  readonly loading = signal<boolean>(false);
  readonly dragActive = signal<boolean>(false);
  readonly uploadError = signal<string | null>(null);
  readonly activeTab = signal<ResultTab>('orders');
  readonly diagramOpen = signal<boolean>(false);

  readonly showSelectors = computed<boolean>(() => {
    const a = this.analysis();
    if (!a || !a.ok) {
      return false;
    }
    return a.availablePackages.length > 1 || (a.availablePackages[0]?.versions.length ?? 0) > 1;
  });

  readonly selectedVersions = computed<string[]>(() => {
    const a = this.analysis();
    if (!a) {
      return [];
    }
    const pkg = a.availablePackages.find((p) => p.packageName === a.packageName);
    return pkg?.versions ?? [];
  });

  openFilePicker(): void {
    this.fileInputRef()?.nativeElement.click();
  }

  onDropzoneKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.openFilePicker();
    }
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) {
      void this.handleFile(file);
    }
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragActive.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.dragActive.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragActive.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void this.handleFile(file);
    }
  }

  openDiagram(): void {
    this.diagramOpen.set(true);
  }

  closeDiagram(): void {
    this.diagramOpen.set(false);
  }

  selectNavTab(tab: ResultTab): void {
    this.activeTab.set(tab);
  }

  async onPackageChange(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const pkg = select.value;
    this.loading.set(true);
    try {
      const next = await this.processor.switchSelection(pkg);
      this.analysis.set(next);
      this.uploadError.set(next.fatalError);
    } catch (err) {
      if (!isAbortError(err)) {
        this.uploadError.set(
          err instanceof Error ? err.message : 'Unable to switch package.'
        );
      }
    } finally {
      this.loading.set(false);
    }
  }

  async onVersionChange(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    const version = select.value;
    const current = this.analysis();
    if (!current) {
      return;
    }
    this.loading.set(true);
    try {
      const next = await this.processor.switchSelection(current.packageName, version);
      this.analysis.set(next);
      this.uploadError.set(next.fatalError);
    } catch (err) {
      if (!isAbortError(err)) {
        this.uploadError.set(
          err instanceof Error ? err.message : 'Unable to switch version.'
        );
      }
    } finally {
      this.loading.set(false);
    }
  }

  resetCatalog(): void {
    this.processor.clearCurrent();
    this.diagramOpen.set(false);
    this.activeTab.set('orders');
    this.analysis.set(null);
    this.uploadError.set(null);
    this.loading.set(false);
  }

  async loadRawBytes(bytes: Uint8Array, fileName: string): Promise<void> {
    this.loading.set(true);
    this.uploadError.set(null);
    this.diagramOpen.set(false);
    this.activeTab.set('orders');
    try {
      const result = await this.processor.processBytes(bytes, fileName);
      this.analysis.set(result);
      this.uploadError.set(result.fatalError);
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      this.uploadError.set(
        err instanceof Error ? err.message : 'Unable to read the uploaded file.'
      );
    } finally {
      this.loading.set(false);
    }
  }

  private async handleFile(file: File): Promise<void> {
    this.loading.set(true);
    this.uploadError.set(null);
    this.diagramOpen.set(false);
    this.activeTab.set('orders');
    try {
      const result = await this.processor.processFile(file);
      this.analysis.set(result);
      this.uploadError.set(result.fatalError);
    } catch (err) {
      if (isAbortError(err)) {
        return;
      }
      this.uploadError.set(
        err instanceof Error ? err.message : 'Unable to read the uploaded file.'
      );
    } finally {
      this.loading.set(false);
    }
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}
