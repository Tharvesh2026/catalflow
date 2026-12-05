import { deflateSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { analyzeCatalogBytes, compareVersionsDesc, computeTransitiveReduction } from './catalog-analyzer';
import { buildCsvContent, sanitizeCsvCell } from './csv-export';
import { MAX_MERMAID_EDGES } from './limits';
import {
  buildModeDiagramDefinition,
  buildNodeLabelLines,
  ELLIPSIS_THRESHOLD,
  MAX_DIAGRAM_LINE_LENGTH,
  sanitizeMermaidLabel,
  wrapLabelName,
} from './mermaid-builder';

const enc = new TextEncoder();

function makeZip(files: Record<string, Uint8Array | string>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(files)) {
    input[k] = typeof v === 'string' ? enc.encode(v) : v;
  }
  return zipSync(input, { level: 6 });
}

/**
 * Builds a minimal valid ZIP archive with exact control over entry flags,
 * versionMadeBy, and externalAttributes (e.g. for symlink / encryption / path traversal tests).
 */
function buildCustomZip(
  entries: {
    name: string;
    data: Uint8Array;
    flags?: number;
    method?: number;
    versionMadeBy?: number;
    externalAttrs?: number;
  }[]
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const method = entry.method ?? 0;
    const flags = entry.flags ?? 0x0800;
    const payload = method === 8 ? deflateSync(entry.data, { level: 9 }) : entry.data;
    const crc = 0; // Not checked by structural parser

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, entry.versionMadeBy ?? (3 << 8) | 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(38, entry.externalAttrs ?? 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdSize = cdParts.reduce((acc, p) => acc + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdSize + 22;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

const FIXTURE_A_ROOT = `
apiVersion: platform.stackorbit.com/so/v1
kind: CustomerFacingServiceSpec
metadata:
  name: vps
  version: 1.0.0
characteristics:
  - name: hostname
    valueType: string
  - name: disk_gb
    valueType: integer
  - name: disk_type
    valueType: string
  - name: cpu_cores
    valueType: integer
  - name: ram_gb
    valueType: integer
  - name: bw_limit_tb
    valueType: integer
  - name: net_speed_mbps
    valueType: integer
  - name: hypervisor_host
    valueType: string
composition:
  - rfs: rfs-vm-volume
    inputs:
      name: "\${cfs.hostname}-root"
      size_gb: "\${cfs.disk_gb}"
      disk_type: "\${cfs.disk_type}"
  - rfs: rfs-vm
    dependsOn: [rfs-vm-volume]
    inputs:
      name: "\${cfs.hostname}"
      cpu_cores: "\${cfs.cpu_cores}"
      ram_gb: "\${cfs.ram_gb}"
      volume_id: "\${rfs.rfs-vm-volume.outputs.volume_id}"
      bw_limit_tb: "\${cfs.bw_limit_tb}"
      net_speed_mbps: "\${cfs.net_speed_mbps}"
      hypervisor_host: "\${cfs.hypervisor_host}"
outputs:
  ip_address:
    value: "\${rfs.rfs-vm.outputs.ip_address}"
`;

const FIXTURE_A_VOLUME_PART = `
kind: ResourceFacingServiceSpec
metadata:
  name: rfs-vm-volume
inputs:
  type: object
  required: [name, size_gb, disk_type]
  properties:
    name:
      type: string
    size_gb:
      type: integer
    disk_type:
      type: string
outputs:
  volume_id:
    type: string
`;

const FIXTURE_A_VM_PART = `
kind: ResourceFacingServiceSpec
metadata:
  name: rfs-vm
inputs:
  type: object
  required: [name, cpu_cores, ram_gb, volume_id, bw_limit_tb, net_speed_mbps, hypervisor_host]
  properties:
    name:
      type: string
    cpu_cores:
      type: integer
    ram_gb:
      type: integer
    volume_id:
      type: string
    bw_limit_tb:
      type: integer
    net_speed_mbps:
      type: integer
    hypervisor_host:
      type: string
outputs:
  vm_id:
    type: string
  ip_address:
    type: string
`;

describe('Catalog Flow Designer - Acceptance, Security & Load Tests', () => {
  describe('Fixture A: vps 1.0.0 (ZIP and root-only YAML)', () => {
    it('computes stages, edges, text template, and unused vm_id warning from full ZIP', () => {
      const zip = makeZip({
        'spec.yaml': FIXTURE_A_ROOT,
        'rfs/rfs-vm-volume/spec.yaml': FIXTURE_A_VOLUME_PART,
        'rfs/rfs-vm/spec.yaml': FIXTURE_A_VM_PART,
      });

      const res = analyzeCatalogBytes({ bytes: zip, fileName: 'vps-1.0.0.zip' });
      expect(res.ok).toBe(true);
      expect(res.hasPartSpecs).toBe(true);
      expect(res.stats.errorCount).toBe(0);
      expect(res.orderRows.map((r) => [r.entry, r.stage])).toEqual([
        ['rfs-vm-volume', 1],
        ['rfs-vm', 2],
      ]);

      expect(res.edges).toHaveLength(1);
      expect(res.reducedEdges).toHaveLength(1);
      expect(res.edges[0].mappings).toEqual([{ output: 'volume_id', input: 'volume_id' }]);
      expect(res.mermaidTB).toContain('flowchart TB');
      expect(res.mermaidLR).toContain('flowchart LR');
      expect(res.mermaidLR).not.toContain('subgraph');
      expect(res.mermaidLR).not.toContain('Service outputs');
      expect(res.mermaidLR).not.toContain('volume_id -&gt; volume_id');

      const fullDiagram = buildModeDiagramDefinition({
        mode: 'full',
        direction: 'LR',
        orderRows: res.orderRows,
        edges: res.edges,
        reducedEdges: res.reducedEdges,
        serviceOutputLinks: res.serviceOutputLinks,
        showServiceOutputs: true,
        focusEntry: null,
        darkTheme: false,
      });
      expect(fullDiagram.definition).toContain('volume_id -&gt; volume_id');
      expect(fullDiagram.definition).toContain('Service outputs');
      expect(fullDiagram.definition).toContain('ip_address');

      const volNameInput = res.inputRows.find(
        (i) => i.entry === 'rfs-vm-volume' && i.inputName === 'name'
      );
      expect(volNameInput?.kind).toBe('text template');
      expect(volNameInput?.source).toBe('${cfs.hostname}-root');

      expect(
        res.findings.some(
          (f) => f.severity === 'warning' && f.entry === 'rfs-vm' && f.message.includes('vm_id')
        )
      ).toBe(true);
    });

    it('analyzes root spec.yaml alone with note that declared lists require the zip', () => {
      const res = analyzeCatalogBytes({
        bytes: enc.encode(FIXTURE_A_ROOT),
        fileName: 'spec.yaml',
      });

      expect(res.ok).toBe(true);
      expect(res.hasPartSpecs).toBe(false);
      expect(res.stats.errorCount).toBe(0);
      expect(res.orderRows.map((r) => [r.entry, r.stage])).toEqual([
        ['rfs-vm-volume', 1],
        ['rfs-vm', 2],
      ]);
      expect(res.findings.some((f) => f.severity === 'note' && f.message.toLowerCase().includes('zip'))).toBe(true);
      expect(res.findings.some((f) => f.message.includes('vm_id'))).toBe(false);
    });
  });

  describe('Fixture B: vps 1.6.0 reversed file order', () => {
    it('ignores YAML position and assigns the same stages as Fixture A', () => {
      const reversedYaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: vps
  version: 1.6.0
composition:
  - rfs: rfs-vm
    dependsOn: [rfs-vm-volume]
    inputs:
      volume_id: "\${rfs.rfs-vm-volume.outputs.volume_id}"
  - rfs: rfs-vm-volume
    inputs:
      name: "\${cfs.hostname}-root"
outputs:
  ip_address:
    value: "\${rfs.rfs-vm.outputs.ip_address}"
`;
      const res = analyzeCatalogBytes({
        bytes: enc.encode(reversedYaml),
        fileName: 'vps-1.6.0.yaml',
      });
      expect(res.ok).toBe(true);
      expect(res.orderRows.map((r) => [r.entry, r.stage])).toEqual([
        ['rfs-vm-volume', 1],
        ['rfs-vm', 2],
      ]);
    });
  });

  describe('Further domain and validation fixtures', () => {
    it('detects dependency cycles, names entries, and draws nodes without stage subgraphs', () => {
      const cycleYaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: cycle-test
  version: 1.0.0
composition:
  - rfs: alpha
    dependsOn: [beta]
  - rfs: beta
    dependsOn: [alpha]
  - rfs: solo
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(cycleYaml), fileName: 'cycle.yaml' });
      expect(res.ok).toBe(true);
      const cycleFinding = res.findings.find(
        (f) => f.severity === 'error' && f.message.toLowerCase().includes('cycle')
      );
      expect(cycleFinding?.message).toContain('alpha');
      expect(cycleFinding?.message).toContain('beta');

      const soloRow = res.orderRows.find((r) => r.entry === 'solo');
      const alphaRow = res.orderRows.find((r) => r.entry === 'alpha');
      const betaRow = res.orderRows.find((r) => r.entry === 'beta');
      expect(soloRow?.stage).toBe(1);
      expect(alphaRow?.stage).toBeNull();
      expect(betaRow?.stage).toBeNull();
      expect(res.mermaidLR).toContain('alpha');
      expect(res.mermaidLR).toContain('beta');
      expect(res.mermaidLR).toContain('Stage 1');
      expect(res.mermaidLR).toContain('Cycle');
      expect(res.mermaidLR).not.toContain('subgraph');
      expect(res.stageGroups.some((g) => g.title === 'Stage 1: created first')).toBe(true);
    });

    it('reports error for missing dependsOn target, self-dependency, and unlisted rfs reference', () => {
      const badDepsYaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: bad-deps
  version: 1.0.0
composition:
  - rfs: part-a
    dependsOn: [ghost-part, part-a]
  - rfs: part-b
    inputs:
      val: "\${rfs.part-a.outputs.out_val}"
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(badDepsYaml), fileName: 'bad-deps.yaml' });
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('ghost-part'))).toBe(true);
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('itself'))).toBe(true);
      expect(
        res.findings.some((f) => f.severity === 'error' && f.message.includes('not listed in its dependsOn'))
      ).toBe(true);
    });

    it('reports zip-only schema errors: undeclared output, missing required input, undeclared mapped input', () => {
      const zip = makeZip({
        'root.yaml': `
kind: CustomerFacingServiceSpec
metadata:
  name: schema-checks
  version: 1.0.0
characteristics:
  - name: c1
  - name: unused_char
composition:
  - rfs: p1
    inputs:
      known_in: "\${cfs.c1}"
      extra_in: "\${cfs.missing_char}"
  - rfs: p2
    dependsOn: [p1]
    inputs:
      ref_in: "\${rfs.p1.outputs.undeclared_out}"
`,
        'parts/p1.yaml': `
kind: ResourceFacingServiceSpec
metadata:
  name: p1
inputs:
  type: object
  required: [known_in, missing_req]
  properties:
    known_in: { type: string }
    missing_req: { type: string }
outputs:
  real_out: { type: string }
`,
        'parts/p2.yaml': `
kind: ResourceFacingServiceSpec
metadata:
  name: p2
inputs:
  type: object
  properties:
    ref_in: { type: string }
outputs: {}
`,
      });

      const res = analyzeCatalogBytes({ bytes: zip, fileName: 'schema.zip' });
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('extra_in'))).toBe(true);
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('missing_req'))).toBe(true);
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('undeclared_out'))).toBe(true);
      expect(res.findings.some((f) => f.severity === 'error' && f.message.includes('missing_char'))).toBe(true);
      expect(res.findings.some((f) => f.severity === 'warning' && f.message.includes('unused_char'))).toBe(true);
      expect(
        res.inputRows.some(
          (r) => r.inputName === 'missing_req' && r.status === 'declared and required but not mapped'
        )
      ).toBe(true);
      expect(
        res.inputRows.some((r) => r.inputName === 'extra_in' && r.status === 'mapped but not declared')
      ).toBe(true);
    });

    it('handles two independent entries, external package/part, when, count, and indexed references', () => {
      const yaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: features
  version: 2.0.0
composition:
  - rfs: base/ext-part
  - rfs: worker
    count: "\${cfs.n}"
    when: "\${cfs.enabled} == true"
    dependsOn: [ext-part]
    inputs:
      a: "\${rfs.ext-part[0].outputs.id}"
      b: "\${rfs.ext-part[\${index}].outputs.addr}"
      c: "\${rfs.ext-part[*].outputs.names}"
      d: "\${service.id}"
      e: "\${custom.unknown}"
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(yaml), fileName: 'features.yaml' });
      expect(res.ok).toBe(true);
      expect(res.stats.errorCount).toBe(0);
      const extRow = res.orderRows.find((r) => r.entry === 'ext-part');
      const workerRow = res.orderRows.find((r) => r.entry === 'worker');
      expect(extRow?.external).toBe(true);
      expect(extRow?.stage).toBe(1);
      expect(workerRow?.stage).toBe(2);
      expect(workerRow?.conditional).toBe(true);
      expect(workerRow?.repeated).toBe(true);
      expect(res.mermaidLR).toContain('stroke-dasharray: 5 5');
      expect(res.inputRows.find((r) => r.inputName === 'd')?.kind).toBe('order context');
      expect(res.inputRows.find((r) => r.inputName === 'e')?.kind).toBe('other reference');
    });

    it('places two independent entries in Stage 1 with no arrow between them', () => {
      const yaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: parallel
  version: 1.0.0
composition:
  - rfs: part-one
  - rfs: part-two
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(yaml), fileName: 'parallel.yaml' });
      expect(res.orderRows.map((r) => [r.entry, r.stage])).toEqual([
        ['part-one', 1],
        ['part-two', 1],
      ]);
      expect(res.edges).toHaveLength(0);
    });

    it('rejects plural compositions, empty composition, duplicate entry names, and multiple YAML documents', () => {
      const plural = analyzeCatalogBytes({
        bytes: enc.encode('kind: CustomerFacingServiceSpec\nmetadata:\n  name: p\ncompositions:\n  - rfs: a\n'),
        fileName: 'plural.yaml',
      });
      expect(plural.findings.some((f) => f.severity === 'error' && f.message.includes('compositions'))).toBe(true);

      const empty = analyzeCatalogBytes({
        bytes: enc.encode('kind: CustomerFacingServiceSpec\nmetadata:\n  name: e\ncomposition: []\n'),
        fileName: 'empty.yaml',
      });
      expect(empty.findings.some((f) => f.severity === 'error' && f.message.includes('empty'))).toBe(true);

      const dupEntry = analyzeCatalogBytes({
        bytes: enc.encode(
          'kind: CustomerFacingServiceSpec\nmetadata:\n  name: d\ncomposition:\n  - rfs: same\n  - rfs: same\n'
        ),
        fileName: 'dup.yaml',
      });
      expect(dupEntry.findings.some((f) => f.severity === 'error' && f.message.includes('Duplicate entry'))).toBe(
        true
      );

      const multiDoc = analyzeCatalogBytes({
        bytes: enc.encode('kind: CustomerFacingServiceSpec\n---\nkind: ResourceFacingServiceSpec\n'),
        fileName: 'multi.yaml',
      });
      expect(multiDoc.ok).toBe(false);
      expect(multiDoc.fatalError).toContain('2 YAML documents');
    });

    it('supports UTF-8 BOM and Windows CRLF line endings', () => {
      const bomCrlf = '\uFEFF' + FIXTURE_A_ROOT.replaceAll('\n', '\r\n');
      const res = analyzeCatalogBytes({ bytes: enc.encode(bomCrlf), fileName: 'bom.yaml' });
      expect(res.ok).toBe(true);
      expect(res.orderRows).toHaveLength(2);
    });

    it('sorts versions 1.10.0 newer than 1.9.0, handles top-level folder, ignores dotfiles/__MACOSX, and detects zip by PK bytes', () => {
      expect(compareVersionsDesc('1.10.0', '1.9.0')).toBeLessThan(0);

      const zip = makeZip({
        'top-wrapper/vps/1.9.0/any-name.yaml': `
kind: CustomerFacingServiceSpec
metadata:
  name: vps
  version: 1.9.0
composition:
  - rfs: old-part
`,
        'top-wrapper/vps/1.10.0/custom.yml': `
kind: CustomerFacingServiceSpec
metadata:
  name: vps
  version: 1.10.0
composition:
  - rfs: new-part
`,
        'top-wrapper/.DS_Store': 'binaryjunk',
        '__MACOSX/top-wrapper/._custom.yml': 'junk',
      });

      // Even if named .yaml, PK magic bytes identify it as a ZIP
      const res = analyzeCatalogBytes({ bytes: zip, fileName: 'misnamed.yaml' });
      expect(res.ok).toBe(true);
      expect(res.sourceKind).toBe('zip');
      expect(res.availablePackages).toEqual([{ packageName: 'vps', versions: ['1.10.0', '1.9.0'] }]);
      expect(res.version).toBe('1.10.0');
      expect(res.orderRows[0].entry).toBe('new-part');
    });

    it('reports clear message when ZIP contains no CustomerFacingServiceSpec', () => {
      const zip = makeZip({
        'rfs/part/spec.yaml': FIXTURE_A_VOLUME_PART,
      });
      const res = analyzeCatalogBytes({ bytes: zip, fileName: 'no-root.zip' });
      expect(res.ok).toBe(false);
      expect(res.fatalError).toContain('CustomerFacingServiceSpec');
    });
  });

  describe('Security fixtures', () => {
    it('blocks YAML alias bombs (Billion Laughs)', () => {
      const bomb = `
kind: CustomerFacingServiceSpec
a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]
b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]
c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]
d: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]
e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d]
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(bomb), fileName: 'bomb.yaml' });
      expect(res.ok).toBe(false);
      expect(res.fatalError).toContain('alias');
    });

    it('blocks __proto__, constructor, and prototype keys without polluting Object.prototype', () => {
      const protoYaml = `
kind: CustomerFacingServiceSpec
__proto__:
  polluted: true
composition:
  - rfs: ok
`;
      const res1 = analyzeCatalogBytes({ bytes: enc.encode(protoYaml), fileName: 'proto.yaml' });
      expect(res1.ok).toBe(false);
      expect(res1.fatalError).toContain('__proto__');
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

      const ctorYaml = `
kind: CustomerFacingServiceSpec
constructor:
  evil: true
`;
      const res2 = analyzeCatalogBytes({ bytes: enc.encode(ctorYaml), fileName: 'ctor.yaml' });
      expect(res2.ok).toBe(false);
      expect(res2.fatalError).toContain('constructor');
    });

    it('neutralizes HTML, script tags, Mermaid init/click directives, quotes, pipes, and bidi overrides', () => {
      const evilYaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: xss-test
  version: 1.0.0
composition:
  - rfs: "%%{init:{'theme':'base'}}%%\u202E<script>alert(1)</script>|click n0"
    inputs:
      'x" onclick="alert(1)': "\${cfs.a}"
`;
      const res = analyzeCatalogBytes({ bytes: enc.encode(evilYaml), fileName: 'xss.yaml' });
      expect(res.ok).toBe(true);
      for (const mode of ['order', 'full'] as const) {
        const built = buildModeDiagramDefinition({
          mode,
          direction: 'TB',
          orderRows: res.orderRows,
          edges: res.edges,
          reducedEdges: res.reducedEdges,
          serviceOutputLinks: res.serviceOutputLinks,
          showServiceOutputs: false,
          focusEntry: null,
          darkTheme: false,
        });
        expect(built.definition).not.toContain('<script>');
        expect(built.definition).not.toContain('%%{init');
        expect(built.definition).not.toContain('\u202E');
        expect(built.definition).toContain('n0["');
      }
      expect(sanitizeMermaidLabel('a|b[c]{d}`e\\f\u202E')).not.toMatch(/[|[\]{}`\\\u202E]/);
    });

    it('blocks zip with ../ path traversal, absolute paths, symlinks, and encrypted entries', () => {
      const traversalZip = buildCustomZip([{ name: '../etc/passwd', data: enc.encode('root:x') }]);
      expect(analyzeCatalogBytes({ bytes: traversalZip, fileName: 'trav.zip' }).fatalError).toContain('..');

      const absZip = buildCustomZip([{ name: '/etc/passwd', data: enc.encode('root:x') }]);
      expect(analyzeCatalogBytes({ bytes: absZip, fileName: 'abs.zip' }).fatalError).toContain('absolute');

      const symlinkZip = buildCustomZip([
        {
          name: 'link.yaml',
          data: enc.encode('/etc/passwd'),
          versionMadeBy: (3 << 8) | 20,
          externalAttrs: 0o120777 << 16,
        },
      ]);
      expect(analyzeCatalogBytes({ bytes: symlinkZip, fileName: 'symlink.zip' }).fatalError).toContain(
        'symbolic link'
      );

      const encryptedZip = buildCustomZip([
        {
          name: 'secret.yaml',
          data: enc.encode('kind: CustomerFacingServiceSpec'),
          flags: 0x0001,
        },
      ]);
      expect(analyzeCatalogBytes({ bytes: encryptedZip, fileName: 'enc.zip' }).fatalError).toContain(
        'encrypted'
      );
    });

    it('blocks zip bombs with high compression ratio mid-stream', () => {
      const zeros = new Uint8Array(1024 * 1024); // 1 MB zeros -> ~1 KB compressed (> 100:1)
      const bombZip = buildCustomZip([{ name: 'bomb.yaml', data: zeros, method: 8 }]);
      const res = analyzeCatalogBytes({ bytes: bombZip, fileName: 'bomb.zip' });
      expect(res.ok).toBe(false);
      expect(res.fatalError).toContain('compression ratio');
    });

    it('blocks nested zip inside a zip (by extension and by PK magic bytes)', () => {
      const inner = makeZip({ 'inner.yaml': 'kind: CustomerFacingServiceSpec' });
      const nestedByExt = makeZip({ 'nested.zip': inner, 'spec.yaml': FIXTURE_A_ROOT });
      expect(analyzeCatalogBytes({ bytes: nestedByExt, fileName: 'nested.zip' }).fatalError).toContain(
        'nested ZIP'
      );

      const nestedByMagic = makeZip({ 'disguised.bin': inner, 'spec.yaml': FIXTURE_A_ROOT });
      expect(analyzeCatalogBytes({ bytes: nestedByMagic, fileName: 'nested2.zip' }).fatalError).toContain(
        'nested ZIP'
      );
    });

    it('blocks zip with 2001 entries and 5 MB single file', () => {
      const entries: { name: string; data: Uint8Array }[] = [];
      const tiny = enc.encode('x');
      for (let i = 0; i < 2001; i++) {
        entries.push({ name: `f${i}.txt`, data: tiny });
      }
      const tooManyZip = buildCustomZip(entries);
      expect(analyzeCatalogBytes({ bytes: tooManyZip, fileName: '2001.zip' }).fatalError).toContain('2000');

      const fiveMb = new Uint8Array(5 * 1024 * 1024);
      fiveMb.fill(65);
      const fiveMbRes = analyzeCatalogBytes({ bytes: fiveMb, fileName: 'huge.yaml' });
      expect(fiveMbRes.ok).toBe(false);
      expect(fiveMbRes.fatalError).toContain('4 MB');
    });

    it('rejects renamed non-zip with .zip extension and invalid .yaml text', () => {
      const fakeZip = analyzeCatalogBytes({
        bytes: enc.encode('this is plain text not a zip or yaml mapping'),
        fileName: 'fake.zip',
      });
      expect(fakeZip.ok).toBe(false);
      expect(fakeZip.fatalError).toContain('ZIP');

      const badYaml = analyzeCatalogBytes({
        bytes: enc.encode('kind: [unclosed bracket'),
        fileName: 'broken.yaml',
      });
      expect(badYaml.ok).toBe(false);
      expect(badYaml.fatalError).toContain('Invalid YAML');
    });

    it('protects CSV exports against formula injection', () => {
      expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
      expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
      expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
      expect(sanitizeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
      const csv = buildCsvContent(['Col'], [['=HYPERLINK("http://evil")']]);
      expect(csv).toContain("'=HYPERLINK");
    });
  });

  describe('Load & scale tests', () => {
    it('handles 50 uploads in a row quickly without errors', () => {
      const zip = makeZip({
        'spec.yaml': FIXTURE_A_ROOT,
        'rfs/rfs-vm-volume/spec.yaml': FIXTURE_A_VOLUME_PART,
        'rfs/rfs-vm/spec.yaml': FIXTURE_A_VM_PART,
      });
      const start = performance.now();
      for (let i = 0; i < 50; i++) {
        const res = analyzeCatalogBytes({ bytes: zip, fileName: `upload-${i}.zip` });
        expect(res.ok).toBe(true);
      }
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(5000);
    });

    it('handles the largest allowed zip of 2000 files without failing', () => {
      const entries: { name: string; data: Uint8Array }[] = [
        { name: 'spec.yaml', data: enc.encode(FIXTURE_A_ROOT) },
      ];
      const noteBytes = enc.encode('ok');
      for (let i = 1; i < 2000; i++) {
        entries.push({ name: `docs/file-${i}.txt`, data: noteBytes });
      }
      const maxZip = buildCustomZip(entries);
      const res = analyzeCatalogBytes({ bytes: maxZip, fileName: 'max-2000.zip' });
      expect(res.ok).toBe(true);
      expect(res.orderRows).toHaveLength(2);
    });

    it('handles a 200-entry composition cleanly and skips Mermaid diagram cleanly if over edge cap', () => {
      const lines: string[] = [
        'kind: CustomerFacingServiceSpec',
        'metadata:',
        '  name: large-200',
        '  version: 1.0.0',
        'composition:',
      ];
      for (let i = 0; i < 200; i++) {
        lines.push(`  - rfs: part-${i}`);
        if (i > 0) {
          lines.push(`    dependsOn: [part-${i - 1}]`);
          lines.push('    inputs:');
          lines.push(`      in_val: "\${rfs.part-${i - 1}.outputs.out_val}"`);
        }
      }
      const res = analyzeCatalogBytes({
        bytes: enc.encode(lines.join('\n')),
        fileName: 'large-200.yaml',
      });
      expect(res.ok).toBe(true);
      expect(res.orderRows).toHaveLength(200);
      expect(res.orderRows[199].stage).toBe(200);
      expect(res.edges.length).toBeLessThanOrEqual(MAX_MERMAID_EDGES);
      expect(res.mermaidLR).not.toBeNull();
    });

    it('skips Mermaid diagram with a clear message when edge count exceeds MAX_MERMAID_EDGES', () => {
      // 1) Dense transitive tournament (435 full edges, 29 reduced edges): Full graph skipped, Order-only still draws
      const denseLines: string[] = [
        'kind: CustomerFacingServiceSpec',
        'metadata:',
        '  name: dense-edges',
        '  version: 1.0.0',
        'composition:',
      ];
      for (let i = 0; i < 30; i++) {
        denseLines.push(`  - rfs: node-${i}`);
        if (i > 0) {
          const deps = Array.from({ length: i }, (_, j) => `node-${j}`).join(', ');
          denseLines.push(`    dependsOn: [${deps}]`);
        }
      }
      const denseRes = analyzeCatalogBytes({
        bytes: enc.encode(denseLines.join('\n')),
        fileName: 'dense.yaml',
      });
      expect(denseRes.ok).toBe(true);
      expect(denseRes.edges.length).toBeGreaterThan(MAX_MERMAID_EDGES);
      expect(denseRes.diagramSkippedReason).toContain('Full graph skipped');
      const denseFull = buildModeDiagramDefinition({
        mode: 'full',
        direction: 'TB',
        orderRows: denseRes.orderRows,
        edges: denseRes.edges,
        reducedEdges: denseRes.reducedEdges,
        serviceOutputLinks: denseRes.serviceOutputLinks,
        showServiceOutputs: false,
        focusEntry: null,
        darkTheme: false,
      });
      expect(denseFull.definition).toBeNull();
      expect(denseFull.skippedReason).toContain('Diagram skipped');

      // 2) Dense 2-layer bipartite graph (20 sources -> 20 sinks = 400 irreducible edges): even Order-only skips
      const bipLines: string[] = [
        'kind: CustomerFacingServiceSpec',
        'metadata:',
        '  name: bipartite-edges',
        '  version: 1.0.0',
        'composition:',
      ];
      for (let i = 0; i < 20; i++) {
        bipLines.push(`  - rfs: src-${i}`);
      }
      const allSources = Array.from({ length: 20 }, (_, i) => `src-${i}`).join(', ');
      for (let j = 0; j < 20; j++) {
        bipLines.push(`  - rfs: sink-${j}`);
        bipLines.push(`    dependsOn: [${allSources}]`);
      }
      const bipRes = analyzeCatalogBytes({
        bytes: enc.encode(bipLines.join('\n')),
        fileName: 'bip.yaml',
      });
      expect(bipRes.ok).toBe(true);
      expect(bipRes.reducedEdges.length).toBe(400);
      expect(bipRes.mermaidLR).toBeNull();
      expect(bipRes.mermaidTB).toBeNull();
      expect(bipRes.diagramSkippedReason).toContain('Diagram skipped');
    });

    it('analyzes the full cfs-cloudstack 2.2.2 catalog accurately', () => {
      const cloudstackYaml = `
apiVersion: platform.stackorbit.com/so/v1
kind: CustomerFacingServiceSpec
metadata:
  name: cfs-cloudstack
  version: 2.2.2
characteristics:
  - name: cluster_name
  - name: cluster_version
  - name: control_plane_count
  - name: worker_count
  - name: name
  - name: zone
  - name: service_offering
  - name: template
  - name: root_disk_size_gb
  - name: user_data
  - name: network_offering
  - name: network_id
  - name: network_cidr
  - name: data_disk
  - name: data_disk_offering
  - name: data_disk_size_gb
  - name: data_disk_attached
  - name: ssh_keypair
  - name: ssh_user
  - name: ssh_public_port
  - name: worker_ssh_public_port
  - name: ssh_allowed_cidr
  - name: expose_kube_api
  - name: kube_api_allowed_cidr
composition:
  - rfs: rfs-cloudstack-sshkeys
    inputs:
      keypair_name: "so-\${service.id}"
      existing_keypair: "\${cfs.ssh_keypair}"
  - rfs: rfs-cloudstack-network
    inputs:
      name: "\${cfs.name}-net"
      display_text: "\${cfs.cluster_name} (\${cfs.name}-net)"
      cidr: "\${cfs.network_cidr}"
      network_offering: "\${cfs.network_offering}"
      network_id: "\${cfs.network_id}"
      zone: "\${cfs.zone}"
  - rfs: rfs-cloudstack-ipaddress
    dependsOn: [rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      reuse_source_nat: "\${rfs.rfs-cloudstack-network.outputs.existing}"
  - rfs: rfs-cloudstack-egress
    dependsOn: [rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      cidr_list: "\${rfs.rfs-cloudstack-network.outputs.cidr}"
  - rfs: rfs-rancher-cluster
    inputs:
      cluster_name: "\${cfs.cluster_name}"
      cluster_version: "\${cfs.cluster_version}"
  - rfs: rfs-cloudstack-instance
    as: control
    count: "\${cfs.control_plane_count}"
    dependsOn: [rfs-cloudstack-sshkeys, rfs-cloudstack-network]
    inputs:
      name: "\${cfs.cluster_name}-control"
      node_index: "\${index}"
      zone: "\${cfs.zone}"
      service_offering: "\${cfs.service_offering}"
      template: "\${cfs.template}"
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      keypair: "\${rfs.rfs-cloudstack-sshkeys.outputs.keypair_name}"
      root_disk_size_gb: "\${cfs.root_disk_size_gb}"
      user_data: "\${cfs.user_data}"
  - rfs: rfs-cloudstack-instance
    as: node
    count: "\${cfs.worker_count}"
    dependsOn: [rfs-cloudstack-sshkeys, rfs-cloudstack-network]
    inputs:
      name: "\${cfs.cluster_name}-node"
      node_index: "\${index}"
      zone: "\${cfs.zone}"
      service_offering: "\${cfs.service_offering}"
      template: "\${cfs.template}"
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      keypair: "\${rfs.rfs-cloudstack-sshkeys.outputs.keypair_name}"
      root_disk_size_gb: "\${cfs.root_disk_size_gb}"
      user_data: "\${cfs.user_data}"
  - rfs: rfs-cloudstack-volume
    as: data
    count: "\${cfs.worker_count}"
    dependsOn: [node]
    when: "\${cfs.data_disk} == true"
    inputs:
      name: "\${cfs.cluster_name}-data"
      node_index: "\${index}"
      zone: "\${cfs.zone}"
      disk_offering: "\${cfs.data_disk_offering}"
      size_gb: "\${cfs.data_disk_size_gb}"
      virtual_machine_id: "\${rfs.node[\${index}].outputs.instance_id}"
      attached: "\${cfs.data_disk_attached}"
  - rfs: rfs-cloudstack-firewall
    as: control-ssh-rule
    dependsOn: [rfs-cloudstack-ipaddress, rfs-cloudstack-egress, control, node]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      cidr_list: "\${cfs.ssh_allowed_cidr}"
      range_start: "\${cfs.ssh_public_port}"
      range_length: "\${cfs.control_plane_count}"
  - rfs: rfs-cloudstack-firewall
    as: node-ssh-rule
    dependsOn: [rfs-cloudstack-ipaddress, control-ssh-rule]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      cidr_list: "\${cfs.ssh_allowed_cidr}"
      range_start: "\${cfs.worker_ssh_public_port}"
      range_length: "\${cfs.worker_count}"
  - rfs: rfs-cloudstack-portforwarding
    as: control-ssh
    count: "\${cfs.control_plane_count}"
    dependsOn: [rfs-cloudstack-ipaddress, control, node-ssh-rule]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.control[\${index}].outputs.instance_id}"
      public_port: "\${cfs.ssh_public_port}"
      node_index: "\${index}"
  - rfs: rfs-cloudstack-portforwarding
    as: node-ssh
    count: "\${cfs.worker_count}"
    dependsOn: [rfs-cloudstack-ipaddress, node, control-ssh]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.node[\${index}].outputs.instance_id}"
      public_port: "\${cfs.worker_ssh_public_port}"
      node_index: "\${index}"
  - rfs: rfs-cloudstack-firewall
    as: kube-api-rule
    dependsOn: [rfs-cloudstack-ipaddress, node-ssh]
    when: "\${cfs.expose_kube_api} == true"
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      cidr_list: "\${cfs.kube_api_allowed_cidr}"
  - rfs: rfs-cloudstack-portforwarding
    as: kube-api
    dependsOn: [rfs-cloudstack-ipaddress, control, node-ssh]
    when: "\${cfs.expose_kube_api} == true"
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.control[0].outputs.instance_id}"
  - rfs: rfs-rancher-join
    dependsOn: [rfs-rancher-cluster, rfs-cloudstack-ipaddress, rfs-cloudstack-egress, control, node, control-ssh, node-ssh, control-ssh-rule, node-ssh-rule]
    inputs:
      cluster_name: "\${cfs.cluster_name}"
      rancher_cluster_id: "\${rfs.rfs-rancher-cluster.outputs.rancher_cluster_id}"
      address: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address}"
      ssh_user: "\${cfs.ssh_user}"
      control_names: "\${rfs.control[*].outputs.instance_name}"
      control_ports: "\${rfs.control-ssh[*].outputs.public_port}"
      control_ids: "\${rfs.control[*].outputs.instance_id}"
      control_private_ips: "\${rfs.control[*].outputs.private_ip}"
      worker_names: "\${rfs.node[*].outputs.instance_name}"
      worker_ports: "\${rfs.node-ssh[*].outputs.public_port}"
      worker_ids: "\${rfs.node[*].outputs.instance_id}"
      worker_private_ips: "\${rfs.node[*].outputs.private_ip}"
outputs:
  kubeconfig:
    value: "\${rfs.rfs-rancher-join.outputs.kubeconfig}"
    sensitive: true
`;
      const res = analyzeCatalogBytes({
        bytes: enc.encode(cloudstackYaml),
        fileName: 'cfs-cloudstack.yaml',
      });
      expect(res.ok).toBe(true);
      expect(res.stats.errorCount).toBe(0);
      expect(res.stats.warningCount).toBe(0);
      expect(res.orderRows).toHaveLength(15);
      expect(res.orderRows.find((r) => r.entry === 'rfs-rancher-join')?.stage).toBe(7);
      expect(res.orderRows.find((r) => r.entry === 'kube-api')?.stage).toBe(7);
    });
  });

  describe('Turn 2: Orders-first view, Transitive Reduction, Label Wrapping & 3-Mode Diagram', () => {
    const CLOUDSTACK_222 = `
apiVersion: platform.stackorbit.com/so/v1
kind: CustomerFacingServiceSpec
metadata:
  name: cfs-cloudstack
  version: 2.2.2
composition:
  - rfs: rfs-cloudstack-sshkeys
    inputs:
      keypair_name: "so-\${service.id}"
      existing_keypair: "\${cfs.ssh_keypair}"
  - rfs: rfs-cloudstack-network
    inputs:
      name: "\${cfs.name}-net"
  - rfs: rfs-cloudstack-ipaddress
    dependsOn: [rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
  - rfs: rfs-cloudstack-egress
    dependsOn: [rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
  - rfs: rfs-rancher-cluster
    inputs:
      cluster_name: "\${cfs.cluster_name}"
  - rfs: rfs-cloudstack-instance
    as: control
    count: "\${cfs.control_plane_count}"
    dependsOn: [rfs-cloudstack-sshkeys, rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      keypair: "\${rfs.rfs-cloudstack-sshkeys.outputs.keypair_name}"
  - rfs: rfs-cloudstack-instance
    as: node
    count: "\${cfs.worker_count}"
    dependsOn: [rfs-cloudstack-sshkeys, rfs-cloudstack-network]
    inputs:
      network_id: "\${rfs.rfs-cloudstack-network.outputs.network_id}"
      keypair: "\${rfs.rfs-cloudstack-sshkeys.outputs.keypair_name}"
  - rfs: rfs-cloudstack-volume
    as: data
    count: "\${cfs.worker_count}"
    dependsOn: [node]
    when: "\${cfs.data_disk} == true"
    inputs:
      virtual_machine_id: "\${rfs.node[\${index}].outputs.instance_id}"
  - rfs: rfs-cloudstack-firewall
    as: control-ssh-rule
    dependsOn: [rfs-cloudstack-ipaddress, rfs-cloudstack-egress, control, node]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
  - rfs: rfs-cloudstack-firewall
    as: node-ssh-rule
    dependsOn: [rfs-cloudstack-ipaddress, control-ssh-rule]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
  - rfs: rfs-cloudstack-portforwarding
    as: control-ssh
    count: "\${cfs.control_plane_count}"
    dependsOn: [rfs-cloudstack-ipaddress, control, node-ssh-rule]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.control[\${index}].outputs.instance_id}"
  - rfs: rfs-cloudstack-portforwarding
    as: node-ssh
    count: "\${cfs.worker_count}"
    dependsOn: [rfs-cloudstack-ipaddress, node, control-ssh]
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.node[\${index}].outputs.instance_id}"
  - rfs: rfs-cloudstack-firewall
    as: kube-api-rule
    dependsOn: [rfs-cloudstack-ipaddress, node-ssh]
    when: "\${cfs.expose_kube_api} == true"
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
  - rfs: rfs-cloudstack-portforwarding
    as: kube-api
    dependsOn: [rfs-cloudstack-ipaddress, control, node-ssh]
    when: "\${cfs.expose_kube_api} == true"
    inputs:
      ip_address_id: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address_id}"
      virtual_machine_id: "\${rfs.control[0].outputs.instance_id}"
  - rfs: rfs-rancher-join
    dependsOn: [rfs-rancher-cluster, rfs-cloudstack-ipaddress, rfs-cloudstack-egress, control, node, control-ssh, node-ssh, control-ssh-rule, node-ssh-rule]
    inputs:
      rancher_cluster_id: "\${rfs.rfs-rancher-cluster.outputs.rancher_cluster_id}"
      address: "\${rfs.rfs-cloudstack-ipaddress.outputs.ip_address}"
      control_names: "\${rfs.control[*].outputs.instance_name}"
      control_ports: "\${rfs.control-ssh[*].outputs.public_port}"
      control_ids: "\${rfs.control[*].outputs.instance_id}"
      control_private_ips: "\${rfs.control[*].outputs.private_ip}"
      worker_names: "\${rfs.node[*].outputs.instance_name}"
      worker_ports: "\${rfs.node-ssh[*].outputs.public_port}"
      worker_ids: "\${rfs.node[*].outputs.instance_id}"
      worker_private_ips: "\${rfs.node[*].outputs.private_ip}"
outputs:
  kubeconfig:
    value: "\${rfs.rfs-rancher-join.outputs.kubeconfig}"
`;

    it('produces exact Stage 1-7 groups and plain-text order copy for cfs-cloudstack 2.2.2', () => {
      const res = analyzeCatalogBytes({
        bytes: enc.encode(CLOUDSTACK_222),
        fileName: 'cfs-cloudstack.yaml',
      });
      expect(res.ok).toBe(true);
      expect(res.stageGroups.map((g) => ({
        title: g.title,
        canStartTogether: g.canStartTogether,
        entries: g.rows.map((r) => r.entry),
      }))).toEqual([
        {
          title: 'Stage 1: created first',
          canStartTogether: true,
          entries: ['rfs-cloudstack-sshkeys', 'rfs-cloudstack-network', 'rfs-rancher-cluster'],
        },
        {
          title: 'Stage 2',
          canStartTogether: true,
          entries: ['rfs-cloudstack-ipaddress', 'rfs-cloudstack-egress', 'control', 'node'],
        },
        {
          title: 'Stage 3',
          canStartTogether: true,
          entries: ['data', 'control-ssh-rule'],
        },
        {
          title: 'Stage 4',
          canStartTogether: false,
          entries: ['node-ssh-rule'],
        },
        {
          title: 'Stage 5',
          canStartTogether: false,
          entries: ['control-ssh'],
        },
        {
          title: 'Stage 6',
          canStartTogether: false,
          entries: ['node-ssh'],
        },
        {
          title: 'Stage 7',
          canStartTogether: true,
          entries: ['kube-api-rule', 'kube-api', 'rfs-rancher-join'],
        },
      ]);

      expect(res.plainOrderText).toBe(
        [
          'Stage 1: rfs-cloudstack-sshkeys, rfs-cloudstack-network, rfs-rancher-cluster',
          'Stage 2: rfs-cloudstack-ipaddress, rfs-cloudstack-egress, control, node',
          'Stage 3: data, control-ssh-rule',
          'Stage 4: node-ssh-rule',
          'Stage 5: control-ssh',
          'Stage 6: node-ssh',
          'Stage 7: kube-api-rule, kube-api, rfs-rancher-join',
        ].join('\n')
      );

      // Every OrderRow stage must match its corresponding Stage label inside the diagram
      const orderDiag = res.mermaidTB!;
      for (const row of res.orderRows) {
        expect(orderDiag).toContain(`${row.nodeId}["Stage ${row.stage}\n`);
      }
    });

    it('computes minimal transitive reduction and renders Order-only mode with zero subgraphs, zero labels, and TB default', () => {
      const res = analyzeCatalogBytes({
        bytes: enc.encode(CLOUDSTACK_222),
        fileName: 'cfs-cloudstack.yaml',
      });

      // Full dependency edges (33) include redundant transitive links; transitive reduction keeps only direct minimal edges (18)
      expect(res.edges.length).toBe(33);
      expect(res.reducedEdges).toHaveLength(18);

      // Verify mathematically that no edge (u -> v) in reducedEdges is reachable via any 2+ step path
      const adj = new Map<string, string[]>();
      for (const e of res.edges) {
        const list = adj.get(e.fromNodeId) ?? [];
        list.push(e.toNodeId);
        adj.set(e.fromNodeId, list);
      }
      const reachable = (start: string, target: string, skipDirect: boolean): boolean => {
        const visited = new Set<string>([start]);
        const queue: string[] = [];
        for (const nxt of adj.get(start) ?? []) {
          if (skipDirect && nxt === target) {
            continue;
          }
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
        while (queue.length > 0) {
          const cur = queue.shift()!;
          if (cur === target) {
            return true;
          }
          for (const nxt of adj.get(cur) ?? []) {
            if (!visited.has(nxt)) {
              visited.add(nxt);
              queue.push(nxt);
            }
          }
        }
        return false;
      };

      for (const re of res.reducedEdges) {
        expect(reachable(re.fromNodeId, re.toNodeId, true)).toBe(false);
      }
      // Every full edge remains reachable through the reduced graph
      const redAdj = new Map<string, string[]>();
      for (const re of res.reducedEdges) {
        const list = redAdj.get(re.fromNodeId) ?? [];
        list.push(re.toNodeId);
        redAdj.set(re.fromNodeId, list);
      }
      const canReachReduced = (start: string, target: string): boolean => {
        const seen = new Set<string>([start]);
        const q = [start];
        while (q.length > 0) {
          const cur = q.shift()!;
          if (cur === target) return true;
          for (const n of redAdj.get(cur) ?? []) {
            if (!seen.has(n)) {
              seen.add(n);
              q.push(n);
            }
          }
        }
        return false;
      };
      for (const fe of res.edges) {
        expect(canReachReduced(fe.fromNodeId, fe.toNodeId)).toBe(true);
      }

      // Sanity check standalone transitive reduction diamond: A->B, B->C, A->C => drops A->C
      const diamondReduced = computeTransitiveReduction([
        { fromNodeId: 'a', fromEntry: 'a', toNodeId: 'b', toEntry: 'b', mappings: [], dependsOnly: true },
        { fromNodeId: 'b', fromEntry: 'b', toNodeId: 'c', toEntry: 'c', mappings: [], dependsOnly: true },
        { fromNodeId: 'a', fromEntry: 'a', toNodeId: 'c', toEntry: 'c', mappings: [], dependsOnly: true },
      ]);
      expect(diamondReduced.map((e) => `${e.fromNodeId}->${e.toNodeId}`)).toEqual(['a->b', 'b->c']);

      // Order-only diagram properties
      const orderTB = res.mermaidTB!;
      expect(orderTB.startsWith('flowchart TB\n')).toBe(true);
      expect(orderTB).not.toContain('subgraph');
      expect(orderTB).not.toContain('Service outputs');
      expect(orderTB).not.toContain('-->|');
      expect(orderTB).not.toContain('-.->');
      const arrowLines = orderTB.split('\n').filter((l) => l.includes(' --> '));
      expect(arrowLines).toHaveLength(18);
      for (let st = 1; st <= 7; st++) {
        expect(orderTB).toContain(`classDef stage${st} `);
      }
    });

    it('wraps names <= 26 chars only after - or . without mid-word breaks and shortens with ... only > 40 chars', () => {
      const shortWrapped = wrapLabelName('rfs-cloudstack-ipaddress');
      expect(shortWrapped).toEqual(['rfs-cloudstack-ipaddress']);
      expect(shortWrapped.every((l) => l.length <= MAX_DIAGRAM_LINE_LENGTH)).toBe(true);
      expect(shortWrapped.join('')).not.toContain('...');

      // 29 chars: wraps onto 2 lines at '-' with NO ellipsis because <= 40 chars
      const portfwd = wrapLabelName('rfs-cloudstack-portforwarding');
      expect(portfwd).toEqual(['rfs-cloudstack-', 'portforwarding']);
      expect(portfwd.every((l) => l.length <= MAX_DIAGRAM_LINE_LENGTH)).toBe(true);
      expect(portfwd.join('')).not.toContain('...');

      // 40 chars exact: no ellipsis
      const forty = 'rfs-alpha-bravo-charlie-delta-echo-foxt'; // 39 chars
      expect(forty.length).toBeLessThanOrEqual(ELLIPSIS_THRESHOLD);
      const wrapped39 = wrapLabelName(forty);
      expect(wrapped39.join('')).toBe(forty);
      expect(wrapped39.every((l) => l.length <= MAX_DIAGRAM_LINE_LENGTH)).toBe(true);

      // > 40 chars: ellipsis applied
      const overForty = 'rfs-very-long-service-name-with-many-segments';
      expect(overForty.length).toBeGreaterThan(ELLIPSIS_THRESHOLD);
      const wrappedOver = wrapLabelName(overForty);
      expect(wrappedOver[wrappedOver.length - 1]).toContain('...');
      expect(wrappedOver.every((l) => l.length <= MAX_DIAGRAM_LINE_LENGTH)).toBe(true);

      // Check buildNodeLabelLines across all entries of vps 1.0.0 and cfs-cloudstack 2.2.2
      const cs = analyzeCatalogBytes({ bytes: enc.encode(CLOUDSTACK_222), fileName: 'cs.yaml' });
      for (const row of cs.orderRows) {
        const lines = buildNodeLabelLines(row);
        expect(lines[0]).toBe(`Stage ${row.stage}`);
        expect(lines.length).toBeGreaterThanOrEqual(2);
        for (const l of lines) {
          expect(l.length).toBeLessThanOrEqual(MAX_DIAGRAM_LINE_LENGTH);
        }
        if (row.entry !== row.part) {
          expect(lines.join(' ')).toContain(row.entry);
          expect(lines.join(' ')).toContain('rfs-cloudstack-');
        }
      }
      const vpsRes = analyzeCatalogBytes({
        bytes: makeZip({ 'spec.yaml': FIXTURE_A_ROOT }),
        fileName: 'vps.zip',
      });
      for (const row of vpsRes.orderRows) {
        const lines = buildNodeLabelLines(row);
        expect(lines[0]).toBe(`Stage ${row.stage}`);
        expect(lines.every((l) => l.length <= MAX_DIAGRAM_LINE_LENGTH)).toBe(true);
      }
    });

    it('renders Data flow mode only after picking Focus on entry, merges arrows, and isolates service outputs', () => {
      const res = analyzeCatalogBytes({
        bytes: enc.encode(CLOUDSTACK_222),
        fileName: 'cfs-cloudstack.yaml',
      });

      // Without chosen entry: asks user to pick one and builds nothing
      const noFocus = buildModeDiagramDefinition({
        mode: 'data-flow',
        direction: 'TB',
        orderRows: res.orderRows,
        edges: res.edges,
        reducedEdges: res.reducedEdges,
        serviceOutputLinks: res.serviceOutputLinks,
        showServiceOutputs: false,
        focusEntry: null,
        darkTheme: false,
      });
      expect(noFocus.needsFocusSelection).toBe(true);
      expect(noFocus.definition).toBeNull();

      // Focusing on 'control': includes control (1) + direct predecessors sshkeys, network (2) + direct successors control-ssh-rule, control-ssh, kube-api, rfs-rancher-join (4) = 7 nodes
      const controlFocus = buildModeDiagramDefinition({
        mode: 'data-flow',
        direction: 'TB',
        orderRows: res.orderRows,
        edges: res.edges,
        reducedEdges: res.reducedEdges,
        serviceOutputLinks: res.serviceOutputLinks,
        showServiceOutputs: false,
        focusEntry: 'control',
        darkTheme: false,
      });
      expect(controlFocus.needsFocusSelection).toBe(false);
      expect(controlFocus.nodeCount).toBe(7);
      const def = controlFocus.definition!;
      expect(def).toContain('rfs-cloudstack-sshkeys');
      expect(def).toContain('rfs-cloudstack-network');
      expect(def).toContain('control');
      expect(def).toContain('control-ssh-rule');
      expect(def).toContain('control-ssh');
      expect(def).toContain('kube-api');
      expect(def).toContain('rfs-rancher-join');

      // Non-neighbors excluded
      expect(def).not.toContain('rfs-cloudstack-ipaddress');
      expect(def).not.toContain('rfs-cloudstack-volume');
      expect(def).not.toContain('node-ssh-rule');
      expect(def).not.toContain('Service outputs');

      // Edge labels present and multiple mappings between control -> rfs-rancher-join merged on a single arrow
      expect(def).toContain('network_id -&gt; network_id');
      expect(def).toContain('keypair_name -&gt; keypair');
      const controlNodeId = res.orderRows.find((r) => r.entry === 'control')!.nodeId;
      const joinNodeId = res.orderRows.find((r) => r.entry === 'rfs-rancher-join')!.nodeId;
      const singleArrowRegex = new RegExp(`  ${controlNodeId} -->\\|"[^"]+"\\| ${joinNodeId}(?:\\n|$)`, 'g');
      expect(def.match(singleArrowRegex)).toHaveLength(1);
      expect(def).toContain('instance_name -&gt;');
      expect(def).toContain('private_ip -&gt;');

      // Show service outputs draws arrow only from the focused entry when that entry feeds service outputs
      const controlWithSvcOut = buildModeDiagramDefinition({
        mode: 'data-flow',
        direction: 'TB',
        orderRows: res.orderRows,
        edges: res.edges,
        reducedEdges: res.reducedEdges,
        serviceOutputLinks: res.serviceOutputLinks,
        showServiceOutputs: true,
        focusEntry: 'control',
        darkTheme: false,
      });
      expect(controlWithSvcOut.definition).not.toContain('Service outputs');

      const joinWithSvcOut = buildModeDiagramDefinition({
        mode: 'data-flow',
        direction: 'TB',
        orderRows: res.orderRows,
        edges: res.edges,
        reducedEdges: res.reducedEdges,
        serviceOutputLinks: res.serviceOutputLinks,
        showServiceOutputs: true,
        focusEntry: 'rfs-rancher-join',
        darkTheme: false,
      });
      expect(joinWithSvcOut.definition).toContain('Service outputs');
      expect(joinWithSvcOut.definition).toContain('kubeconfig');
    });
  });
});

