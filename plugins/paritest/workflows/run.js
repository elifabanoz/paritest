export const meta = {
  name: 'run',
  description: 'Run paritest specs in parallel isolated browsers (web profiles), judge assertions with an independent oracle, diff the platforms, and render a parity report',
  whenToUse: 'Started by /paritest:qa with args { specs, platforms, baseUrl }. Runs each spec x platform target in its own leased browser.',
  phases: [
    { title: 'Setup', detail: 'save specs, create the run, lease one isolated browser per target' },
    { title: 'Execute', detail: 'one web runner per target, in parallel' },
    { title: 'Verify', detail: 'an independent oracle judges each target from evidence only' },
    { title: 'Parity', detail: 'compare platforms per spec, separate real defects from expected differences' },
    { title: 'Report', detail: 'release leases, finish the run, render md and html reports' },
  ],
}

// args: { specs: string[] (spec file paths or saved ids), platforms?: string[], baseUrl: string, maxParallel?: number }
const A = (name) => `paritest:${name}`
const specs = Array.isArray(args?.specs) ? args.specs : []
const platforms = Array.isArray(args?.platforms) && args.platforms.length ? args.platforms : ['web']
const baseUrl = typeof args?.baseUrl === 'string' ? args.baseUrl : ''
// Each browser holds ~0.3-0.65 GB; cap how many run at once.
const maxParallel = Number.isInteger(args?.maxParallel) && args.maxParallel > 0 ? args.maxParallel : 4

if (!specs.length || !baseUrl) {
  return { error: 'args must be { specs: [paths or ids], baseUrl: "http://localhost:8081", platforms?: ["web", "web:iphone-webkit", "web:pixel-chrome"] }' }
}
const unsupported = platforms.filter((p) => !/^web(:[a-z0-9-]+)?$/.test(p))
if (unsupported.length) {
  return { error: `only web platforms are supported in v0.1; not: ${unsupported.join(', ')}` }
}

const setupSchema = {
  type: 'object',
  required: ['runId', 'leases'],
  properties: {
    runId: { type: 'string' },
    leases: {
      type: 'array',
      items: {
        type: 'object',
        required: ['leaseId', 'specId', 'platform'],
        properties: { leaseId: { type: 'string' }, specId: { type: 'string' }, platform: { type: 'string' } },
      },
    },
    skipped: { type: 'array', items: { type: 'string' } },
    error: { type: 'string' },
  },
}
const runnerSchema = {
  type: 'object',
  required: ['status', 'stepsRecorded'],
  properties: {
    status: { enum: ['completed', 'blocked', 'error'] },
    stepsRecorded: { type: 'integer' },
    blockers: { type: 'array', items: { type: 'string' } },
  },
}
const oracleSchema = {
  type: 'object',
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: { type: 'object', required: ['assertionId', 'verdict'], properties: { assertionId: { type: 'string' }, verdict: { enum: ['pass', 'fail', 'inconclusive'] }, confidence: { type: 'number' } } },
    },
  },
}
const parityItem = { type: 'object', required: ['diffId', 'key'], properties: { diffId: { type: 'string' }, key: { type: 'string' }, note: { type: 'string' } } }
const paritySchema = {
  type: 'object',
  required: ['realDiffs', 'expectedDiffs'],
  properties: { realDiffs: { type: 'array', items: parityItem }, expectedDiffs: { type: 'array', items: parityItem } },
}
const reportSchema = {
  type: 'object',
  required: ['reportPath', 'summary'],
  properties: {
    reportPath: { type: 'string' },
    summary: { type: 'array', items: { type: 'string' } },
    error: { type: 'string' },
  },
}

/** Runs fn over items with at most `limit` in flight (no barrier between items). */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

