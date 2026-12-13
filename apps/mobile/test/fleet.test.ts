import { createRenderer, nextTick } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRemoteFleet } from '../src/composables/use-remote-fleet';
import { credentials } from '../src/credentials';
import type { Job, Runtime } from '../src/client';
import { credentialKey } from '../src/composables/use-remote-control';
type RenderNode = { parent?: RenderNode };
const renderer = createRenderer<RenderNode, RenderNode>({ insert: (node, parent) => { node.parent = parent; }, remove: node => { delete node.parent; }, createElement: () => ({}), createText: () => ({}), createComment: () => ({}), setText: () => {}, setElementText: () => {}, parentNode: node => node.parent ?? null, nextSibling: () => null, patchProp: () => {} });
let storage: Map<string, string>, tokens: Map<string, string>, requests: { address: string; path: string; body: Record<string, unknown> }[], mounted: { unmount: () => void }[];
let running: Map<string, Job>, online: boolean, sequence: number, runtimes: Runtime[];
function mountFleet() {
  let fleet!: ReturnType<typeof useRemoteFleet>;
  const app = renderer.createApp({ setup() { fleet = useRemoteFleet(); return () => null; } });
  app.mount({}); const instance = { fleet, unmount: () => app.unmount() }; mounted.push(instance); return instance;
}
beforeEach(() => {
  vi.useFakeTimers(); storage = new Map(); tokens = new Map(); requests = []; mounted = []; running = new Map(); online = true; sequence = 0;
  runtimes = [{ language: 'go', status: 'active', default_entrypoint: 'main.go' }, { language: 'python', status: 'active' }, { language: 'new-runtime', status: 'active' }];
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  vi.spyOn(credentials, 'get').mockImplementation(async ({ key }) => ({ value: tokens.get(key) ?? null }));
  vi.spyOn(credentials, 'set').mockImplementation(async ({ key, value }) => { tokens.set(key, value); });
  vi.spyOn(credentials, 'remove').mockImplementation(async ({ key }) => { tokens.delete(key); });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input), body = init.body ? JSON.parse(String(init.body)) : {};
    requests.push({ address: url.origin, path: url.pathname, body });
    if (!online) throw new Error('offline');
    if ((init.headers as Record<string, string>).Authorization !== `Bearer ${url.hostname}-token`) return new Response(JSON.stringify({ message: 'bad token' }), { status: 401 });
    if (url.pathname === '/v1/runtimes') return Response.json({ runtimes });
    if (url.pathname === '/v1/run') { const job = { jobId: `${url.hostname}-${++sequence}`, status: 'JOB_STATUS_RUNNING', language: body.language }; running.set(job.jobId, job); return Response.json(job, { status: 202 }); }
    const id = url.pathname.split('/')[3]; const job = running.get(id);
    if (!job) return Response.json({ message: 'not found' }, { status: 404 });
    if (url.pathname.endsWith('/cancel')) { running.set(id, { ...job, status: 'JOB_STATUS_CANCELED', stdout: 'stopped' }); return Response.json({ jobId: id, status: 'JOB_STATUS_CANCELED' }); }
    return Response.json(job);
  }));
});
afterEach(() => { for (const app of mounted) app.unmount(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const connect = (fleet: ReturnType<typeof useRemoteFleet>, computer: string) => fleet.connectDevice({ address: computer, name: computer, token: `${computer}-token` });
it('rechecks saved LAN addresses before reading credentials or reconnecting', async () => {
  const address = 'http://10.0.0.8:18082';
  storage.set('sandkasten.devices', JSON.stringify([
    { address, name: 'LAN' },
    { address: 'http://10.0.0.8.example:18082', name: 'domain' },
    { address: 'http://012.0.0.8:18082', name: 'octal' },
  ]));
  tokens.set(credentialKey(address), '10.0.0.8-token');
  const { fleet } = mountFleet();
  await vi.advanceTimersByTimeAsync(0);
  expect(fleet.hosts.value.map(host => host.address)).toEqual([address]);
  expect(fleet.hosts.value[0].control.connectionStatus.value).toBe('connected');
  expect(credentials.get).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([{ address, path: '/v1/runtimes', body: {} }]);
});
it('keeps multi-device code drafts, submissions, output and stopping independent', async () => {
  const { fleet } = mountFleet(); const first = (await connect(fleet, 'first'))!, second = (await connect(fleet, 'second'))!;
  const project = fleet.projects.value[0];
  const left = fleet.openPanel(first, project)!, right = fleet.openPanel(second, project)!;
  left.project.source = 'left source'; right.project.source = 'right source';
  const job1 = (await first.control.submit(left.project))!, job2 = (await second.control.submit(right.project))!;
  left.selectedJobId.value = job1.jobId; right.selectedJobId.value = job2.jobId;
  await first.control.cancel(job1.jobId);
  expect(first.control.jobs.value[0].status).toBe('JOB_STATUS_CANCELED'); expect(second.control.jobs.value[0].status).toBe('JOB_STATUS_RUNNING');
  expect(requests.filter(r => r.path === '/v1/run').map(r => [r.address, r.body.source])).toEqual([['https://first:8080', 'left source'], ['https://second:8080', 'right source']]);
  expect(project.source).not.toBe('left source'); expect(right.project.source).toBe('right source');
  expect(JSON.stringify([...storage.values()])).not.toContain('first-token');
});
it('closing a workbench does not cancel its remote job', async () => {
  const { fleet } = mountFleet(); const host = (await connect(fleet, 'first'))!;
  const panel = fleet.openPanel(host, fleet.projects.value[0])!;
  const job = (await host.control.submit(panel.project))!;
  fleet.closePanel(panel); await vi.advanceTimersByTimeAsync(1000);
  expect(fleet.panels.value).toHaveLength(0); expect(running.get(job.jobId)?.status).toBe('JOB_STATUS_RUNNING');
  expect(requests.some(r => r.path.endsWith('/cancel'))).toBe(false);
});
it('saves source projects explicitly and restores devices, panels, selected jobs and final output after restart', async () => {
  const first = mountFleet(); const host = (await connect(first.fleet, 'first'))!;
  const panel = first.fleet.openPanel(host, first.fleet.projects.value[0])!;
  panel.project.source = 'saved code'; first.fleet.saveProject(panel.project);
  const job = (await host.control.submit(panel.project))!; panel.selectedJobId.value = job.jobId; await nextTick();
  first.unmount(); running.set(job.jobId, { ...job, status: 'JOB_STATUS_SUCCEEDED', stdout: 'completed while closed' });
  const second = mountFleet(); await second.fleet.connectSaved({ address: host.address, name: host.name });
  expect(second.fleet.hosts.value).toHaveLength(1); expect(second.fleet.panels.value).toHaveLength(1);
  expect(second.fleet.panels.value[0].project.source).toBe('saved code'); expect(second.fleet.panels.value[0].selectedJobId.value).toBe(job.jobId);
  expect(second.fleet.hosts.value[0].control.jobs.value[0].stdout).toBe('completed while closed');
});
it('restores an offline workbench and reconnects automatically to recover its selected output', async () => {
  const first = mountFleet();
  const host = (await connect(first.fleet, 'first'))!;
  const panel = first.fleet.openPanel(host, first.fleet.projects.value[0])!;
  const job = (await host.control.submit(panel.project))!;
  panel.selectedJobId.value = job.jobId;
  running.set(job.jobId, { ...job, status: 'JOB_STATUS_SUCCEEDED', outputReady: true, stdout: 'saved computer output' });
  await host.control.refresh();
  await nextTick();
  first.unmount();

  online = false;
  const requestsBeforeRestart = requests.length;
  const { fleet } = mountFleet();
  await vi.advanceTimersByTimeAsync(0);

  const [restoredPanel] = fleet.panels.value;
  const [restoredHost] = fleet.hosts.value;
  expect(restoredPanel).toMatchObject({ hostAddress: host.address, project: { id: panel.project.id } });
  expect(restoredPanel.selectedJobId.value).toBe(job.jobId);
  expect(restoredHost.control.jobs.value[0]).toMatchObject({ jobId: job.jobId, status: 'JOB_STATUS_SUCCEEDED' });
  expect(restoredHost.control.jobs.value[0].stdout).toBeUndefined();
  expect(restoredHost.control.runtimes.value).toEqual([]);

  const recoveryPaths = () => requests.slice(requestsBeforeRestart).map(({ path }) => path);
  await vi.advanceTimersByTimeAsync(999);
  expect(recoveryPaths()).toEqual(['/v1/runtimes']);
  await vi.advanceTimersByTimeAsync(1);
  expect(recoveryPaths()).toEqual(['/v1/runtimes', '/v1/runtimes']);

  online = true;
  await vi.advanceTimersByTimeAsync(1999);
  expect(recoveryPaths()).toEqual(['/v1/runtimes', '/v1/runtimes']);
  await vi.advanceTimersByTimeAsync(1);

  expect(recoveryPaths()).toEqual(['/v1/runtimes', '/v1/runtimes', '/v1/runtimes', '/v1/jobs/' + job.jobId]);
  expect(fleet.panels.value).toEqual([restoredPanel]);
  expect(restoredPanel.selectedJobId.value).toBe(job.jobId);
  expect(restoredHost.control.connectionStatus.value).toBe('connected');
  expect(restoredHost.control.runtimes.value.map(({ language }) => language)).toContain('new-runtime');
  expect(restoredHost.control.jobs.value[0]).toMatchObject({ jobId: job.jobId, stdout: 'saved computer output' });
});
it('rechecks the catalog on manual refresh for an idle device and recovers after an outage', async () => {
  const { fleet } = mountFleet();
  const host = (await connect(fleet, 'first'))!;
  expect(host.control.connectionStatus.value).toBe('connected');
  expect(host.control.jobs.value).toEqual([]);

  online = false;
  await fleet.refreshHosts();
  expect(host.control.connectionStatus.value).toBe('disconnected');
  expect(requests.map(({ path }) => path)).toEqual(['/v1/runtimes', '/v1/runtimes']);

  online = true;
  runtimes = [{ language: 'ruby', status: 'active' }];
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.control.connectionStatus.value).toBe('connected');
  expect(host.control.runtimes.value).toEqual(runtimes);
  expect(requests.map(({ path }) => path)).toEqual(['/v1/runtimes', '/v1/runtimes', '/v1/runtimes']);
});
it('refreshes the catalog and known output without resubmitting a running job', async () => {
  const { fleet } = mountFleet();
  const host = (await connect(fleet, 'first'))!;
  const job = (await host.control.submit(fleet.projects.value[0]))!;
  runtimes = [{ language: 'ruby', status: 'active' }];
  running.set(job.jobId, { ...job, status: 'JOB_STATUS_SUCCEEDED', stdout: 'finished remotely', outputReady: true });

  await fleet.refreshHosts();

  expect(host.control.runtimes.value).toEqual(runtimes);
  expect(host.control.jobs.value).toHaveLength(1);
  expect(host.control.jobs.value[0]).toMatchObject({ jobId: job.jobId, status: 'JOB_STATUS_SUCCEEDED', stdout: 'finished remotely' });
  expect(requests.map(({ path }) => path)).toEqual(['/v1/runtimes', '/v1/run', '/v1/runtimes', '/v1/jobs/' + job.jobId]);
});
it('forgets one device credentials and panel metadata without touching another', async () => {
  const { fleet } = mountFleet(); const first = (await connect(fleet, 'first'))!, second = (await connect(fleet, 'second'))!;
  fleet.openPanel(first, fleet.projects.value[0]); fleet.openPanel(second, fleet.projects.value[0]);
  await fleet.forgetHost(first);
  expect(fleet.hosts.value.map(h => h.name)).toEqual(['second']); expect(fleet.panels.value).toHaveLength(1);
  expect(tokens.has(credentialKey(first.address))).toBe(false); expect(tokens.has(credentialKey(second.address))).toBe(true);
  expect(storage.get('sandkasten.panels')).not.toContain(first.address);
});
it('restores workbenches before a slow connection and preserves the user selection when it finishes', async () => {
  const first = mountFleet();
  const host = (await connect(first.fleet, 'first'))!;
  const panel = first.fleet.openPanel(host, first.fleet.projects.value[0])!;
  panel.selectedJobId.value = 'saved-selection';
  await nextTick();
  first.unmount();

  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { fleet } = mountFleet();
  expect(fleet.panels.value).toHaveLength(1);
  const restoredPanel = fleet.panels.value[0];
  expect(restoredPanel.selectedJobId.value).toBe('saved-selection');
  restoredPanel.selectedJobId.value = 'new-selection';
  const connection = fleet.connectSaved(host);
  await vi.advanceTimersByTimeAsync(0);
  expect(fleet.hosts.value[0].control.connectionStatus.value).toBe('connecting');
  finish(Response.json({ runtimes: [{ language: 'go', status: 'active' }] }));
  await connection;
  expect(fleet.panels.value).toEqual([restoredPanel]);
  expect(restoredPanel.selectedJobId.value).toBe('new-selection');
  expect(JSON.parse(storage.get('sandkasten.panels')!)[0].selectedJobId).toBe('new-selection');
});
it('offers the runtime catalog provided by the computer without a fixed language list', async () => {
  const { fleet } = mountFleet(); const host = (await connect(fleet, 'first'))!;
  expect(host.control.runtimes.value.map(r => r.language)).toContain('new-runtime');
  const project = fleet.addProject('new-runtime'); project.source = 'runtime source';
  expect(await host.control.submit(project)).toMatchObject({ language: 'new-runtime' });
});
it('does not resurrect a device after it is forgotten during a held connection response', async () => {
  const { fleet } = mountFleet(); let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => finish = resolve));
  const connection = connect(fleet, 'first'); const host = fleet.hosts.value[0];
  await fleet.forgetHost(host); finish(Response.json({ runtimes: [{ language: 'go' }] })); await connection;
  expect(fleet.hosts.value).toEqual([]); expect(tokens.has(credentialKey(host.address))).toBe(false);
});
it('does not let a closed workbench late submission replace a reopened workbench selection', async () => {
  const { fleet } = mountFleet(); const host = (await connect(fleet, 'first'))!;
  const project = fleet.projects.value[0], old = fleet.openPanel(host, project)!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => finish = resolve));
  const submission = host.control.submit(old.project).then(job => { if (job) old.selectedJobId.value = job.jobId; });
  fleet.closePanel(old); const reopened = fleet.openPanel(host, project)!;
  finish(Response.json({ jobId: 'late-old-job', status: 'JOB_STATUS_SUCCEEDED' }, { status: 202 })); await submission; await nextTick();
  expect(reopened.selectedJobId.value).toBe('');
  expect(JSON.parse(storage.get('sandkasten.panels')!)[0].selectedJobId).toBe('');
});

