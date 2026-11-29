export const meta = {
  name: 'regress',
  description: 'Cheap, LLM-free regression: run the exported paritest replays on web profiles and Android, and bring in an LLM only to triage what broke',
  whenToUse: 'Started by /paritest:qa regress (or in CI) with args { specs, platforms, baseUrl, appIds, deviceIds }. Needs replays exported by an earlier agentic run.',
  phases: [
    { title: 'Setup', detail: 'create a replay run for the specs and platforms' },
    { title: 'Replay', detail: 'qa-core runs Playwright / Maestro replays; failures get one retry; fail-then-pass is flaky' },
    { title: 'Triage', detail: 'only for failed or flaky targets' },
    { title: 'Report', detail: 'finish the run, render md and html reports' },
  ],
}

// args: { specs: string[] (saved spec ids), platforms?: string[], baseUrl?: string, deviceIds?: { android?: string } }
const A = (name) => `paritest:${name}`
const specs = Array.isArray(args?.specs) ? args.specs : []
const platforms = Array.isArray(args?.platforms) && args.platforms.length ? args.platforms : ['web']
const baseUrl = typeof args?.baseUrl === 'string' ? args.baseUrl : ''
const androidDevice = typeof args?.deviceIds?.android === 'string' ? args.deviceIds.android : ''
if (!specs.length) {
  return { error: 'args must be { specs: [saved spec ids], platforms?: [...], baseUrl?: "http://localhost:8081", deviceIds?: { android: "emulator-5554" } }' }
}
const unsupported = platforms.filter((p) => !/^web(:[a-z0-9-]+)?$/.test(p) && p !== 'android')
if (unsupported.length) return { error: `regress supports web profiles and android; not: ${unsupported.join(', ')}` }

const replaySchema = {
  type: 'object',
  required: ['targets'],
  properties: {
    targets: {
      type: 'array',
      items: {
        type: 'object',
        required: ['specId', 'outcome'],
        properties: {
          specId: { type: 'string' }, outcome: { enum: ['passed', 'failed'] }, flaky: { type: 'boolean' },
          attempts: { type: 'integer' }, failedStep: { type: ['string', 'null'] }, error: { type: ['string', 'null'] },
        },
      },
    },
    error: { type: 'string' },
  },
}

phase('Setup')
const setup = await agent(
  `Regress setup task. Create a run with run_create: specIds ${JSON.stringify(specs)}, platforms ${JSON.stringify(platforms)}, mode "replay". ` +
    'Do not lease devices. Return { runId, leases: [], skipped: [...] } or { error }.',
  { agentType: A('coordinator'), label: 'setup', phase: 'Setup', schema: { type: 'object', required: ['runId'], properties: { runId: { type: 'string' }, leases: { type: 'array' }, skipped: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } } } },
)
if (!setup?.runId) return { error: setup?.error ?? 'setup agent did not return a run' }
const runId = setup.runId

// REPLAY: one coordinator call per platform; qa-core does the actual work without an LLM.
phase('Replay')
const replays = (await parallel(platforms.map((platform) => () =>
  agent(
    `Replay task. Call replay_run with { runId: "${runId}", platform: "${platform}"` +
      (platform === 'android' ? (androidDevice ? `, deviceId: "${androidDevice}"` : '') : baseUrl ? `, baseUrl: "${baseUrl}"` : '') +
      ' } and return its targets exactly, or { targets: [], error } if it failed' +
      (platform === 'android' && !androidDevice ? ' (if no deviceId was given, pick the first available android device from device_list)' : '') + '.',
    { agentType: A('coordinator'), label: `replay ${platform}`, phase: 'Replay', schema: replaySchema },
  ).then((r) => ({ platform, targets: r?.targets ?? [], error: r?.error ?? (r ? null : 'replay agent did not return') })),
))).filter(Boolean)

const broken = replays.flatMap((r) => r.targets.filter((t) => t.outcome === 'failed' || t.flaky).map((t) => ({ ...t, platform: r.platform })))
const passed = replays.reduce((n, r) => n + r.targets.filter((t) => t.outcome === 'passed' && !t.flaky).length, 0)
log(`replays: ${passed} passed, ${broken.filter((b) => b.flaky).length} flaky, ${broken.filter((b) => !b.flaky).length} failed`)

// TRIAGE: the only LLM work, and only for what broke. One agent per spec.
const triage = []
if (broken.length) {
  phase('Triage')
  const bySpec = new Map()
  for (const b of broken) bySpec.set(b.specId, [...(bySpec.get(b.specId) ?? []), b])
  const results = await pipeline([...bySpec.entries()], ([specId, items]) =>
    agent(
      `runId=${runId} specId=${specId}. Triage these replay outcomes and record one finding per distinct problem: ${JSON.stringify(items)}`,
      { agentType: A('triage'), label: `triage ${specId}`, phase: 'Triage', schema: { type: 'object', required: ['findings'], properties: { findings: { type: 'array' } } } },
    ).then((r) => ({ specId, findings: r?.findings ?? [] })),
  )
  triage.push(...results.filter(Boolean))
}

phase('Report')
const report = await agent(
  `Finish task. runId=${runId}. Lease ids to release: []. Finish the run, render the md report and then the html report. Return { reportPath (the html report), summary } or { error }.`,
  { agentType: A('coordinator'), label: 'report', phase: 'Report', schema: { type: 'object', required: ['reportPath', 'summary'], properties: { reportPath: { type: 'string' }, summary: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } } } },
)
return {
  runId,
  reportPath: report?.reportPath ?? null,
  summary: report?.summary ?? [],
  replays,
  triage,
  llmAgents: { triage: triage.length },
  error: replays.find((r) => r.error)?.error ?? report?.error ?? null,
}