// 1) SETUP
phase('Setup')
const setup = await agent(
  `Setup task. Specs: ${JSON.stringify(specs)}. Platforms: ${JSON.stringify(platforms)}. Mode: agentic. ` +
    'Save the specs, create the run, lease one device per target. ' +
    'Return { runId, leases: [{ leaseId, specId, platform }], skipped: ["specId@platform", ...] } or { error }.',
  { agentType: A('coordinator'), label: 'setup', phase: 'Setup', schema: setupSchema },
)
if (!setup || setup.error || !setup.runId) {
  return { error: setup?.error ?? 'setup agent did not return a run', runId: setup?.runId ?? null }
}
log(`run ${setup.runId}: ${setup.leases.length} target(s), up to ${maxParallel} at once`)
if (setup.skipped?.length) log(`skipped (spec does not declare the platform): ${setup.skipped.join(', ')}`)

let runners = []
let executeError = null
try {
  // 2) EXECUTE: every target has its own isolated browser, so targets run in parallel.
  phase('Execute')
  runners = await mapLimit(setup.leases, maxParallel, async (lease) => {
    const result = await agent(
      `runId=${setup.runId} specId=${lease.specId} platform=${lease.platform} leaseId=${lease.leaseId} baseUrl=${baseUrl}. ` +
        'Execute the spec through driver_call and record everything in qa-core.',
      { agentType: A('runners:web'), label: `${lease.platform}:${lease.specId}`, phase: 'Execute', schema: runnerSchema },
    )
    const runner = { specId: lease.specId, platform: lease.platform, ...(result ?? { status: 'error', stepsRecorded: 0, blockers: ['runner agent did not return'] }) }
    // VERIFY right after this target's runner, without waiting for the other targets.
    // The oracle gets ids only: never the runner's result or blockers.
    const judged = await agent(
      `runId=${setup.runId} specId=${lease.specId} platform=${lease.platform}. Judge every assertion of the spec on this platform strictly from the recorded evidence and record each verdict with verdict_set.`,
      { agentType: A('oracle'), label: `verify ${lease.platform}:${lease.specId}`, phase: 'Verify', schema: oracleSchema },
    )
    return { ...runner, verdicts: judged?.verdicts ?? null }
  })
} catch (err) {
  // Keep going: the report and the lease release below must still happen.
  executeError = String(err)
  log(`execute failed: ${executeError}`)
}

// 4) PARITY: per spec that ran on two or more platforms; needs all of that spec's targets.
const parity = []
const specsByPlatformCount = new Map()
for (const l of setup.leases) specsByPlatformCount.set(l.specId, (specsByPlatformCount.get(l.specId) ?? 0) + 1)
const paritySpecs = [...specsByPlatformCount.entries()].filter(([, n]) => n > 1).map(([id]) => id)
if (paritySpecs.length && !executeError) {
  phase('Parity')
  const results = await parallel(paritySpecs.map((specId) => () =>
    agent(
      `runId=${setup.runId} specId=${specId}. Compute the parity diff, separate real defects from expected platform differences using the evidence, and annotate each real diff.`,
      { agentType: A('parity-analyst'), label: `parity ${specId}`, phase: 'Parity', schema: paritySchema },
    ).then((r) => ({ specId, ...(r ?? { error: 'parity analyst did not return' }) })),
  ))
  parity.push(...results.filter(Boolean))
}

// 5) REPORT: always runs, also after failures, so no browser is left behind.
phase('Report')
const report = await agent(
  `Finish task. runId=${setup.runId}. Lease ids to release: ${JSON.stringify(setup.leases.map((l) => l.leaseId))}. ` +
    'Release them, finish the run, render the md report and then the html report. Return { reportPath (the html report), summary } or { error }.',
  { agentType: A('coordinator'), label: 'report', phase: 'Report', schema: reportSchema },
)
if (report?.reportPath) log(`report: ${report.reportPath}`)
return {
  runId: setup.runId,
  reportPath: report?.reportPath ?? null,
  summary: report?.summary ?? [],
  runners,
  parity,
  error: executeError ?? report?.error ?? null,
}