it('acknowledges token replacement only after validating and committing the new credential', async () => {
  const { fleet } = mountFleet();
  const host = (await connect(fleet, 'first'))!;
  const key = credentialKey(host.address);
  tokens.set(key, 'expired');
  await fleet.refreshHosts();
  expect(host.control.connectionStatus.value).toBe('needs_token');
  expect(await fleet.connectDevice({ address: host.address, name: host.name, token: 'bad' })).toBeNull();
  expect(tokens.get(key)).toBe('expired');
  let finishSave!: () => void;
  const save = new Promise<void>(resolve => { finishSave = resolve; });
  vi.mocked(credentials.set).mockImplementationOnce(async ({ key, value }) => { await save; tokens.set(key, value); });
  const replacement = connect(fleet, 'first');
  await vi.advanceTimersByTimeAsync(0);
  expect(host.control.busy.value).toBe(true);
  expect(host.control.connectionStatus.value).toBe('connecting');
  expect(tokens.get(key)).toBe('expired');
  finishSave();
  expect(await replacement).toBe(host);
  expect(tokens.get(key)).toBe('first-token');
  expect(host.control.connectionStatus.value).toBe('connected');
});

it('keeps device removal retryable until both credentials and the history key are gone', async () => {
  const { fleet } = mountFleet();
  const host = (await connect(fleet, 'first'))!;
  const history = 'sandkasten.jobs:' + host.address;
  const panel = fleet.openPanel(host, fleet.projects.value[0])!;
  await host.control.submit(panel.project);
  vi.mocked(credentials.remove).mockRejectedValueOnce(new Error('keystore busy'));
  expect(await fleet.forgetHost(host)).toBe(false);
  expect(fleet.error.value).toContain('重试');
  expect(storage.has(history)).toBe(true);
  let finishRemoval!: () => void;
  const remove = new Promise<void>(resolve => { finishRemoval = resolve; });
  vi.mocked(credentials.remove).mockImplementationOnce(async ({ key }) => { await remove; tokens.delete(key); });
  const removal = fleet.forgetHost(host);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fleet.hosts.value).toContain(host);
  expect(fleet.panels.value).toContain(panel);
  finishRemoval();
  expect(await removal).toBe(true);
  expect(fleet.hosts.value).toEqual([]);
  expect(fleet.panels.value).toEqual([]);
  expect(tokens.has(credentialKey(host.address))).toBe(false);
  expect(storage.has(history)).toBe(false);
  expect(storage.get('sandkasten.devices')).toBe('[]');
  expect(requests.some(request => request.path.endsWith('/cancel'))).toBe(false);
});
