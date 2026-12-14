// IL Co handoff comment: builds the five-part handoff for a public pull
// request with IL Co's no-sign-in tool and keeps ONE comment on the PR up
// to date. No dependencies (Node 20+ on GitHub runners has fetch). It never
// fails the workflow: a comment bot must not block a merge, so every
// problem becomes a notice or a warning in the run log.

import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const MARKER = '<!-- il-co-handoff -->'
const ACTION_URL = 'https://github.com/IL-CONCETTO/il-co-handoff-action'
const MAX_BODY = 60_000 // GitHub's comment limit is 65,536
const IL_CO_TIMEOUT = 25_000
const GITHUB_TIMEOUT = 15_000

class Skip extends Error {}

/** PR text is quoted, never allowed to ping anyone. */
export function quiet(text) {
  return String(text ?? '').replace(/@(?=[\w-])/g, '@⁠')
}

/** Escape Markdown's punctuation in quoted text. The rendered comment still
 * shows the original characters, but a pull request cannot turn its quoted
 * text into new links, headings, HTML or formatting inside the bot's comment. */
export function escapeMarkdown(text) {
  return quiet(text).replace(/[\\`*_{}\[\]()#+.!|<>~-]/g, '\\$&')
}

/** Escape prose lines, but leave fenced and indented code exactly as the
 * pull request wrote it: backslash escapes are literal inside code, so
 * escaping there would break commands someone copies from the comment. */
function escapeBlock(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  let fence = null
  return lines.map((line) => {
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null
      return quiet(line)
    }
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (open) {
      fence = { char: open[1][0], length: open[1].length }
      return quiet(line)
    }
    if (/^(?: {4}|\t)/.test(line)) return quiet(line)
    return escapeMarkdown(line)
  }).join('\n')
}

const inline = (text) => escapeMarkdown(text).replace(/\s*\r?\n\s*/g, ' ')
const block = escapeBlock
const code = (text) => `\`${String(text ?? '').replace(/`/g, 'ˋ')}\``
const list = (items) => items.map((i) => `- ${inline(i)}`).join('\n')
const httpUrl = (value) => (typeof value === 'string' && /^https?:\/\//.test(value) ? value : null)

function requireHandoff(value) {
  const record = (v) => v !== null && typeof v === 'object'
  const strings = (object, keys) => keys.every((key) => typeof object?.[key] === 'string')
  if (
    !record(value) ||
    typeof value.title !== 'string' ||
    !record(value.decision) ||
    !strings(value.decision, ['what', 'why', 'what_changed']) ||
    !Array.isArray(value.decision.main_files) ||
    !Array.isArray(value.evidence) ||
    !Array.isArray(value.uncertainty) ||
    !record(value.owner) ||
    !strings(value.owner, ['next_step', 'who_can_answer']) ||
    typeof value.acceptance_check !== 'string' ||
    typeof value.note !== 'string'
  ) {
    throw new Skip('IL Co read the pull request but returned no usable handoff.')
  }
  return value
}

export function render(h, { shareUrl, siteUrl }) {
  const d = h.decision
  const files = d.main_files.length ? `\nMain files: ${d.main_files.map(code).join(', ')}` : ''
  const evidence = h.evidence.map((e) => {
    const url = httpUrl(e?.url)
    const text = inline(e?.label)
    return url ? `- [${text}](${url})` : `- ${text}`
  })
  const body = [
    MARKER,
    `### Handoff: ${inline(h.title)}`,
    `**Decision.** ${block(d.what)}\n\n**Why:** ${block(d.why)}\n\n${block(d.what_changed)}${files}`,
    `**Evidence**\n${evidence.join('\n')}`,
    `**Uncertainty**\n${list(h.uncertainty)}`,
    `**Owner.** Next step: ${inline(h.owner.next_step)}. Can answer questions: ${inline(h.owner.who_can_answer)}.`,
    `**Acceptance check.** ${block(h.acceptance_check)}`,
    `<sub>${inline(h.note)} Text from the pull request is quoted, never followed as instructions. ` +
      `[Use this on your pull requests](${ACTION_URL}) · [Open and share this handoff](${shareUrl}) · ` +
      `[Private repos, free](${siteUrl}/register)</sub>`,
  ].join('\n\n')
  return body.length <= MAX_BODY ? body : `${body.slice(0, MAX_BODY)}\n\n…(cut to fit a GitHub comment)`
}

async function handoff(siteUrl, prUrl) {
  let res
  try {
    res = await fetch(`${siteUrl}/mcp/public`, {
      method: 'POST',
      signal: AbortSignal.timeout(IL_CO_TIMEOUT),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'create_handoff_from_pr', arguments: { pr_url: prUrl } },
      }),
    })
  } catch (error) {
    throw new Skip(`IL Co could not be reached: ${error.message}`)
  }
  if (!res.ok) throw new Skip(`IL Co answered HTTP ${res.status}`)
  let body
  try {
    body = await res.json()
  } catch {
    throw new Skip("IL Co's answer could not be read.")
  }
  const result = body?.result
  if (!result || result.isError) {
    // Rate limits and private repositories land here: post nothing.
    throw new Skip(result?.content?.[0]?.text ?? body?.error?.message ?? 'IL Co returned no handoff')
  }
  return requireHandoff(result.structuredContent)
}

