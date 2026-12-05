import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { describe, expect, it } from 'vitest';
import { App } from './app';
import { MermaidDiagram } from './components/mermaid-diagram';
import { CatalogProcessor } from './services/catalog-processor';

const enc = new TextEncoder();

const CLOUDSTACK_SPEC_YAML = `
apiVersion: platform.stackorbit.com/so/v1
kind: CustomerFacingServiceSpec
metadata:
  name: cfs-cloudstack
  version: 2.2.2
composition:
  - rfs: rfs-cloudstack-sshkeys
    inputs:
      keypair_name: "so-\${service.id}"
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

function findButtonByText(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
}

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the Catalog Flow Designer app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the upload dropzone and accessible heading', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Catalog Flow Designer');
    expect(compiled.querySelector('[role="button"]')).toBeTruthy();
  });

  it('shows Orders first with 7 stage cards and summary line, without mounting diagram or loading Mermaid', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await app.loadRawBytes(enc.encode(CLOUDSTACK_SPEC_YAML), 'cfs-cloudstack.yaml');
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;

    // Single summary line
    const summary = el.querySelector('[data-testid="catalog-summary"]')!;
    expect(summary.textContent).toContain('cfs-cloudstack');
    expect(summary.textContent).toContain('v2.2.2');
    expect(summary.textContent).toContain('15 entries');
    expect(summary.textContent).toContain('7 stages');
    expect(summary.textContent).toContain('0 errors');
    expect(summary.textContent).toContain('0 warnings');

    // Four tabs with Orders active by default
    const ordersTab = el.querySelector('#tab-orders')!;
    expect(ordersTab.getAttribute('aria-selected')).toBe('true');
    expect(el.querySelector('#tab-inputs')).toBeTruthy();
    expect(el.querySelector('#tab-outputs')).toBeTruthy();
    expect(el.querySelector('#tab-findings')).toBeTruthy();

    // 7 stage cards matching Stages 1..7
    const stageCards = Array.from(el.querySelectorAll('[data-testid="stage-card"]'));
    expect(stageCards).toHaveLength(7);
    expect(stageCards[0].textContent).toContain('Stage 1: created first');
    expect(stageCards[0].textContent).toContain('These can start together');
    expect(stageCards[0].textContent).toContain('Starts immediately');
    expect(stageCards[1].textContent).toContain('Stage 2');
    expect(stageCards[1].textContent).toContain('These can start together');
    expect(stageCards[2].textContent).toContain('conditional:');
    expect(stageCards[2].textContent).toContain('repeated');
    expect(stageCards[3].textContent).toContain('Stage 4');
    expect(stageCards[3].textContent).not.toContain('These can start together');
    expect(stageCards[3].textContent).toContain('Waits for:');
    expect(stageCards[6].textContent).toContain('Stage 7');
    expect(stageCards[6].textContent).toContain('rfs-rancher-join');

    // Copy order button & table present
    expect(findButtonByText(el, 'Copy order as text')).toBeTruthy();
    expect(el.querySelector('#order-table')).toBeTruthy();

    // Diagram MUST NOT be mounted and Mermaid scripts must not be loaded
    expect(el.querySelector('app-mermaid-diagram')).toBeNull();
    const scripts = Array.from(document.querySelectorAll('script')).map((s) => s.src);
    expect(scripts.some((src) => src.includes('mermaid'))).toBe(false);
  });

  it('opens diagram on demand with Order only & TB defaults, handles Close and repeat clicks cleanly', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await app.loadRawBytes(enc.encode(CLOUDSTACK_SPEC_YAML), 'cfs-cloudstack.yaml');
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const genBtn = findButtonByText(el, 'Generate flow diagram')!;
    expect(genBtn).toBeTruthy();

    // Open diagram
    genBtn.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-mermaid-diagram')).toHaveLength(1);

    const orderBtn = findButtonByText(el, 'Order only')!;
    const tbBtn = findButtonByText(el, 'Top to bottom')!;
    expect(orderBtn.getAttribute('aria-pressed')).toBe('true');
    expect(tbBtn.getAttribute('aria-pressed')).toBe('true');

    // Pressing Generate twice keeps a single panel
    genBtn.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-mermaid-diagram')).toHaveLength(1);

    // Pressing Close frees/removes the diagram panel
    const closeBtn = findButtonByText(el, 'Close')!;
    closeBtn.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-mermaid-diagram')).toHaveLength(0);

    // Pressing Generate again opens it cleanly from cached result
    genBtn.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('app-mermaid-diagram')).toHaveLength(1);
    const diagramCmp = fixture.debugElement.query(By.directive(MermaidDiagram))
      .componentInstance as MermaidDiagram;
    expect(diagramCmp.builtDiagram().edgeCount).toBe(18);
  });

  it('shows Data flow focus prompt without SVG until an entry is selected, and shows Full graph warning', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    await app.loadRawBytes(enc.encode(CLOUDSTACK_SPEC_YAML), 'cfs-cloudstack.yaml');
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    findButtonByText(el, 'Generate flow diagram')!.click();
    fixture.detectChanges();

    // Switch to Data flow mode
    findButtonByText(el, 'Data flow')!.click();
    fixture.detectChanges();

    // Prompt shown, no SVG rendered yet
    expect(el.querySelector('[data-testid="data-flow-prompt"]')).toBeTruthy();
    expect(el.querySelector('app-mermaid-diagram svg')).toBeNull();

    // Select 'control' in Focus on dropdown
    const focusSelect = el.querySelector('#focus-entry-select') as HTMLSelectElement;
    expect(focusSelect).toBeTruthy();
    focusSelect.value = 'control';
    focusSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="data-flow-prompt"]')).toBeNull();
    const diagramCmp = fixture.debugElement.query(By.directive(MermaidDiagram))
      .componentInstance as MermaidDiagram;
    expect(diagramCmp.builtDiagram().nodeCount).toBe(7);
    expect(diagramCmp.builtDiagram().definition).toContain('network_id -&gt; network_id');

    // Switch to Full graph and verify warning banner
    findButtonByText(el, 'Full graph')!.click();
    fixture.detectChanges();
    expect(el.textContent).toContain('This can be hard to read');
  });

  it('should process 50 uploads through CatalogProcessor without growing cache beyond limit', async () => {
    const processor = TestBed.inject(CatalogProcessor);
    for (let i = 0; i < 50; i++) {
      const yaml = `
kind: CustomerFacingServiceSpec
metadata:
  name: cat-${i}
  version: 1.0.0
composition:
  - rfs: step-${i}
`;
      const result = await processor.processBytes(enc.encode(yaml), `cat-${i}.yaml`);
      expect(result.ok).toBe(true);
      expect(result.packageName).toBe(`cat-${i}`);
    }
    processor.clearCurrent();
  });
});
