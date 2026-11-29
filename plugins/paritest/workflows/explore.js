export const meta = {
  name: 'explore',
  description: 'Exploratory bug hunt: personas explore a web app in isolated browsers, an independent agent reproduces each candidate from its steps alone, and only reproduced defects become findings and draft specs',
  whenToUse: 'Started by /paritest:qa explore with args { baseUrl, platform?, personas?, budget? }.',
  phases: [
    { title: 'Setup', detail: 'one exploration target and lease per persona' },
    { title: 'Explore', detail: 'each persona explores in its own browser' },
    { title: 'Reproduce', detail: 'a fresh agent in a fresh browser follows only the steps' },
    { title: 'Spec', detail: 'the planner turns reproduced defects into draft specs' },
    { title: 'Report', detail: 'release leases, finish the run, render reports' },
  ],
}

// args: { baseUrl: string, platform?: string (a web profile), personas?: string[], budget?: number (actions per persona) }
const A = (name) => `paritest:${name}`
const baseUrl = typeof args?.baseUrl === 'string' ? args.baseUrl : ''
const platform = typeof args?.platform === 'string' ? args.platform : 'web'
const budget = Number.isInteger(args?.budget) && args.budget > 0 ? args.budget : 40
const DEFAULT_PERSONAS = [
  'new-user: first visit, reads every screen, tries the main flow end to end',
  'edge-input: types empty, very long, unicode, emoji, negative and malformed values into every field',
  'accessibility: navigates by the accessibility tree only, checks that every control has a name and a reachable target',
  'impatient: double-taps, taps before screens settle, goes back mid-flow, repeats actions quickly',
]
const personas = Array.isArray(args?.personas) && args.personas.length ? args.personas : DEFAULT_PERSONAS
if (!baseUrl) return { error: 'args must be { baseUrl: "http://localhost:3000", platform?: "web:iphone-webkit", personas?: ["name: description"], budget?: 40 }' }
if (!/^web(:[a-z0-9-]+)?$/.test(platform)) return { error: 'explore runs on web profiles' }

const slug = (s) => s.split(':')[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'persona'
const exploreSpec = (id, title) => [
  `id: ${id}`,
  `title: ${JSON.stringify(title)}`,
  'version: 1',
  `platforms: [${platform.split(':')[0]}]`,
  'tags: [explore]',
  'steps:',
  '  - id: explore',
  '    intent: "Explore the app as the persona"',
  '  - id: reproduce',
  '    intent: "Reproduce a candidate defect from its steps"',
  '    on_fail: continue',
].join('\n')

// SETUP: exploration "specs" are generated so evidence and leases work like any run.
phase('Setup')
const specYaml = personas.map((p) => ({ id: `explore-${slug(p)}`, yaml: exploreSpec(`explore-${slug(p)}`, `Explore as ${p}`) }))
const setup = await agent(
  `Explore setup task. Save each of these specs with spec_save (yaml): ${JSON.stringify(specYaml.map((s) => s.yaml))}. ` +
    `Create a run (mode "explore") for spec ids ${JSON.stringify(specYaml.map((s) => s.id))} on platform ${JSON.stringify(platform)}, ` +
    'then lease one browser per target. Return { runId, leases: [{ leaseId, specId, platform }] } or { error }.',
  { agentType: A('coordinator'), label: 'setup', phase: 'Setup', schema: { type: 'object', required: ['runId', 'leases'], properties: { runId: { type: 'string' }, leases: { type: 'array', items: { type: 'object', required: ['leaseId', 'specId', 'platform'], properties: { leaseId: { type: 'string' }, specId: { type: 'string' }, platform: { type: 'string' } } } }, error: { type: 'string' } } } },
)
if (!setup?.runId) return { error: setup?.error ?? 'setup agent did not return a run' }
const runId = setup.runId

const candidateSchema = { type: 'object', required: ['candidates'], properties: { candidates: { type: 'array', items: { type: 'object', required: ['title', 'steps'], properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } }, expected: { type: 'string' }, observed: { type: 'string' }, evidenceIds: { type: 'array', items: { type: 'string' } } } } } } }
const reproSchema = { type: 'object', required: ['reproduced'], properties: { reproduced: { type: 'boolean' }, findingId: { type: ['string', 'null'] }, evidenceIds: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } } }

// EXPLORE -> REPRODUCE, per persona, no barrier. Reproduction uses the persona's lease but starts with
// browser_close, so it runs in a fresh, empty browser; a separate agent that never saw the exploration does it.
const perPersona = await pipeline(
  setup.leases,
  (lease, _l, i) =>
    agent(
      `Mode: explore. runId=${runId} specId=${lease.specId} stepId=explore leaseId=${lease.leaseId} baseUrl=${baseUrl} budget=${budget} actions. Persona: ${personas[i]}`,
      { agentType: A('explorer'), label: `explore ${slug(personas[i])}`, phase: 'Explore', schema: candidateSchema },
    ).then((r) => ({ lease, candidates: (r?.candidates ?? []).slice(0, 5) })),
  async ({ lease, candidates }) => {
    const out = []
    for (const c of candidates) {
      const r = await agent(
        `Mode: reproduce. runId=${runId} specId=${lease.specId} stepId=reproduce leaseId=${lease.leaseId} baseUrl=${baseUrl}. ` +
          `Candidate: ${JSON.stringify({ title: c.title, steps: c.steps, expected: c.expected })}`,
        { agentType: A('explorer'), label: `reproduce ${c.title.slice(0, 40)}`, phase: 'Reproduce', schema: reproSchema },
      )
      out.push({ ...c, reproduced: r?.reproduced === true, findingId: r?.findingId ?? null, reproNote: r?.note ?? null })
    }
    return out
  },
)
const all = perPersona.filter(Boolean).flat()
const reproduced = all.filter((c) => c.reproduced)
log(`explore: ${all.length} candidate(s), ${reproduced.length} reproduced independently`)

// SPEC: draft regression specs for reproduced defects, so they stay fixed.
let drafted = []
if (reproduced.length) {
  phase('Spec')
  const plan = await agent(
    `Write one paritest spec per defect below so each stays covered after it is fixed. Base URL ${baseUrl}, platforms [web]. ` +
      `Use the steps as the flow and turn "expected" into expectations and an assertion. Defects: ${JSON.stringify(reproduced.map((c) => ({ title: c.title, steps: c.steps, expected: c.expected })))}`,
    { agentType: A('planner'), label: 'draft specs', phase: 'Spec', schema: { type: 'object', required: ['specIds'], properties: { specIds: { type: 'array', items: { type: 'string' } }, unresolvedTargets: { type: 'array', items: { type: 'string' } } } } },
  )
  drafted = plan?.specIds ?? []
}

phase('Report')
const report = await agent(
  `Finish task. runId=${runId}. Lease ids to release: ${JSON.stringify([...new Set(setup.leases.map((l) => l.leaseId))])}. Finish the run, render the md report and then the html report. Return { reportPath (the html report), summary } or { error }.`,
  { agentType: A('coordinator'), label: 'report', phase: 'Report', schema: { type: 'object', required: ['reportPath', 'summary'], properties: { reportPath: { type: 'string' }, summary: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } } } },
)
return {
  runId,
  reportPath: report?.reportPath ?? null,
  candidates: all.map(({ title, reproduced: ok, findingId }) => ({ title, reproduced: ok, findingId })),
  findings: reproduced.map((c) => c.findingId).filter(Boolean),
  draftSpecs: drafted,
  error: report?.error ?? null,
}
