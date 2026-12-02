export const meta = {
  name: 'run',
  description: 'Run paritest specs in parallel isolated browsers (web profiles), judge assertions with an independent oracle, diff the platforms, and render a parity report',
  whenToUse: 'Started by /paritest:qa with args { specs, platforms, baseUrl }. Runs each spec x platform target in its own leased browser.',
  phases: [
    { title: 'Plan', detail: 'only without specs: the planner writes specs from the feature description' },
    { title: 'Setup', detail: 'save specs, create the run, lease one isolated browser per target' },
    { title: 'Execute', detail: 'one web runner per target, in parallel' },
    { title: 'Verify', detail: 'an independent oracle judges each target from evidence only' },
    { title: 'Parity', detail: 'compare platforms per spec, separate real defects from expected differences' },
    { title: 'Triage', detail: 'classify failed verdicts, blocked targets and real diffs; record findings' },
    { title: 'Report', detail: 'export LLM-free replays, release leases, finish the run, render md and html reports' },
  ],
}

// args: { specs?: string[] (spec file paths or saved ids), feature?: string (when there are no specs),
//         platforms?: string[], baseUrl?: string,
//         appIds?: { android?: string }, maxParallel?: number }
const A = (name) => `paritest:${name}`
let specs = Array.isArray(args?.specs) ? args.specs : []
const feature = typeof args?.feature === 'string' ? args.feature.trim() : ''
const platforms = Array.isArray(args?.platforms) && args.platforms.length ? args.platforms : ['web']
const baseUrl = typeof args?.baseUrl === 'string' ? args.baseUrl : ''
const androidApp = typeof args?.appIds?.android === 'string' ? args.appIds.android : ''
const base = (p) => p.split(':')[0]
const hasWeb = platforms.some((p) => base(p) === 'web')
const hasAndroid = platforms.some((p) => base(p) === 'android')
// Each browser holds ~0.3-0.65 GB. args.maxParallel wins; otherwise qa-core's run_create picks 6 or 4
// from the free memory (it can read it; this script cannot), and the choice is logged after setup.
const maxParallelArg = Number.isInteger(args?.maxParallel) && args.maxParallel > 0 ? args.maxParallel : null

