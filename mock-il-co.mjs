// A local stand-in for IL Co's public MCP endpoint, used only by the manual
// test workflow. It lets a real GitHub Actions run prove comment posting,
// editing and outputs without depending on production availability.

import { createServer } from 'node:http'

const handoff = (prUrl) => ({
  title: `Handoff for ${prUrl.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/)?.slice(1).join('#') ?? prUrl}`,
  url: prUrl,
  decision: {
    what: 'Test the handoff action',
    why: 'A real workflow needs a deterministic handoff.',
    what_changed: '1 commit across 1 file',
    main_files: ['README.md'],
  },
  evidence: [{ label: 'Pull request', url: prUrl }],
  uncertainty: ['This fixture does not read CI or reviews.'],
  owner: { next_step: 'maintainer', author: 'maintainer', assignees: [], reviewers: [], who_can_answer: 'maintainer' },
  acceptance_check: 'The action posts or updates one comment and reports its outcome.',
  note: 'Fixture handoff for the action’s own workflow test.',
})

const server = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/mcp/public') {
    res.writeHead(404).end('not found')
    return
  }
  let body = ''
  req.on('data', (chunk) => {
    body += chunk
  })
  req.on('end', () => {
    let prUrl = 'https://github.com/example/project/pull/1'
    try {
      prUrl = JSON.parse(body).params.arguments.pr_url
    } catch {
      // The fixture answer still exercises the action's failure-safe shape.
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: { isError: false, structuredContent: handoff(prUrl) },
    }))
  })
})

const port = Number(process.env.PORT || 8123)
server.listen(port, '127.0.0.1', () => console.log(`mock IL Co listening on ${port}`))
