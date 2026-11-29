export const meta = {
  name: 'run',
  description: 'Run paritest specs in parallel isolated browsers (web profiles), record every step with evidence, and render a report',
  whenToUse: 'Started by /paritest:qa with args { specs, platforms, baseUrl }. Runs each spec x platform target in its own leased browser.',
  phases: [
    { title: 'Setup', detail: 'save specs, create the run, lease one isolated browser per target' },
    { title: 'Execute', detail: 'one web runner per target, in parallel' },
    { title: 'Report', detail: 'release leases, finish the run, render the report' },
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
    return { specId: lease.specId, platform: lease.platform, ...(result ?? { status: 'error', stepsRecorded: 0, blockers: ['runner agent did not return'] }) }
  })
} catch (err) {
  // Keep going: the report and the lease release below must still happen.
  executeError = String(err)
  log(`execute failed: ${executeError}`)
}

// 3) REPORT: always runs, also after failures, so no browser is left behind.
phase('Report')
const report = await agent(
  `Finish task. runId=${setup.runId}. Lease ids to release: ${JSON.stringify(setup.leases.map((l) => l.leaseId))}. ` +
    'Release them, finish the run, render the md report. Return { reportPath, summary } or { error }.',
  { agentType: A('coordinator'), label: 'report', phase: 'Report', schema: reportSchema },
)
if (report?.reportPath) log(`report: ${report.reportPath}`)
return {
  runId: setup.runId,
  reportPath: report?.reportPath ?? null,
  summary: report?.summary ?? [],
  runners,
  error: executeError ?? report?.error ?? null,
}