if ((!specs.length && !feature) || (hasWeb && !baseUrl) || (hasAndroid && !androidApp)) {
  return { error: 'args must be { specs: [paths or ids] or feature: "what to test", platforms?: ["web", "web:iphone-webkit", "web:pixel-chrome", "android"], baseUrl: "http://localhost:8081" (for web), appIds: { android: "com.example.app" } (for android) }' }
}
const unsupported = platforms.filter((p) => !/^web(:[a-z0-9-]+)?$/.test(p) && p !== 'android')
if (unsupported.length) {
  return { error: `supported platforms are web profiles and android; not: ${unsupported.join(', ')} (iOS is imported from CI)` }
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
    // run_create's choice of how many targets run at once, from the machine's free memory.
    parallel: { type: 'object', properties: { max: { type: 'integer' }, freeMemoryGb: { type: 'number' }, reason: { type: 'string' } } },
    // Targets whose lease failed twice (e.g. a browser download timed out); the rest of the run goes on.
    unavailable: {
      type: 'array',
      items: { type: 'object', required: ['specId', 'platform', 'reason'], properties: { specId: { type: 'string' }, platform: { type: 'string' }, reason: { type: 'string' } } },
    },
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

// 0) PLAN: no specs given, so the planner writes them from the feature description.
if (!specs.length) {
  phase('Plan')
  const plan = await agent(
    `Write paritest specs for this feature and save them: ${feature}. Platforms: ${JSON.stringify(platforms)}.` +
      (baseUrl ? ` The web app runs at ${baseUrl}.` : '') + ' Look for testIDs in the project source before writing targets.',
    { agentType: A('planner'), label: 'plan', phase: 'Plan', schema: { type: 'object', required: ['specIds'], properties: { specIds: { type: 'array', items: { type: 'string' } }, unresolvedTargets: { type: 'array', items: { type: 'string' } } } } },
  )
  if (!plan?.specIds?.length) return { error: 'the planner did not produce a spec' }
  if (plan.unresolvedTargets?.length) log(`planner could not find in code: ${plan.unresolvedTargets.join('; ')}`)
  specs = plan.specIds
}

// 1) SETUP
phase('Setup')
const setup = await agent(
  `Setup task. Specs: ${JSON.stringify(specs)}. Platforms: ${JSON.stringify(platforms)}. Mode: agentic. ` +
    'Save the specs and create the run. Then lease: for each web target (spec x web profile) its own lease; for android, ONE lease ' +
    '(qa-core picks a free attached device) and list that same leaseId for every android target. ' +
    'If a lease fails, try it once more; if it fails again, list its targets under unavailable with the error message and go on with the others. ' +
    'Return { runId, parallel (the parallel object run_create returned, unchanged), leases: [{ leaseId, specId, platform }], skipped: ["specId@platform", ...], unavailable: [{ specId, platform, reason }] } or { error }.',
  { agentType: A('coordinator'), label: 'setup', phase: 'Setup', schema: setupSchema },
)
if (!setup || setup.error || !setup.runId) {
  return { error: setup?.error ?? 'setup agent did not return a run', runId: setup?.runId ?? null }
}
const unavailable = setup.unavailable ?? []
if (!setup.leases?.length) {
  // Nothing to run; still finish the run so it is not left open.
  await agent(`Finish task. runId=${setup.runId}. Lease ids to release: []. Export nothing. Finish the run and render the md report and then the html report. Return { reportPath (the html report), summary } or { error }.`,
    { agentType: A('coordinator'), label: 'report', phase: 'Setup', schema: reportSchema })
  return { error: `no target could be started: ${unavailable.map((u) => `${u.specId}@${u.platform}: ${u.reason}`).join('; ') || 'no leases'}`, runId: setup.runId, unavailable }
}
if (unavailable.length) log(`unavailable (lease failed twice): ${unavailable.map((u) => `${u.specId}@${u.platform}: ${u.reason}`).join('; ')}`)
// Targets that share a lease (one Android device) run one after another; different leases run in parallel.
const groups = []
for (const l of setup.leases) {
  const g = groups.find((x) => x[0].leaseId === l.leaseId)
  if (g) g.push(l)
  else groups.push([l])
}
const maxParallel = maxParallelArg ?? (Number.isInteger(setup.parallel?.max) && setup.parallel.max > 0 ? setup.parallel.max : 4)
const parallelWhy = maxParallelArg ? 'set by args.maxParallel' : setup.parallel?.reason ?? 'default: qa-core reported no memory reading'
log(`parallel: ${maxParallel} targets at once (${parallelWhy})`)
log(`run ${setup.runId}: ${setup.leases.length} target(s) on ${groups.length} lease(s), up to ${maxParallel} at once`)
if (setup.skipped?.length) log(`skipped (spec does not declare the platform): ${setup.skipped.join(', ')}`)

let runners = []
let executeError = null
try {
  // 2) EXECUTE: every web target has its own isolated browser; targets on one device go in sequence.
  phase('Execute')
  const runTarget = async (lease) => {
    const android = base(lease.platform) === 'android'
    const result = await agent(
      `runId=${setup.runId} specId=${lease.specId} platform=${lease.platform} leaseId=${lease.leaseId} ` +
        (android ? `appId=${androidApp}. ` : `baseUrl=${baseUrl}. `) +
        'Execute the spec through driver_call and record everything in qa-core.',
      { agentType: A(android ? 'runners:android' : 'runners:web'), label: `${lease.platform}:${lease.specId}`, phase: 'Execute', schema: runnerSchema },
    )
    const runner = { specId: lease.specId, platform: lease.platform, ...(result ?? { status: 'error', stepsRecorded: 0, blockers: ['runner agent did not return'] }) }
    // VERIFY right after this target's runner, without waiting for the other targets.
    // The oracle gets ids only: never the runner's result or blockers.
    const judged = await agent(
      `runId=${setup.runId} specId=${lease.specId} platform=${lease.platform}. Judge every assertion of the spec on this platform strictly from the recorded evidence and record each verdict with verdict_set.`,
      { agentType: A('oracle'), label: `verify ${lease.platform}:${lease.specId}`, phase: 'Verify', schema: oracleSchema },
    )
    return { ...runner, verdicts: judged?.verdicts ?? null }
  }
  const perGroup = await mapLimit(groups, maxParallel, async (group) => {
    const out = []
    for (const lease of group) out.push(await runTarget(lease))
    return out
  })
  runners = perGroup.flat()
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

// 5) TRIAGE: one agent per spec that has a failed or inconclusive verdict, a blocked target or a real diff.
const triage = []
const needsTriage = new Map()
for (const r of runners) {
  const bad = (r.verdicts ?? []).filter((v) => v.verdict !== 'pass').map((v) => ({ kind: 'verdict', platform: r.platform, ...v }))
  if (r.status !== 'completed') bad.push({ kind: 'target', platform: r.platform, status: r.status, blockers: r.blockers ?? [] })
  if (bad.length) needsTriage.set(r.specId, [...(needsTriage.get(r.specId) ?? []), ...bad])
}
for (const u of unavailable) {
  needsTriage.set(u.specId, [...(needsTriage.get(u.specId) ?? []), { kind: 'target', platform: u.platform, status: 'not started', blockers: [u.reason] }])
}
for (const p of parity) {
  if (p.realDiffs?.length) needsTriage.set(p.specId, [...(needsTriage.get(p.specId) ?? []), ...p.realDiffs.map((d) => ({ kind: 'diff', ...d }))])
}
if (needsTriage.size && !executeError) {
  phase('Triage')
  const results = await pipeline([...needsTriage.entries()], ([specId, items]) =>
    agent(
      `runId=${setup.runId} specId=${specId}. Triage these items and record one finding per distinct problem: ${JSON.stringify(items)}`,
      { agentType: A('triage'), label: `triage ${specId}`, phase: 'Triage', schema: { type: 'object', required: ['findings'], properties: { findings: { type: 'array' } } } },
    ).then((r) => ({ specId, findings: r?.findings ?? [] })),
  )
  triage.push(...results.filter(Boolean))
}

// 6) REPORT: always runs, also after failures, so no browser is left behind.
phase('Report')
const report = await agent(
  `Finish task. runId=${setup.runId}. Lease ids to release: ${JSON.stringify([...new Set(setup.leases.map((l) => l.leaseId))])}. ` +
    `Export LLM-free replays for these completed targets: ${JSON.stringify(runners.filter((r) => r.status === 'completed').map((r) => ({ specId: r.specId, platform: r.platform })))} ` +
    `(baseUrl ${JSON.stringify(baseUrl)}, android appId ${JSON.stringify(androidApp)}). Then release the leases, finish the run, render the md report and then the html report. ` +
    'Return { reportPath (the html report), summary } or { error }.',
  { agentType: A('coordinator'), label: 'report', phase: 'Report', schema: reportSchema },
)
if (report?.reportPath) log(`report: ${report.reportPath}`)
return {
  runId: setup.runId,
  reportPath: report?.reportPath ?? null,
  summary: report?.summary ?? [],
  unavailable,
  runners,
  parity,
  triage,
  error: executeError ?? report?.error ?? null,
}