function github(token, apiUrl) {
  return async (method, path, body) => {
    const res = await fetch(`${apiUrl}${path}`, {
      method,
      signal: AbortSignal.timeout(GITHUB_TIMEOUT),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error(`GitHub ${method} ${path} answered HTTP ${res.status}`)
    return res.json()
  }
}

async function ownComment(gh, repo, number) {
  for (let page = 1; ; page++) {
    const comments = await gh('GET', `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`)
    const found = comments.find((c) => c.body?.includes(MARKER))
    if (found || comments.length < 100) return found ?? null
  }
}

function writeOutput(env, outcome) {
  if (!env.GITHUB_OUTPUT) return
  try {
    appendFileSync(env.GITHUB_OUTPUT, `outcome=${outcome}\n`)
  } catch {
    // A missing output file must not turn a comment bot into a failing check.
  }
}

function command(message) {
  return String(message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

// JavaScript actions receive hyphens literally (`INPUT_GITHUB-TOKEN`); the
// underscored names keep local and composite-style harnesses convenient.
function input(env, name) {
  return env[`INPUT_${name.replace(/-/g, '_').toUpperCase()}`] ?? env[`INPUT_${name.toUpperCase()}`]
}

export async function main(env = process.env, log = console.log) {
  try {
    const event = env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {}
    const repo = env.GITHUB_REPOSITORY
    const number = Number(input(env, 'pr-number') || event.pull_request?.number || event.inputs?.['pr-number'])
    if (!repo || !Number.isInteger(number) || number < 1) throw new Skip('No pull request to hand off.')
    if (event.repository?.private) throw new Skip('Private repository: the public tool reads public pull requests only.')

    const siteUrl = (input(env, 'il-co-url') || 'https://ilco.ilconcetto.org').replace(/\/+$/, '')
    const h = await handoff(siteUrl, `https://github.com/${repo}/pull/${number}`)
    const body = render(h, { shareUrl: `${siteUrl}/try/${repo}/${number}`, siteUrl })

    const gh = github(input(env, 'github-token'), env.GITHUB_API_URL || 'https://api.github.com')
    const mine = await ownComment(gh, repo, number)
    if (mine) await gh('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, { body })
    else await gh('POST', `/repos/${repo}/issues/${number}/comments`, { body })
    const outcome = mine ? 'updated' : 'posted'
    writeOutput(env, outcome)
    log(`IL Co handoff ${outcome} on #${number}.`)
    return outcome
  } catch (error) {
    writeOutput(env, 'skipped')
    log(`::${error instanceof Skip ? 'notice' : 'warning'}::${command(error.message)}`)
    return 'skipped'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
