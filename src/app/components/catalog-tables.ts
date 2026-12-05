import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  computed,
  input,
  model,
  signal,
} from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { buildCsvContent, makeSafeDownloadName } from '../core/csv-export';
import {
  CatalogAnalysisResult,
  FindingRow,
  InputRow,
  OrderRow,
  OutputRow,
  StageGroup,
} from '../core/models';

export type ResultTab = 'orders' | 'inputs' | 'outputs' | 'findings';

@Component({
  selector: 'app-catalog-tables',
  imports: [MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section id="workspace-tabs" aria-label="Catalog analysis views" class="space-y-5">
      <!-- Tab Bar & Live Filter -->
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Catalog views"
          class="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900"
        >
          @for (tab of tabs; track tab.id) {
            <button
              type="button"
              role="tab"
              [attr.id]="'tab-' + tab.id"
              [attr.aria-selected]="activeTab() === tab.id"
              (click)="activeTab.set(tab.id)"
              class="inline-flex min-h-[38px] items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
              [class]="
                activeTab() === tab.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              "
            >
              <span>{{ tab.label }}</span>
              <span class="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {{ tabCount(tab.id) }}
              </span>
            </button>
          }
        </div>

        <div class="relative w-full sm:w-72">
          <label for="table-search" class="sr-only">Filter rows</label>
          <mat-icon
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 !text-[18px] !w-[18px] !h-[18px] text-slate-400"
          >
            search
          </mat-icon>
          <input
            id="table-search"
            type="search"
            [value]="searchQuery()"
            (input)="onSearchInput($event)"
            placeholder="Filter entries, inputs, outputs..."
            class="min-h-[40px] w-full rounded-lg border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
          />
        </div>
      </div>

      <!-- 1. ORDERS TAB (default) -->
      @if (activeTab() === 'orders') {
        <div role="tabpanel" aria-labelledby="tab-orders" class="space-y-6">
          <!-- Vertical Stage Cards -->
          <div class="space-y-4" data-testid="stage-cards">
            @for (group of filteredStageGroups(); track group.title) {
              <article
                data-testid="stage-card"
                class="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              >
                <header
                  class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800"
                >
                  <div class="flex flex-wrap items-center gap-2.5">
                    <h2 class="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {{ group.title }}
                    </h2>
                    @if (group.canStartTogether) {
                      <span class="text-xs font-medium text-teal-700 dark:text-teal-400">
                        · These can start together
                      </span>
                    }
                  </div>
                  <span class="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {{ group.rows.length }} {{ group.rows.length === 1 ? 'entry' : 'entries' }}
                  </span>
                </header>

                <ul class="divide-y divide-slate-100 dark:divide-slate-800">
                  @for (row of group.rows; track row.nodeId) {
                    <li class="px-4 py-3.5">
                      <div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div class="space-y-0.5">
                          <div class="font-mono text-base font-semibold text-slate-900 dark:text-slate-100">
                            {{ row.entry }}
                          </div>
                          <div class="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {{ row.part }}
                          </div>
                        </div>

                        @if (row.repeated || row.conditional || row.external) {
                          <div class="flex flex-wrap items-center gap-1.5">
                            @if (row.repeated) {
                              <span
                                class="inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
                              >
                                repeated
                              </span>
                            }
                            @if (row.conditional) {
                              <span
                                class="inline-flex items-center rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                              >
                                conditional: <span class="ml-1 font-mono">{{ row.whenExpr }}</span>
                              </span>
                            }
                            @if (row.external) {
                              <span
                                class="inline-flex items-center rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800 dark:border-teal-800 dark:bg-teal-950/60 dark:text-teal-200"
                              >
                                external
                              </span>
                            }
                          </div>
                        }
                      </div>

                      <div class="mt-2 text-xs text-slate-600 dark:text-slate-300">
                        @if (row.dependsOn.length > 0) {
                          <span class="font-medium text-slate-700 dark:text-slate-200">Waits for: </span>
                          <span class="font-mono">{{ row.dependsOn.join(', ') }}</span>
                        } @else {
                          <span class="font-medium text-emerald-700 dark:text-emerald-400">Starts immediately</span>
                        }
                      </div>
                    </li>
                  }
                </ul>
              </article>
            } @empty {
              <div class="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                No stage entries match the current filter.
              </div>
            }
          </div>

          <!-- Order Table & Copy Plain Text Action -->
          <div
            id="order-table"
            class="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
          >
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <div>
                <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Order Table
                </h2>
                <p class="text-xs text-slate-500 dark:text-slate-400">
                  Complete creation schedule across all stages
                </p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  (click)="copyOrderText()"
                  class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">
                    {{ orderCopied() ? 'check' : 'content_copy' }}
                  </mat-icon>
                  <span>{{ orderCopied() ? 'Copied order' : 'Copy order as text' }}</span>
                </button>
                <button
                  type="button"
                  (click)="exportOrderCsv()"
                  class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">download</mat-icon>
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            <div class="overflow-x-auto">
              <table class="w-full border-collapse text-left text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                    <th scope="col" class="px-4 py-2.5">Stage</th>
                    <th scope="col" class="px-4 py-2.5">Entry</th>
                    <th scope="col" class="px-4 py-2.5">Part</th>
                    <th scope="col" class="px-4 py-2.5">Waits for</th>
                    <th scope="col" class="px-4 py-2.5">Badges</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
                  @for (row of filteredOrderRows(); track row.nodeId) {
                    <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td class="px-4 py-2.5 font-mono text-xs tabular-nums whitespace-nowrap">
                        @if (row.stage !== null) {
                          <span class="font-semibold text-slate-900 dark:text-slate-100">
                            Stage {{ row.stage }}
                          </span>
                        } @else {
                          <span class="inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400">
                            <mat-icon aria-hidden="true" class="!text-[14px] !w-3.5 !h-3.5">sync_problem</mat-icon>
                            Cycle
                          </span>
                        }
                      </td>
                      <td class="px-4 py-2.5 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                        {{ row.entry }}
                      </td>
                      <td class="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                        {{ row.part }}
                      </td>
                      <td class="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                        @if (row.dependsOn.length > 0) {
                          {{ row.dependsOn.join(', ') }}
                        } @else {
                          <span class="font-sans text-emerald-700 dark:text-emerald-400">Starts immediately</span>
                        }
                      </td>
                      <td class="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300">
                        @if (row.repeated || row.conditional || row.external) {
                          <div class="flex flex-wrap items-center gap-1.5">
                            @if (row.repeated) {
                              <span class="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                                repeated
                              </span>
                            }
                            @if (row.conditional) {
                              <span class="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                                conditional ({{ row.whenExpr }})
                              </span>
                            }
                            @if (row.external) {
                              <span class="rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
                                external
                              </span>
                            }
                          </div>
                        } @else {
                          <span class="text-slate-400 dark:text-slate-500">—</span>
                        }
                      </td>
                    </tr>
                  } @empty {
                    <tr>
                      <td colspan="5" class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                        No entries match the current filter.
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>
      }

      <!-- 2. INPUTS TAB -->
      @if (activeTab() === 'inputs') {
        <div
          id="inputs-table"
          role="tabpanel"
          aria-labelledby="tab-inputs"
          class="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div>
              <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
                Inputs per Entry
              </h2>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                Input mappings, source classifications, and part schema alignment
              </p>
            </div>
            <button
              type="button"
              (click)="exportInputsCsv()"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">download</mat-icon>
              <span>Export CSV</span>
            </button>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-sm">
              <thead>
                <tr class="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                  <th scope="col" class="px-4 py-2.5">Entry</th>
                  <th scope="col" class="px-4 py-2.5">Input Name</th>
                  <th scope="col" class="px-4 py-2.5">Source</th>
                  <th scope="col" class="px-4 py-2.5">Kind of Source</th>
                  <th scope="col" class="px-4 py-2.5">Declared Type & Required</th>
                  <th scope="col" class="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
                @for (row of filteredInputRows(); track row.entry + ':' + row.inputName + ':' + $index) {
                  <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                    <td class="px-4 py-2.5 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {{ row.entry }}
                    </td>
                    <td class="px-4 py-2.5 font-mono text-xs text-slate-800 dark:text-slate-200">
                      {{ row.inputName }}
                    </td>
                    <td class="max-w-xs break-all px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                      {{ row.source }}
                    </td>
                    <td class="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300">
                      {{ row.kind }}
                    </td>
                    <td class="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                      @if (row.declaredType !== null) {
                        <span>{{ row.declaredType }}</span>
                        <span class="ml-1 font-sans text-slate-500 dark:text-slate-400">
                          · {{ row.required ? 'required' : 'optional' }}
                        </span>
                      } @else {
                        <span class="text-slate-400 dark:text-slate-500">—</span>
                      }
                    </td>
                    <td class="px-4 py-2.5 text-xs">
                      @if (row.status === 'mapped') {
                        <span class="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                          <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">check_circle</mat-icon>
                          <span>mapped</span>
                        </span>
                      } @else {
                        <span class="inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400">
                          <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">error</mat-icon>
                          <span>{{ row.status }}</span>
                        </span>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="6" class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                      No inputs match the current filter.
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      }

      <!-- 3. OUTPUTS TAB -->
      @if (activeTab() === 'outputs') {
        <div
          id="outputs-table"
          role="tabpanel"
          aria-labelledby="tab-outputs"
          class="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div>
              <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
                Outputs per Entry
              </h2>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                Output consumers across downstream entries and service outputs
              </p>
            </div>
            <button
              type="button"
              (click)="exportOutputsCsv()"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">download</mat-icon>
              <span>Export CSV</span>
            </button>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-sm">
              <thead>
                <tr class="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                  <th scope="col" class="px-4 py-2.5">Entry</th>
                  <th scope="col" class="px-4 py-2.5">Output Name</th>
                  <th scope="col" class="px-4 py-2.5">Used By</th>
                  <th scope="col" class="px-4 py-2.5">Sensitive</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
                @for (row of filteredOutputRows(); track row.entry + ':' + row.outputName + ':' + $index) {
                  <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                    <td class="px-4 py-2.5 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {{ row.entry }}
                    </td>
                    <td class="px-4 py-2.5 font-mono text-xs text-slate-800 dark:text-slate-200">
                      {{ row.outputName }}
                    </td>
                    <td class="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                      @if (row.usedBy.length > 0) {
                        {{ row.usedBy.join(', ') }}
                      } @else {
                        <span class="font-sans text-amber-700 dark:text-amber-400">Unused</span>
                      }
                    </td>
                    <td class="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                      @if (row.sensitive === true) {
                        <span class="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
                          <mat-icon aria-hidden="true" class="!text-[14px] !w-3.5 !h-3.5">lock</mat-icon>
                          <span>Sensitive</span>
                        </span>
                      } @else if (row.sensitive === false) {
                        <span>No</span>
                      } @else {
                        <span class="text-slate-400 dark:text-slate-500">—</span>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="4" class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                      No outputs match the current filter.
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      }

      <!-- 4. FINDINGS TAB -->
      @if (activeTab() === 'findings') {
        <div
          id="findings-table"
          role="tabpanel"
          aria-labelledby="tab-findings"
          class="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
        >
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div>
              <h2 class="text-base font-semibold text-slate-900 dark:text-slate-100">
                Validation Findings
              </h2>
              <p class="text-xs text-slate-500 dark:text-slate-400">
                Errors, warnings, and schema availability notes
              </p>
            </div>
            <button
              type="button"
              (click)="exportFindingsCsv()"
              class="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <mat-icon aria-hidden="true" class="!text-[16px] !w-4 !h-4">download</mat-icon>
              <span>Export CSV</span>
            </button>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full border-collapse text-left text-sm">
              <thead>
                <tr class="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
                  <th scope="col" class="px-4 py-2.5">Severity</th>
                  <th scope="col" class="px-4 py-2.5">Entry</th>
                  <th scope="col" class="px-4 py-2.5">Message</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
                @for (row of filteredFindings(); track row.severity + ':' + row.entry + ':' + $index) {
                  <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                    <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                      @if (row.severity === 'error') {
                        <span class="inline-flex items-center gap-1 font-semibold text-rose-700 dark:text-rose-400">
                          <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">error</mat-icon>
                          <span>Error</span>
                        </span>
                      } @else if (row.severity === 'warning') {
                        <span class="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400">
                          <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">warning</mat-icon>
                          <span>Warning</span>
                        </span>
                      } @else {
                        <span class="inline-flex items-center gap-1 font-medium text-sky-700 dark:text-sky-400">
                          <mat-icon aria-hidden="true" class="!text-[15px] !w-[15px] !h-[15px]">info</mat-icon>
                          <span>Note</span>
                        </span>
                      }
                    </td>
                    <td class="px-4 py-2.5 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {{ row.entry }}
                    </td>
                    <td class="px-4 py-2.5 text-sm text-slate-700 dark:text-slate-200">
                      {{ row.message }}
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="3" class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                      No findings reported.
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </div>
      }
    </section>
  `,
})
export class CatalogTables implements OnDestroy {
  readonly analysis = input.required<CatalogAnalysisResult>();
  readonly activeTab = model<ResultTab>('orders');

  readonly searchQuery = signal<string>('');
  readonly orderCopied = signal<boolean>(false);

  readonly tabs: { id: ResultTab; label: string }[] = [
    { id: 'orders', label: 'Orders' },
    { id: 'inputs', label: 'Inputs' },
    { id: 'outputs', label: 'Outputs' },
    { id: 'findings', label: 'Findings' },
  ];

  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnDestroy(): void {
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
    }
  }

  readonly filteredOrderRows = computed<OrderRow[]>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const rows = this.analysis().orderRows;
    if (!q) {
      return rows;
    }
    return rows.filter(
      (r) =>
        r.entry.toLowerCase().includes(q) ||
        r.part.toLowerCase().includes(q) ||
        r.dependsOn.some((d) => d.toLowerCase().includes(q)) ||
        (r.stage !== null ? `stage ${r.stage}` : 'cycle').includes(q)
    );
  });

  readonly filteredStageGroups = computed<StageGroup[]>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const groups = this.analysis().stageGroups;
    if (!q) {
      return groups;
    }
    return groups
      .map((g) => ({
        ...g,
        rows: g.rows.filter(
          (r) =>
            r.entry.toLowerCase().includes(q) ||
            r.part.toLowerCase().includes(q) ||
            r.dependsOn.some((d) => d.toLowerCase().includes(q)) ||
            g.title.toLowerCase().includes(q)
        ),
      }))
      .filter((g) => g.rows.length > 0);
  });

  readonly filteredInputRows = computed<InputRow[]>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const rows = this.analysis().inputRows;
    if (!q) {
      return rows;
    }
    return rows.filter(
      (r) =>
        r.entry.toLowerCase().includes(q) ||
        r.inputName.toLowerCase().includes(q) ||
        r.source.toLowerCase().includes(q) ||
        r.kind.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q)
    );
  });

  readonly filteredOutputRows = computed<OutputRow[]>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const rows = this.analysis().outputRows;
    if (!q) {
      return rows;
    }
    return rows.filter(
      (r) =>
        r.entry.toLowerCase().includes(q) ||
        r.outputName.toLowerCase().includes(q) ||
        r.usedBy.some((u) => u.toLowerCase().includes(q))
    );
  });

  readonly filteredFindings = computed<FindingRow[]>(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const rows = this.analysis().findings;
    if (!q) {
      return rows;
    }
    return rows.filter(
      (r) =>
        r.severity.toLowerCase().includes(q) ||
        r.entry.toLowerCase().includes(q) ||
        r.message.toLowerCase().includes(q)
    );
  });

  tabCount(tab: ResultTab): number {
    switch (tab) {
      case 'orders':
        return this.filteredOrderRows().length;
      case 'inputs':
        return this.filteredInputRows().length;
      case 'outputs':
        return this.filteredOutputRows().length;
      case 'findings':
        return this.filteredFindings().length;
    }
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.searchQuery.set(target.value);
  }

  async copyOrderText(): Promise<void> {
    const text = this.analysis().plainOrderText;
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this.orderCopied.set(true);
      if (this.copyResetTimer !== null) {
        clearTimeout(this.copyResetTimer);
      }
      this.copyResetTimer = setTimeout(() => this.orderCopied.set(false), 1800);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  exportOrderCsv(): void {
    const data = this.filteredOrderRows().map((r) => {
      const badges: string[] = [];
      if (r.repeated) {
        badges.push('repeated');
      }
      if (r.conditional) {
        badges.push(`conditional (${r.whenExpr ?? ''})`);
      }
      if (r.external) {
        badges.push('external');
      }
      return [
        r.stage !== null ? `Stage ${r.stage}` : 'Cycle',
        r.entry,
        r.part,
        r.dependsOn.length > 0 ? r.dependsOn.join(', ') : 'Starts immediately',
        badges.join(', '),
      ];
    });
    const csv = buildCsvContent(['Stage', 'Entry', 'Part', 'Waits for', 'Badges'], data);
    this.downloadCsv(csv, 'order');
  }

  exportInputsCsv(): void {
    const data = this.filteredInputRows().map((r) => [
      r.entry,
      r.inputName,
      r.source,
      r.kind,
      r.declaredType !== null ? `${r.declaredType} (${r.required ? 'required' : 'optional'})` : '',
      r.status,
    ]);
    const csv = buildCsvContent(
      ['Entry', 'Input Name', 'Source', 'Kind of Source', 'Declared Type & Required', 'Status'],
      data
    );
    this.downloadCsv(csv, 'inputs');
  }

  exportOutputsCsv(): void {
    const data = this.filteredOutputRows().map((r) => [
      r.entry,
      r.outputName,
      r.usedBy.length > 0 ? r.usedBy.join(', ') : 'Unused',
      r.sensitive === null ? '' : r.sensitive ? 'Yes' : 'No',
    ]);
    const csv = buildCsvContent(['Entry', 'Output Name', 'Used By', 'Sensitive'], data);
    this.downloadCsv(csv, 'outputs');
  }

  exportFindingsCsv(): void {
    const data = this.filteredFindings().map((r) => [r.severity, r.entry, r.message]);
    const csv = buildCsvContent(['Severity', 'Entry', 'Message'], data);
    this.downloadCsv(csv, 'findings');
  }

  private downloadCsv(csv: string, suffix: string): void {
    const a = this.analysis();
    const filename = makeSafeDownloadName(
      `${a.packageName || 'catalog'}-${a.version || '0'}-${suffix}`,
      'csv'
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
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
}
