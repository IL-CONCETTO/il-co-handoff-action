// node --test docs/distribution/github-action/comment.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARKER, escapeMarkdown, main, render } from './comment.mjs'

const HANDOFF = {
  title: 'Fix [cache] for @everyone',
  url: 'https://github.com/o/r/pull/7',
  decision: { what: 'Fix cache', why: 'Asked by @alice', what_changed: 'merged; 1 commit', main_files: ['src/a.py'] },
  evidence: [{ label: 'Review [approved]', url: 'https://github.com/o/r/pull/7#r1' }, { label: 'No link', url: null }],
  uncertainty: ['CI was not read.'],
  owner: { next_step: 'bob', author: 'bob', assignees: [], reviewers: [], who_can_answer: '@bob' },
  acceptance_check: 'Unknown — the pull request does not say.',
  note: 'Built only from the public pull request.',
}
const SITE = 'https://ilco.example'

test('renders the five parts, the share link and sign-up, and pings nobody', () => {
  const body = render(HANDOFF, { shareUrl: `${SITE}/try/o/r/7`, siteUrl: SITE })
  assert.ok(body.startsWith(MARKER))
  for (const part of ['**Decision.**', '**Evidence**', '**Uncertainty**', '**Owner.**', '**Acceptance check.**'])
    assert.ok(body.includes(part), part)
  assert.ok(body.includes(`(${SITE}/try/o/r/7)`))
  assert.ok(body.includes('(https://github.com/IL-CONCETTO/il-co-handoff-action)'))
  assert.ok(body.includes(`(${SITE}/register)`))
  assert.ok(!/@(alice|bob|everyone)/.test(body), 'a mention would notify someone')
  assert.ok(body.includes('[Review \\[approved\\]](https://github.com/o/r/pull/7#r1)'))
  assert.ok(body.includes('`src/a.py`'))
})

function run({ tool, comments = [], hyphenInputs = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'ilco-action-'))
  const eventPath = join(dir, 'event.json')
  const outputPath = join(dir, 'github-output')
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 7 }, repository: { private: false } }))
  const writes = []
  globalThis.fetch = async (url, init = {}) => {
    const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
    if (url === `${SITE}/mcp/public`) return json(tool)
    if (init.method === 'GET') return json(comments)
    writes.push({ method: init.method, url, body: JSON.parse(init.body).body })
    return json({})
  }
  const lines = []
  const env = {
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_API_URL: 'https://api.test',
    GITHUB_OUTPUT: outputPath,
    ...(hyphenInputs
      ? { 'INPUT_GITHUB-TOKEN': 't', 'INPUT_IL-CO-URL': SITE }
      : { INPUT_GITHUB_TOKEN: 't', INPUT_IL_CO_URL: SITE }),
  }
  return main(env, (l) => lines.push(l)).then((outcome) => ({
    outcome,
    writes,
    lines,
    output: readFileSync(outputPath, 'utf8'),
  }))
}

const ok = { result: { isError: false, structuredContent: HANDOFF } }

test('posts one comment the first time', async () => {
  const { outcome, writes, output } = await run({ tool: ok })
  assert.equal(outcome, 'posted')
  assert.equal(output, 'outcome=posted\n')
  assert.deepEqual(writes.map((w) => [w.method, w.url]), [['POST', 'https://api.test/repos/o/r/issues/7/comments']])
})

test('reads the hyphenated input names GitHub gives a JavaScript action', async () => {
  const { outcome, writes } = await run({ tool: ok, hyphenInputs: true })
  assert.equal(outcome, 'posted')
  assert.equal(writes.length, 1)
})

test('edits its own comment instead of adding another', async () => {
  const comments = [{ id: 1, body: 'hi' }, { id: 42, body: `${MARKER}\nold` }]
  const { outcome, writes } = await run({ tool: ok, comments })
  assert.equal(outcome, 'updated')
  assert.deepEqual(writes.map((w) => [w.method, w.url]), [['PATCH', 'https://api.test/repos/o/r/issues/comments/42']])
})

test('posts nothing when the tool refuses (rate limit, private repo)', async () => {
  const refused = { result: { isError: true, content: [{ text: 'Too many requests right now.' }] } }
  const { outcome, writes, lines, output } = await run({ tool: refused })
  assert.equal(outcome, 'skipped')
  assert.equal(output, 'outcome=skipped\n')
  assert.deepEqual(writes, [])
  assert.ok(lines.some((l) => l.startsWith('::notice::Too many requests')))
})

test('escapes markdown in quoted pull-request text', () => {
  assert.equal(escapeMarkdown('[x](https://bad.example) <b>#one</b>'), '\\[x\\]\\(https://bad\\.example\\) \\<b\\>\\#one\\</b\\>')
  const hostile = structuredClone(HANDOFF)
  hostile.title = 'Fix\n\n## not a heading'
  hostile.decision.why = 'Use [this](https://bad.example) `now`'
  const body = render(hostile, { shareUrl: `${SITE}/try/o/r/7`, siteUrl: SITE })
  assert.ok(body.includes('Fix \\#\\# not a heading'))
  assert.ok(body.includes('Use \\[this\\]\\(https://bad\\.example\\) \\`now\\`'))
  assert.ok(!body.includes('](https://bad.example)'), 'quoted text must not become a link')
})

test('keeps indented and fenced acceptance-check code copyable', () => {
  const withCode = structuredClone(HANDOFF)
  withCode.acceptance_check = 'Run:\n\n    npm run test -- --example=one\n    echo "<test>"\n\nThen:\n\n```sh\nnode scripts/check.js --write=false\n```'
  const body = render(withCode, { shareUrl: `${SITE}/try/o/r/7`, siteUrl: SITE })
  assert.ok(body.includes('    npm run test -- --example=one'))
  assert.ok(body.includes('    echo "<test>"'))
  assert.ok(body.includes('node scripts/check.js --write=false'))
  assert.ok(!body.includes('\\-\\-example'))
  assert.ok(!body.includes('\\-\\-write'))
})

test('posts nothing when the handoff shape is unusable', async () => {
  const malformed = { result: { isError: false, structuredContent: { title: 'Only a title' } } }
  const { outcome, writes, lines } = await run({ tool: malformed })
  assert.equal(outcome, 'skipped')
  assert.deepEqual(writes, [])
  assert.ok(lines.some((l) => l.includes('returned no usable handoff')))
})
