import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  computed,
  effect,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { makeSafeDownloadName } from '../core/csv-export';
import {
  BuiltDiagramResult,
  DiagramDirection,
  STAGE_PALETTE,
  buildModeDiagramDefinition,
} from '../core/mermaid-builder';
import { CatalogAnalysisResult, DiagramMode } from '../core/models';

type MermaidModule = typeof import('mermaid');
type ElkLayoutsModule = typeof import('@mermaid-js/layout-elk');

const MIN_READABLE_SCALE = 0.72;

interface LegendStageItem {
  stage: number | null;
  label: string;
  fill: string;
  stroke: string;
}

@Component({
  selector: 'app-mermaid-diagram',
  imports: [MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      aria-label="Flow diagram panel"
      class="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <!-- Top Mode Bar & Close Button -->
      <div
        class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800"
      >
        <div class="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Diagram mode"
            class="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800"
          >
            <button
              type="button"
              (click)="setMode('order')"
              [attr.aria-pressed]="mode() === 'order'"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              [class]="
                mode() === 'order'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">account_tree</mat-icon>
              <span>Order only</span>
            </button>
            <button
              type="button"
              (click)="setMode('data-flow')"
              [attr.aria-pressed]="mode() === 'data-flow'"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              [class]="
                mode() === 'data-flow'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">hub</mat-icon>
              <span>Data flow</span>
            </button>
            <button
              type="button"
              (click)="setMode('full')"
              [attr.aria-pressed]="mode() === 'full'"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              [class]="
                mode() === 'full'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">schema</mat-icon>
              <span>Full graph</span>
            </button>
          </div>

          <!-- Data flow focus selector & Service outputs switch -->
          @if (mode() === 'data-flow') {
            <div class="flex flex-wrap items-center gap-2">
              <label for="focus-entry-select" class="text-xs font-medium text-slate-600 dark:text-slate-300">
                Focus on
              </label>
              <select
                id="focus-entry-select"
                [value]="focusEntry() ?? ''"
                (change)="onFocusChange($event)"
                class="min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="">Choose an entry...</option>
                @for (row of analysis().orderRows; track row.nodeId) {
                  <option [value]="row.entry" [selected]="row.entry === focusEntry()">
                    {{ row.entry }}
                  </option>
                }
              </select>

              @if (analysis().hasServiceOutputs) {
                <button
                  type="button"
                  role="switch"
                  [attr.aria-checked]="showServiceOutputs()"
                  (click)="toggleServiceOutputs()"
                  class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
                  [class]="
                    showServiceOutputs()
                      ? 'border-teal-600/30 bg-teal-50 text-teal-800 dark:border-teal-500/40 dark:bg-teal-950/60 dark:text-teal-200'
                      : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white'
                  "
                >
                  <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">
                    {{ showServiceOutputs() ? 'visibility' : 'visibility_off' }}
                  </mat-icon>
                  <span>Show service outputs</span>
                </button>
              }
            </div>
          }
        </div>

        <button
          type="button"
          (click)="closed.emit()"
          aria-label="Close flow diagram"
          class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">close</mat-icon>
          <span>Close</span>
        </button>
      </div>

      <!-- Full Graph Warning -->
      @if (mode() === 'full') {
        <div
          role="note"
          class="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4 text-amber-700 dark:text-amber-400">
            warning_amber
          </mat-icon>
          <span>This can be hard to read. Use Order only or Data flow mode for a focused view.</span>
        </div>
      }

      <!-- Secondary Controls: Direction, Zoom/Fit, Exports -->
      <div
        class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800"
      >
        <div class="flex flex-wrap items-center gap-2">
          <!-- Direction Switch (TB default) -->
          <div
            role="group"
            aria-label="Diagram direction"
            class="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800"
          >
            <button
              type="button"
              (click)="setDirection('TB')"
              [attr.aria-pressed]="direction() === 'TB'"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              [class]="
                direction() === 'TB'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">south</mat-icon>
              <span>Top to bottom</span>
            </button>
            <button
              type="button"
              (click)="setDirection('LR')"
              [attr.aria-pressed]="direction() === 'LR'"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
              [class]="
                direction() === 'LR'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">east</mat-icon>
              <span>Left to right</span>
            </button>
          </div>

          <!-- Zoom, Pan & Fit Controls -->
          @if (builtDiagram().definition && !builtDiagram().skippedReason) {
            <div
              role="group"
              aria-label="Zoom and fit controls"
              class="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900"
            >
              <button
                type="button"
                (click)="zoomOut()"
                aria-label="Zoom out diagram"
                class="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <mat-icon aria-hidden="true" class="!text-[18px] !w-[18px] !h-[18px]">zoom_out</mat-icon>
              </button>
              <span class="min-w-[44px] text-center font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
                {{ zoomPercent() }}%
              </span>
              <button
                type="button"
                (click)="zoomIn()"
                aria-label="Zoom in diagram"
                class="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <mat-icon aria-hidden="true" class="!text-[18px] !w-[18px] !h-[18px]">zoom_in</mat-icon>
              </button>
              <button
                type="button"
                (click)="fitDiagram()"
                aria-label="Fit diagram to panel width"
                class="inline-flex min-h-[34px] items-center gap-1 rounded-md px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap shrink-0 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">fit_screen</mat-icon>
                <span>Fit</span>
              </button>
            </div>
          }
        </div>

        <!-- Exports (reflects current mode and focus) -->
        @if (builtDiagram().definition && !builtDiagram().skippedReason) {
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              (click)="copyMermaid()"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">
                {{ copied() ? 'check' : 'content_copy' }}
              </mat-icon>
              <span>{{ copied() ? 'Copied' : 'Copy Mermaid' }}</span>
            </button>
            <button
              type="button"
              (click)="downloadMmd()"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">description</mat-icon>
              <span>.mmd</span>
            </button>
            <button
              type="button"
              (click)="downloadSvg()"
              [disabled]="!svgReady()"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">code</mat-icon>
              <span>.svg</span>
            </button>
            <button
              type="button"
              (click)="downloadPng()"
              [disabled]="!svgReady()"
              class="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">image</mat-icon>
              <span>.png</span>
            </button>
          </div>
        }
      </div>

      <!-- Color-blind-safe Stage Legend -->
      @if (stageLegend().length > 0 && builtDiagram().definition && !builtDiagram().skippedReason) {
        <div
          aria-label="Stage color legend"
          class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300"
        >
          @for (item of stageLegend(); track item.label) {
            <span class="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                class="inline-block h-3 w-3 rounded-xs border"
                [style.background-color]="item.fill"
                [style.border-color]="item.stroke"
              ></span>
              <span class="tabular-nums">{{ item.label }}</span>
            </span>
          }
          @if (hasExternalNodes()) {
            <span class="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                class="inline-block h-3 w-4 rounded-xs border border-dashed border-slate-500 dark:border-slate-400"
              ></span>
              <span>External part</span>
            </span>
          }
        </div>
      }

      <!-- Diagram Viewport States -->
      @if (builtDiagram().needsFocusSelection) {
        <div
          data-testid="data-flow-prompt"
          class="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center"
        >
          <mat-icon aria-hidden="true" class="!text-[32px] !w-8 !h-8 text-slate-400 dark:text-slate-500">
            filter_center_focus
          </mat-icon>
          <p class="text-sm font-medium text-slate-800 dark:text-slate-200">
            Pick an entry in Focus on to inspect its direct inputs and downstream dependents.
          </p>
        </div>
      } @else if (builtDiagram().skippedReason) {
        <div class="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
          <mat-icon aria-hidden="true" class="!text-[32px] !w-8 !h-8 text-amber-600 dark:text-amber-400">
            warning_amber
          </mat-icon>
          <p class="max-w-xl text-sm font-medium text-slate-800 dark:text-slate-200">
            {{ builtDiagram().skippedReason }}
          </p>
        </div>
      } @else if (renderError()) {
        <div class="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
          <mat-icon aria-hidden="true" class="!text-[32px] !w-8 !h-8 text-rose-600 dark:text-rose-400">
            error_outline
          </mat-icon>
          <p class="max-w-xl text-sm font-medium text-rose-700 dark:text-rose-300">
            {{ renderError() }}
          </p>
        </div>
      } @else {
        <div class="relative">
          @if (fitNotice()) {
            <div
              role="status"
              class="flex items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs font-medium text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200"
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4 text-sky-700 dark:text-sky-400">
                info
              </mat-icon>
              <span>{{ fitNotice() }}</span>
            </div>
          }

          @if (rendering()) {
            <div
              aria-live="polite"
              class="flex items-center justify-center gap-2 px-4 py-14 text-sm text-slate-600 dark:text-slate-300"
            >
              <mat-icon aria-hidden="true" class="animate-spin !text-[20px] !w-5 !h-5">sync</mat-icon>
              <span>Rendering flow diagram...</span>
            </div>
          }

          <div
            #viewport
            tabindex="0"
            role="region"
            aria-label="Interactive flow diagram canvas. Use plus and minus keys to zoom, arrow keys to pan, or zero to fit."
            (pointerdown)="onPointerDown($event)"
            (pointermove)="onPointerMove($event)"
            (pointerup)="onPointerUp($event)"
            (pointercancel)="onPointerUp($event)"
            (wheel)="onWheel($event)"
            (keydown)="onKeyDown($event)"
            class="relative h-[520px] w-full cursor-grab overflow-hidden bg-slate-50/60 select-none active:cursor-grabbing dark:bg-slate-950/60"
            [class.hidden]="rendering()"
          >
            <div
              #svgHost
              class="flex h-full w-full items-center justify-center origin-center transition-transform duration-75"
              [style.transform]="transformCss()"
            ></div>
          </div>

          <div
            class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400"
          >
            <span>Drag to pan · Scroll or use +/- to zoom · Press 0 or Fit to refit</span>
            @if (exportError()) {
              <span class="text-rose-600 dark:text-rose-400">{{ exportError() }}</span>
            }
          </div>
        </div>
      }
    </section>
  `,
})
export class MermaidDiagram implements OnDestroy {
  readonly analysis = input.required<CatalogAnalysisResult>();
  readonly closed = output<void>();

  readonly mode = signal<DiagramMode>('order');
  readonly direction = signal<DiagramDirection>('TB');
  readonly focusEntry = signal<string | null>(null);
  readonly showServiceOutputs = signal<boolean>(false);

  readonly zoom = signal<number>(1);
  readonly panX = signal<number>(0);
  readonly panY = signal<number>(0);
  readonly rendering = signal<boolean>(false);
  readonly renderError = signal<string | null>(null);
  readonly exportError = signal<string | null>(null);
  readonly fitNotice = signal<string | null>(null);
  readonly svgReady = signal<boolean>(false);
  readonly copied = signal<boolean>(false);

  readonly zoomPercent = computed(() => Math.round(this.zoom() * 100));
  readonly transformCss = computed(
    () => `translate3d(${this.panX()}px, ${this.panY()}px, 0) scale(${this.zoom()})`
  );

  private readonly isBrowser = signal<boolean>(false);
  private readonly prefersDark = signal<boolean>(false);

  readonly builtDiagram = computed<BuiltDiagramResult>(() => {
    const data = this.analysis();
    return buildModeDiagramDefinition({
      mode: this.mode(),
      direction: this.direction(),
      orderRows: data.orderRows,
      edges: data.edges,
      reducedEdges: data.reducedEdges,
      serviceOutputLinks: data.serviceOutputLinks,
      showServiceOutputs: this.mode() === 'data-flow' ? this.showServiceOutputs() : this.mode() === 'full',
      focusEntry: this.focusEntry(),
      darkTheme: this.prefersDark(),
    });
  });

  readonly stageLegend = computed<LegendStageItem[]>(() => {
    const data = this.analysis();
    const dark = this.prefersDark();
    const items: LegendStageItem[] = [];
    for (const grp of data.stageGroups) {
      if (grp.stage === null) {
        items.push({
          stage: null,
          label: 'Cycle',
          fill: dark ? '#450a0a' : '#fee2e2',
          stroke: '#dc2626',
        });
      } else {
        const p = STAGE_PALETTE[(grp.stage - 1) % STAGE_PALETTE.length];
        items.push({
          stage: grp.stage,
          label: `Stage ${grp.stage}`,
          fill: dark ? p.darkFill : p.lightFill,
          stroke: dark ? p.darkStroke : p.lightStroke,
        });
      }
    }
    return items;
  });

  readonly hasExternalNodes = computed<boolean>(() =>
    this.analysis().orderRows.some((r) => r.external)
  );

  private readonly svgHostRef = viewChild<ElementRef<HTMLDivElement>>('svgHost');
  private readonly viewportRef = viewChild<ElementRef<HTMLDivElement>>('viewport');

  private mermaidModulePromise: Promise<MermaidModule> | null = null;
  private elkRegistered = false;
  private elkAvailable = true;
  private initializedConfigKey = '';
  private renderDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  private renderSequence = 0;
  private latestSafeSvg: SVGSVGElement | null = null;
  private latestViewBox: { width: number; height: number } | null = null;

  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private startPanX = 0;
  private startPanY = 0;
  private mediaQuery: MediaQueryList | null = null;
  private readonly onMediaChange = (event: MediaQueryListEvent): void => {
    this.prefersDark.set(event.matches);
  };

  constructor() {
    afterNextRender(() => {
      this.isBrowser.set(true);
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        this.prefersDark.set(this.mediaQuery.matches);
        this.mediaQuery.addEventListener('change', this.onMediaChange);
      }
    });

    effect(() => {
      const browserReady = this.isBrowser();
      const built = this.builtDiagram();
      const dark = this.prefersDark();
      const host = this.svgHostRef();

      if (!browserReady || !host) {
        return;
      }

      if (built.needsFocusSelection || built.skippedReason || !built.definition) {
        host.nativeElement.replaceChildren();
        this.latestSafeSvg = null;
        this.latestViewBox = null;
        this.svgReady.set(false);
        this.rendering.set(false);
        this.fitNotice.set(null);
        return;
      }

      this.scheduleRender(built.definition, dark, host.nativeElement);
    });
  }

  ngOnDestroy(): void {
    if (this.renderDebounceTimer !== null) {
      clearTimeout(this.renderDebounceTimer);
    }
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
    }
    if (this.mediaQuery) {
      this.mediaQuery.removeEventListener('change', this.onMediaChange);
    }
    const host = this.svgHostRef();
    if (host) {
      host.nativeElement.replaceChildren();
    }
    this.latestSafeSvg = null;
    this.latestViewBox = null;
  }

  setMode(mode: DiagramMode): void {
    this.mode.set(mode);
    if (mode !== 'data-flow') {
      this.showServiceOutputs.set(false);
    }
  }

  setDirection(dir: DiagramDirection): void {
    this.direction.set(dir);
  }

  onFocusChange(event: Event): void {
    const select = event.target as HTMLSelectElement;
    this.focusEntry.set(select.value ? select.value : null);
  }

  toggleServiceOutputs(): void {
    this.showServiceOutputs.update((v) => !v);
  }

  zoomIn(): void {
    this.zoom.update((z) => Math.min(3, Number((z + 0.2).toFixed(2))));
  }

  zoomOut(): void {
    this.zoom.update((z) => Math.max(0.2, Number((z - 0.2).toFixed(2))));
  }

  fitDiagram(): void {
    this.applyFitOrFirstStageZoom();
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }
    this.dragging = true;
    this.dragStartX = event.clientX;
    this.dragStartY = event.clientY;
    this.startPanX = this.panX();
    this.startPanY = this.panY();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  onPointerMove(event: PointerEvent): void {
    if (!this.dragging) {
      return;
    }
    this.panX.set(this.startPanX + (event.clientX - this.dragStartX));
    this.panY.set(this.startPanY + (event.clientY - this.dragStartY));
  }

  onPointerUp(event: PointerEvent): void {
    if (!this.dragging) {
      return;
    }
    this.dragging = false;
    try {
      (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture already released
    }
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault();
    if (event.deltaY < 0) {
      this.zoomIn();
    } else if (event.deltaY > 0) {
      this.zoomOut();
    }
  }

  onKeyDown(event: KeyboardEvent): void {
    const step = 32;
    switch (event.key) {
      case '+':
      case '=':
        event.preventDefault();
        this.zoomIn();
        break;
      case '-':
      case '_':
        event.preventDefault();
        this.zoomOut();
        break;
      case '0':
        event.preventDefault();
        this.fitDiagram();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        this.panX.update((x) => x + step);
        break;
      case 'ArrowRight':
        event.preventDefault();
        this.panX.update((x) => x - step);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.panY.update((y) => y + step);
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.panY.update((y) => y - step);
        break;
    }
  }

  async copyMermaid(): Promise<void> {
    const def = this.builtDiagram().definition;
    if (!def || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(def);
      this.copied.set(true);
      if (this.copyResetTimer !== null) {
        clearTimeout(this.copyResetTimer);
      }
      this.copyResetTimer = setTimeout(() => this.copied.set(false), 1800);
    } catch {
      this.exportError.set('Unable to copy Mermaid text to clipboard.');
    }
  }

  downloadMmd(): void {
    const def = this.builtDiagram().definition;
    if (!def) {
      return;
    }
    const blob = new Blob([def], { type: 'text/plain;charset=utf-8' });
    this.triggerBlobDownload(blob, this.buildExportFilename('mmd'));
  }

  downloadSvg(): void {
    if (!this.latestSafeSvg) {
      return;
    }
    const serialized = new XMLSerializer().serializeToString(this.latestSafeSvg);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    this.triggerBlobDownload(blob, this.buildExportFilename('svg'));
  }

  downloadPng(): void {
    if (!this.latestSafeSvg) {
      return;
    }
    this.exportError.set(null);

    const svgClone = this.latestSafeSvg.cloneNode(true) as SVGSVGElement;
    const width = Math.ceil(this.latestViewBox?.width ?? 1200);
    const height = Math.ceil(this.latestViewBox?.height ?? 800);

    const scale = 2;
    const maxDim = 4096;
    const targetW = Math.min(maxDim, width * scale);
    const targetH = Math.min(maxDim, height * scale);

    svgClone.setAttribute('width', String(width));
    svgClone.setAttribute('height', String(height));

    const serialized = new XMLSerializer().serializeToString(svgClone);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          this.exportError.set('Unable to initialize canvas for PNG export.');
          URL.revokeObjectURL(svgUrl);
          return;
        }
        ctx.fillStyle = this.prefersDark() ? '#0f172a' : '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        URL.revokeObjectURL(svgUrl);

        canvas.toBlob((pngBlob) => {
          if (!pngBlob) {
            this.exportError.set('Unable to encode PNG image.');
            return;
          }
          this.triggerBlobDownload(pngBlob, this.buildExportFilename('png'));
        }, 'image/png');
      } catch {
        URL.revokeObjectURL(svgUrl);
        this.exportError.set('PNG export failed in this browser.');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      this.exportError.set('Unable to rasterize SVG diagram for PNG export.');
    };
    img.src = svgUrl;
  }

  private buildExportFilename(ext: string): string {
    const data = this.analysis();
    const pkg = data.packageName || 'catalog';
    const ver = data.version || '0';
    const modeSlug =
      this.mode() === 'order'
        ? 'order-only'
        : this.mode() === 'data-flow'
          ? `data-flow-${this.focusEntry() || 'none'}`
          : 'full-graph';
    return makeSafeDownloadName(`${pkg}-${ver}-${modeSlug}`, ext);
  }

  private triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private scheduleRender(definition: string, dark: boolean, host: HTMLDivElement): void {
    if (this.renderDebounceTimer !== null) {
      clearTimeout(this.renderDebounceTimer);
    }
    this.rendering.set(true);
    this.renderError.set(null);
    const seq = ++this.renderSequence;

    this.renderDebounceTimer = setTimeout(() => {
      void this.renderMermaidSvg(definition, dark, host, seq);
    }, 45);
  }

  private async getMermaid(dark: boolean, useElk: boolean): Promise<MermaidModule['default']> {
    if (!this.mermaidModulePromise) {
      this.mermaidModulePromise = import('mermaid');
    }
    const mod = await this.mermaidModulePromise;
    const mermaid = mod.default;

    if (useElk && !this.elkRegistered) {
      try {
        const elkMod: ElkLayoutsModule = await import('@mermaid-js/layout-elk');
        mermaid.registerLayoutLoaders(elkMod.default);
        this.elkRegistered = true;
      } catch {
        this.elkAvailable = false;
      }
    }

    const theme: 'dark' | 'default' = dark ? 'dark' : 'default';
    const layout = useElk && this.elkAvailable ? 'elk' : 'dagre';
    const configKey = `${theme}:${layout}`;

    if (this.initializedConfigKey !== configKey) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        htmlLabels: false,
        theme,
        layout,
        flowchart: {
          htmlLabels: false,
          useMaxWidth: false,
          curve: 'basis',
        },
      });
      this.initializedConfigKey = configKey;
    }
    return mermaid;
  }

  private async renderMermaidSvg(
    definition: string,
    dark: boolean,
    host: HTMLDivElement,
    seq: number
  ): Promise<void> {
    try {
      let svgOutput: string;
      try {
        const mermaid = await this.getMermaid(dark, this.elkAvailable);
        if (seq !== this.renderSequence) {
          return;
        }
        const diagramId = `cfd-mermaid-${seq}`;
        const rendered = await mermaid.render(diagramId, definition);
        svgOutput = rendered.svg;
      } catch {
        // Fallback to default dagre layout if ELK layout fails for any graph shape
        if (!this.elkAvailable) {
          throw new Error('Render failed');
        }
        this.elkAvailable = false;
        const mermaid = await this.getMermaid(dark, false);
        if (seq !== this.renderSequence) {
          return;
        }
        const diagramId = `cfd-mermaid-fallback-${seq}`;
        const rendered = await mermaid.render(diagramId, definition);
        svgOutput = rendered.svg;
      }

      if (seq !== this.renderSequence) {
        return;
      }

      const safeSvg = this.parseAndSanitizeSvg(svgOutput);
      if (!safeSvg) {
        this.renderError.set('Rendered diagram SVG failed safety validation.');
        this.svgReady.set(false);
        this.rendering.set(false);
        return;
      }

      const imported = document.importNode(safeSvg, true) as SVGSVGElement;
      const vb = this.extractViewBox(imported);
      this.latestViewBox = vb;

      imported.style.maxWidth = 'none';
      imported.style.maxHeight = 'none';
      imported.setAttribute('width', String(vb.width));
      imported.setAttribute('height', String(vb.height));

      host.replaceChildren(imported);
      this.latestSafeSvg = imported;
      this.svgReady.set(true);
      this.rendering.set(false);

      // Fit to panel width (or focus Stage 1 at readable minimum size) once layout paints
      requestAnimationFrame(() => {
        if (seq === this.renderSequence) {
          this.applyFitOrFirstStageZoom();
        }
      });
    } catch {
      if (seq !== this.renderSequence) {
        return;
      }
      host.replaceChildren();
      this.latestSafeSvg = null;
      this.latestViewBox = null;
      this.svgReady.set(false);
      this.rendering.set(false);
      this.renderError.set('Unable to render Mermaid diagram for this specification.');
    }
  }

  private extractViewBox(svg: SVGSVGElement): { width: number; height: number } {
    const viewBox = svg.getAttribute('viewBox');
    if (viewBox) {
      const parts = viewBox.trim().split(/[\s,]+/);
      if (parts.length === 4) {
        const w = Number(parts[2]);
        const h = Number(parts[3]);
        if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
          return { width: w, height: h };
        }
      }
    }
    const wAttr = Number(svg.getAttribute('width'));
    const hAttr = Number(svg.getAttribute('height'));
    return {
      width: Number.isFinite(wAttr) && wAttr > 0 ? wAttr : 900,
      height: Number.isFinite(hAttr) && hAttr > 0 ? hAttr : 600,
    };
  }

  private applyFitOrFirstStageZoom(): void {
    const vb = this.latestViewBox;
    const vpEl = this.viewportRef()?.nativeElement;
    if (!vb || !vpEl) {
      return;
    }

    const vpWidth = vpEl.clientWidth > 0 ? vpEl.clientWidth : 900;
    const fitWidthScale = Math.min(1.25, Math.max(0.1, (vpWidth - 32) / vb.width));

    if (fitWidthScale >= MIN_READABLE_SCALE) {
      this.zoom.set(Number(fitWidthScale.toFixed(2)));
      this.panX.set(0);
      this.panY.set(0);
      this.fitNotice.set(null);
      return;
    }

    // Too wide to fit at readable text size: open zoomed to the first stage
    const readableZoom = 1;
    this.zoom.set(readableZoom);
    this.fitNotice.set('Use zoom or choose Data flow mode');

    // Center Stage 1 region in the viewport
    const firstStageRow = this.analysis().orderRows.find((r) => r.stage === 1) ?? this.analysis().orderRows[0];
    const svg = this.latestSafeSvg;
    if (svg && firstStageRow) {
      const nodeEl = svg.querySelector(`[id*="flowchart-${firstStageRow.nodeId}-"]`) as SVGGElement | null;
      if (nodeEl && typeof nodeEl.getBBox === 'function') {
        try {
          const bbox = nodeEl.getBBox();
          const nodeCenterX = bbox.x + bbox.width / 2;
          const nodeCenterY = bbox.y + bbox.height / 2;
          const svgCenterX = vb.width / 2;
          const svgCenterY = vb.height / 2;
          this.panX.set(Math.round((svgCenterX - nodeCenterX) * readableZoom));
          this.panY.set(Math.round((svgCenterY - nodeCenterY) * readableZoom));
          return;
        } catch {
          // Fallback to top-left Stage 1 alignment if getBBox unavailable
        }
      }
    }

    // Fallback: shift toward top-left where Stage 1 begins
    this.panX.set(Math.round(((vb.width - vpWidth) / 2) * readableZoom));
    this.panY.set(0);
  }

  /**
   * Parses rendered SVG via DOMParser without HTML string injection and strips any script,
   * foreignObject, event handler attributes, or javascript:/data: hrefs.
   */
  private parseAndSanitizeSvg(svgText: string): SVGSVGElement | null {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgText, 'image/svg+xml');
    if (doc.querySelector('parsererror')) {
      return null;
    }
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg') {
      return null;
    }

    const walk = (el: Element): void => {
      const children = Array.from(el.children);
      for (const child of children) {
        const tag = child.tagName.toLowerCase();
        if (
          tag === 'script' ||
          tag === 'foreignobject' ||
          tag === 'iframe' ||
          tag === 'object' ||
          tag === 'embed'
        ) {
          child.remove();
          continue;
        }
        walk(child);
      }

      const attrs = Array.from(el.attributes);
      for (const attr of attrs) {
        const nameLower = attr.name.toLowerCase();
        const valLower = attr.value.trim().toLowerCase();
        if (nameLower.startsWith('on')) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          (nameLower === 'href' || nameLower === 'xlink:href') &&
          (valLower.startsWith('javascript:') ||
            valLower.startsWith('vbscript:') ||
            valLower.startsWith('data:'))
        ) {
          el.removeAttribute(attr.name);
        }
      }
    };

    walk(root);
    return root as unknown as SVGSVGElement;
  }
}
