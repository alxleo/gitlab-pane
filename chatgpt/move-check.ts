// Checks a merge from the panel end to end against the made-up GitLab, through the MCP server as the panel calls it:
// one press only arms, a second merges and is followed until GitLab says merged, and the model cannot see the tool.
//
//   node --import ./tools/resolve_ts.ts chatgpt/move-check.ts
import { strict as assert } from 'node:assert'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

import { Failure } from '../hooks/failure.ts'
import type { RawResponse, Request } from '../hooks/gitlab-request.ts'
import type { RowModel } from '../hooks/pane-model.ts'
import { project, rawMr } from '../tests/fixtures.ts'
import { undefinedField } from '../tests/gitlab_fake.ts'
import { fakeGitLab } from './fake.ts'
import { connect, openMrs } from './read.ts'
import type { GitLab } from './read.ts'
import { panelHtml } from './panel-build.ts'
import { metaString, modelRows, outcomeIn, panelIn, rowsOf } from './result.ts'
import { createServer } from './server.ts'

/** A client of a server that reads `to`. */
async function clientOf(to: GitLab): Promise<Client> {
  const made = new Client({ name: 'check', version: '0' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await createServer({ html: await panelHtml(), connectTo: () => to }).connect(serverSide)
  await made.connect(clientSide)
  return made
}

const gitlab = fakeGitLab()
const client = await clientOf(gitlab)
// A GitLab that refuses every request in words of its own, longer than the 300 characters the model is given.
const MORE = ' and more'.repeat(40)
const refusing = await clientOf(
  connect('gitlab.example.com', {
    token: 'made-up',
    source: 'the environment',
    send: async () => ({ status: 422, text: async () => JSON.stringify({ message: `not\n\n\u202Ein\u0007 this group${MORE}` }) }),
  })
)

// A project whose path has a line break and an invisible character, and is longer than the 300 characters other addresses are cut to.
const RAW_PATH = `g/\u202Enot\n\n${'nested/'.repeat(50)}p`
const CLEAN_PATH = `g/not ${'nested/'.repeat(50)}p`
const oddlyNamed = await clientOf(fakeGitLab([rawMr(9, { project: project(RAW_PATH), webUrl: `https://gitlab.com/${RAW_PATH}/-/merge_requests/9` })]))

const moveOf = (row: RowModel | undefined) => row?.verdict?.move ?? null
const press = (key: string, does: 'arm' | 'make') => client.callTool({ name: 'press_move', arguments: { key, kind: 'merge', does } })

try {
  const { tools } = await client.listTools()
  const tool = tools.find(each => each.name === 'press_move')
  const ui = tool?._meta?.ui
  assert.ok(typeof ui === 'object' && ui !== null && 'visibility' in ui, 'press_move names who may call it')
  assert.deepEqual(ui.visibility, ['app'], 'press_move is for the panel alone')
  assert.notEqual(metaString(tool?._meta, 'ui', 'resourceUri'), '')

  const first = await client.callTool({ name: 'list_my_mrs', arguments: {} })
  const listed = rowsOf(panelIn(first._meta))
  const ready = listed.find(row => moveOf(row)?.press?.kind === 'merge')
  assert.ok(ready !== undefined, 'the made-up MR that can merge offers ✓ merge')
  assert.equal(moveOf(ready)?.press?.does, 'arm')
  assert.equal(Object.keys(panelIn(first._meta)?.handOff ?? {}).length, 1, 'the MR with conflicts has a task to hand on')
  const other = listed.flatMap(row => {
    const move = moveOf(row)
    return row !== ready && move !== null ? [`!${row.key.split('!')[1] ?? ''} ${move.label}`] : []
  })

  const armed = await press(ready.key, 'arm')
  assert.deepEqual(outcomeIn(armed.structuredContent), { state: 'armed' })
  assert.deepEqual(gitlab.writes, [], 'one press sends nothing')
  const again = moveOf(rowsOf(panelIn(armed._meta)).find(row => row.key === ready.key))
  assert.ok(again !== null, 'the armed row still offers its move')
  assert.equal(again.isArmed, true, 'the row asks for the second press')
  assert.equal(again.press?.does, 'make')

  const made = await press(ready.key, 'make')
  assert.deepEqual(outcomeIn(made.structuredContent), { state: 'ended', say: 'merged', isDone: true })
  assert.deepEqual(gitlab.writes, ['405@head-405'], 'one merge, on the head the row was read on')
  assert.ok(!rowsOf(panelIn(made._meta)).some(row => row.key === ready.key), 'the merged MR leaves the list')

  // A gateway's error page is said as the server failing, after the one more try a read gets, never as a parse error.
  let sent = 0
  const down = connect('gitlab.example.com', {
    token: 'made-up',
    source: 'the environment',
    send: async () => {
      sent += 1
      return { status: 502, text: async () => '<html>Bad gateway</html>' }
    },
  })
  const failure = await openMrs(down).catch((error: unknown) => error)
  assert.ok(failure instanceof Failure, 'a 502 page is a Failure')
  assert.equal(failure.kind, 'server')
  assert.equal(failure.message, 'gitlab.example.com answered HTTP 502')
  assert.equal(sent, 2, 'a read is sent once more after a 502')

  // A host too old for merge checks answers that question with errors alone: every MR is still listed, none with a verdict.
  const older = fakeGitLab()
  const unchecked = await openMrs({
    ...older,
    graphql: async <Data>(request: Request<Data>): Promise<RawResponse<Data>> =>
      request.operation === 'MergeStatus' ? undefinedField('MergeRequest', 'mergeabilityChecks') : older.graphql(request),
  })
  assert.equal(unchecked.length, listed.length, 'every open MR is still listed')
  assert.ok(
    unchecked.every(card => card.mergeStatus === null && card.merging === null),
    'none has a verdict'
  )

  // What GitLab says of a failed read reaches the model as one clean line.
  const refused = await refusing.callTool({ name: 'list_my_mrs', arguments: {} })
  assert.equal(refused.isError, true)
  const clean = `gitlab.example.com answered HTTP 422: not in this group${MORE}`
  assert.deepEqual(refused.content, [{ type: 'text', text: `${clean.slice(0, 299)}…` }])

  // So does where an MR is, whole; the panel keeps the key as it is, as a press is made with it.
  const odd = await oddlyNamed.callTool({ name: 'list_my_mrs', arguments: {} })
  assert.deepEqual(
    modelRows(odd.structuredContent).map(({ key, url }) => [key, url]),
    [[`gitlab.com/${CLEAN_PATH}!9`, `https://gitlab.com/${CLEAN_PATH}/-/merge_requests/9`]]
  )
  assert.deepEqual(
    rowsOf(panelIn(odd._meta)).map(row => row.key),
    [`gitlab.com/${RAW_PATH}!9`]
  )

  console.log(
    `ok: !405 armed ("${again.label}"), then merged (${gitlab.writes.join('; ')}); other moves offered: ${other.length > 0 ? other.join(', ') : 'none'}; a 502 is the server failing; a host with no merge checks still lists its MRs; a failed read, and where an MR is, are said in one clean line`
  )
} finally {
  await Promise.all([client.close(), refusing.close(), oddlyNamed.close()])
}
