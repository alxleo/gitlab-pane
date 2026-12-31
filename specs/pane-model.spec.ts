import { expect, test } from 'vitest'
import fc from 'fast-check'

import { hasLeft } from '../hooks/attention'
import { firstRunLines } from '../hooks/first-run'
import { cardKey, projectOf } from '../hooks/hosts'
import { shortHash } from '../hooks/identity'
import { pinKey } from '../hooks/mr-url'
import { toCard } from '../hooks/mr-card'
import { MERGED_ROW_SIZE } from '../hooks/landed-model'
import { buildPane, inboxBand, MINE_SHOWN } from '../hooks/pane-model'
import type { PaneInput, Piece, RowModel } from '../hooks/pane-model'
import { pickedRepo, REPO_ALL } from '../hooks/repo-filter'
import { slimCard } from '../hooks/slim'
import { readCardArb } from './arbitrary'
import { HOST, NOW, gitlabSays, pipe, project, rawMr, reviewer, thread } from '../tests/fixtures'
import type { Mr } from '../tests/fixtures'
import type { CheckStatus, InboxMr, Landed, Merging, MrCard, Pressed } from '../types'

/** GitLab says the person may merge and push, on this head. */
const CAN: Merging = { head: 'abc123', isRebasing: false, isAutoMerging: false, canMerge: true, canPush: true }

/** An error with line breaks, control and invisible characters, longer than the 300 characters it is cut to, and how the pane says it. */
const RAW = `not\n\n\u202Ein\u0007 this group${' and more'.repeat(40)}`
const CLEAN = `${`not in this group${' and more'.repeat(40)}`.slice(0, 299)}…`

/** The pane's model over these cards, every piece of a row costing `cost(piece)` characters. */
const modelOf = (cards: MrCard[], over: Partial<PaneInput> = {}, cost: (piece: Piece, row: RowModel) => number = () => 1_000, room = 79_000) =>
  buildPane(
    {
      cards,
      avatars: {},
      pinned: [],
      usual: {},
      browse: '',
      expanded: [],
      repoFilter: '',
      view: 'mine',
      news: { count: 0, keys: [] },
      landed: [],
      search: '',
      inbox: [],
      poll: { fetchedAt: NOW, error: null, hosts: {} },
      isReading: false,
      isSyncing: false,
      isWaking: true,
      failures: {},
      pressed: {},
      suggested: {},
      writes: {},
      here: null,
      ...over,
    },
    NOW,
    { hasSvg: true },
    { room, sizeOf: (row, piece) => cost(piece, row) }
  )

test('beside the tabs, the age of the cards, and ↻ dim while this session reads; the footer speaks only of what went wrong', () => {
  const threeHours = { fetchedAt: NOW - 3 * 3_600_000, error: null, hosts: {} }
  expect(modelOf([], { poll: threeHours }).status).toEqual({ text: 'updated 3h ago', isWarning: false })
  expect(modelOf([], { poll: threeHours }).isRefreshing).toBe(false)
  // ↻ is only ever the press: a read that is out dims it, and the age beside it carries no mark of its own.
  expect(modelOf([], { poll: threeHours, isReading: true })).toMatchObject({ status: { text: 'updated 3h ago', isWarning: false }, isRefreshing: true })
  expect(modelOf([], { poll: threeHours, isSyncing: true }).isRefreshing).toBe(true)
  // A session that follows has no read of its own to dim ↻ for, but still says one is out while it has nothing to show.
  expect(modelOf([], { poll: { fetchedAt: null, error: null, hosts: {} } }).status.text).toBe('reading GitLab…')
  expect(modelOf([], { poll: threeHours }).footer.text).toBe('')
  const failed = { fetchedAt: NOW - 600_000, error: 'connection refused', hosts: { [HOST]: { fetchedAt: NOW - 600_000, error: 'connection refused' } } }
  expect(modelOf([], { poll: failed }).status).toEqual({ text: 'updated 10m ago', isWarning: true })
  expect(modelOf([], { poll: failed }).footer).toMatchObject({ text: 'GitLab read failed: connection refused; showing 10m old data', isWarning: true })
  // A server's words are one clean line, cut before what the pane says after them; so is a host the shared store names.
  const at = NOW - 600_000
  const hosts = { [HOST]: { fetchedAt: at, error: RAW }, 'b.\u202Eexample': { fetchedAt: at, error: 'down' }, 'c.\u202Eexample': { fetchedAt: at, error: null } }
  expect(modelOf([], { poll: { fetchedAt: at, error: RAW, hosts } }).footer.text).toBe(
    `GitLab read failed: ${HOST}: ${CLEAN}; showing 10m old data; b.example: down; showing 10m old data · c.example updated 10m ago`
  )
  // Whether a raised MR wakes Claude is a bell, struck through once wakes are off, which says so under the pointer.
  expect(modelOf([]).wake).toEqual({ mark: '🔔', hint: 'raised MRs wake Claude' })
  expect(modelOf([], { isWaking: false }).wake).toEqual({ mark: '🔕', hint: "raised MRs don't wake Claude" })
})

test('the band above the prompt says the inbox news only while the pane shows no tabs that say it, and gives way to a survey', () => {
  const band = (over: Partial<Parameters<typeof inboxBand>[0]> = {}) => inboxBand({ count: 2, isPaneDrawn: false, isPageOpen: false, hasSurvey: false, ...over })
  expect(band()).toBe('Inbox · 2 new')
  // Nothing new is no news: the band is left to whatever else draws there.
  expect(band({ count: 0 })).toBeNull()
  // The pane's Inbox tab says the same words, so the band does not repeat them beside it.
  expect(band({ isPaneDrawn: true })).toBeNull()
  // An MR read whole has its way back where the tabs were, so the count is nowhere in the pane and the band says it.
  expect(band({ isPaneDrawn: true, isPageOpen: true })).toBe('Inbox · 2 new')
  expect(band({ hasSurvey: true })).toBeNull()
  // The band and the tab are one fact in one form of words.
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 500 }), count => {
      expect(band({ count })).toBe(modelOf([], { news: { count, keys: [] } }).tabs.inbox)
    })
  )
})

test('each MR is a card in the order of what needs you, its worst blocker in words', async () => {
  const approved = { approvalsLeft: 0, approvedBy: { nodes: [{ username: 'mel', name: 'Mel', bot: false, avatarUrl: null }] } }
  const botThread = { nodes: [thread('### What the bot wrote', 'project_1_bot_ab', false, true, true)] }
  const cards = [
    toCard(HOST, rawMr(12, { headPipeline: pipe('FAILED') })),
    toCard(HOST, rawMr(13, { headPipeline: pipe('SUCCESS') })),
    { ...toCard(HOST, rawMr(14, { ...approved, headPipeline: pipe('SUCCESS'), discussions: botThread })), mergeStatus: gitlabSays() },
    { ...toCard(HOST, rawMr(15, { ...approved, headPipeline: pipe('RUNNING') })), mergeStatus: gitlabSays({ CI_MUST_PASS: 'checking' }) },
    { ...toCard(HOST, rawMr(16)), mergeStatus: gitlabSays({ NOT_OPEN: 'failed' }) },
  ]
  const { mine, tabs } = modelOf(cards)
  // The one GitLab says can merge comes first, so finishing comes before the rest; then the failed one, which needs you.
  expect(mine.rows.map(row => row.mr.text)).toEqual(['🔀 !14', '🔀 !12', '🔀 !15', '🔀 !13'])
  // GitLab says one is no longer open, so it leaves Mine before the next full read.
  expect(tabs.mine).toBe('Mine · 4')
  const byLink = Object.fromEntries(mine.rows.map(row => [row.mr.text, row]))
  // GitLab's verdict is the one word on whether it can merge, said once; a bot's open thread is on its face, so nothing trails it.
  // GitLab said nothing of who may merge it, so the verdict offers no merge.
  expect(byLink['🔀 !14']?.verdict).toEqual({ words: '✓ mergeable', tone: 'success', bold: true, trailing: null, move: null })
  expect(byLink['🔀 !15']?.verdict?.words).toBe('CI must pass (checking)')
  // With no verdict read, the pane's own marker shows in words.
  expect(byLink['🔀 !13']?.verdict).toBeNull()
  expect(byLink['🔀 !13']?.blocker).toEqual({ text: '👤 needs 1 approval', tone: 'subtle' })
})

test('a row that passed and waits on others draws its faces with their pictures, as one that can merge, runs, failed, is blocked or quotes a person does', () => {
  const approved = { approvalsLeft: 0, approvedBy: { nodes: [{ username: 'mel', name: 'Mel', bot: false, avatarUrl: null }] } }
  const rows = {
    waiting: toCard(HOST, rawMr(1, { headPipeline: pipe('SUCCESS'), reviewers: { nodes: [reviewer('tim', 'UNREVIEWED')] } })),
    mergeable: { ...toCard(HOST, rawMr(2, { ...approved, headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays() },
    running: toCard(HOST, rawMr(3, { headPipeline: pipe('RUNNING') })),
    failed: toCard(HOST, rawMr(4, { headPipeline: pipe('FAILED') })),
    conflict: { ...toCard(HOST, rawMr(5, { headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays({ CONFLICT: 'failed' }) },
    // Human feedback always surfaces, approved or not.
    asked: toCard(HOST, rawMr(6, { ...approved, headPipeline: pipe('SUCCESS'), discussions: { nodes: [thread('Rename this.', 'mel')] } })),
  }
  // The waiting one's reviewer has a picture kept, which its faces are drawn with.
  const avatars = Object.fromEntries(rows.waiting.people.flatMap(person => (person.avatarUrl !== null ? [[person.avatarUrl, 'data:image/png;base64,AA']] : [])))
  const model = modelOf(Object.values(rows), { avatars })
  // Every card is drawn alike: with room to spare, each row with a picture kept draws its faces with it, the waiting one too.
  const faces = Object.fromEntries(
    Object.entries(rows).map(([name, card]) => {
      const row = model.mine.rows.find(each => each.key === card.key)
      return [name, row?.fit.hasFaces === row?.hasPictures]
    })
  )
  expect(faces).toEqual(Object.fromEntries(Object.keys(rows).map(name => [name, true])))
  expect(model.mine.rows.find(row => row.key === rows.waiting.key)?.fit.hasFaces).toBe(true)
  expect(model.mine.rows.find(row => row.key === rows.mergeable.key)?.verdict?.words).toBe('✓ mergeable')
  // GitLab named no head its checks were made on, so there is none to show.
  expect(model.mine.rows.find(row => row.key === rows.mergeable.key)?.head).toBeNull()
  // Where the person may merge it, the line offers the merge in place of saying it can, with the head a press merges, linked.
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
  const mayMerge = { ...rows.mergeable, merging: { ...CAN, head: sha } }
  const offered = modelOf([mayMerge]).mine.rows[0]
  // Its id shortened as GitLab shortens one; the link opens the whole commit.
  expect(offered?.head).toEqual({ href: `${mayMerge.repo.url}/-/commit/${sha}`, text: '📍 a1b2c3d4' })
  // On an MR that cannot merge yet, the head is not said: there is nothing to check it against.
  expect(modelOf([{ ...rows.waiting, merging: CAN }]).mine.rows[0]?.head).toBeNull()
  expect(offered?.verdict?.move).toEqual({
    key: `move-2-${shortHash(mayMerge.project)}`,
    label: '✓ merge',
    press: { kind: 'merge', does: 'arm' },
    isArmed: false,
    failed: null,
    isVerdict: true,
  })
})

test('a card’s left line is the colour of its verdict, or of what holds it without one: green for one that can merge, grey for one waiting', () => {
  const approved = { approvalsLeft: 0, approvedBy: { nodes: [{ username: 'mel', name: 'Mel', bot: false, avatarUrl: null }] } }
  const cards = {
    waiting: { ...toCard(HOST, rawMr(1, { headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays({ NOT_APPROVED: 'failed' }) },
    mergeable: { ...toCard(HOST, rawMr(2, { ...approved, headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays() },
    failed: { ...toCard(HOST, rawMr(4, { headPipeline: pipe('FAILED') })), mergeStatus: gitlabSays({ CI_MUST_PASS: 'failed' }) },
    conflict: { ...toCard(HOST, rawMr(5, { headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays({ CONFLICT: 'failed' }) },
    threads: { ...toCard(HOST, rawMr(7, { headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays({ DISCUSSIONS_NOT_RESOLVED: 'failed' }) },
    // With no merge checks read, the pane's own marker holds it, and the line takes that marker's colour.
    unread: toCard(HOST, rawMr(6, { headPipeline: pipe('SUCCESS') })),
  }
  const { mine } = modelOf(Object.values(cards))
  const rowOf = (card: MrCard) => mine.rows.find(row => row.key === card.key)
  const edges = Object.fromEntries(Object.entries(cards).map(([name, card]) => [name, rowOf(card)?.edge]))
  expect(edges).toEqual({ waiting: 'subtle', mergeable: 'success', failed: 'error', conflict: 'error', threads: 'warning', unread: 'subtle' })
  // Never colour alone: the line repeats the colour of words already on the card.
  for (const card of Object.values(cards)) {
    const row = rowOf(card)
    expect(row?.edge).toBe(row?.verdict?.tone ?? row?.blocker?.tone)
  }
})

test('an MR’s one move stands where GitLab’s verdict says what it fixes, and the line does not say that check again', () => {
  const card = (iid: number, checks: Partial<Record<string, CheckStatus>>, over: Partial<Mr> = {}): MrCard => ({
    ...toCard(HOST, rawMr(iid, { headPipeline: pipe('SUCCESS'), ...over })),
    mergeStatus: gitlabSays(checks),
    merging: CAN,
  })
  const behind = card(1, { NEED_REBASE: 'failed' }, { approvalsLeft: 0, approvalsRequired: 0 })
  const conflicted = card(2, { NOT_APPROVED: 'failed', CONFLICT: 'failed' })
  const here = conflicted.project
  const rowOf = (model: ReturnType<typeof modelOf>, of: MrCard) => model.mine.rows.find(row => row.key === of.key)
  const model = modelOf([behind, conflicted], { here })
  // The verdict is the rebase GitLab asks for, so the move is said in its place.
  expect(rowOf(model, behind)?.verdict).toMatchObject({ trailing: null, move: { label: '↻ rebase and merge', isVerdict: true } })
  // GitLab's verdict is the approval still needed; the conflicts are the move, beside it, and trail it no more.
  expect(rowOf(model, conflicted)?.verdict).toMatchObject({ words: 'needs 1 approval', trailing: null, move: { label: '⇄ hand conflicts to Claude', isVerdict: false } })
  // From a session in another repo, the conflicts trail the verdict as they did, with nothing to press.
  expect(rowOf(modelOf([conflicted], { here: null }), conflicted)?.verdict).toMatchObject({ words: 'needs 1 approval', trailing: '· conflict', move: null })
  // A press this session made shows until the head moves.
  const handed: Pressed = { kind: 'conflicts', state: 'handed', on: CAN.head, at: NOW }
  expect(rowOf(modelOf([conflicted], { here, pressed: { [conflicted.key]: handed } }), conflicted)?.verdict?.move).toMatchObject({
    label: '⇄ conflicts · with Claude',
    press: null,
  })
})

test('a render works out the facts of the rows drawn alone, and measures each piece of a row at most once', async () => {
  const worked = new Set<string>()
  // cardFacts is the only reader of a card's title, so a card whose title is read has its facts worked out.
  const cards = Array.from({ length: 50 }, (_, i) => {
    const card = toCard(HOST, rawMr(300 + i, { headPipeline: pipe(i % 2 === 0 ? 'FAILED' : 'SUCCESS') }))
    return Object.defineProperty({ ...card }, 'title', {
      enumerable: true,
      get: () => {
        worked.add(card.key)
        return card.title
      },
    })
  })
  const measured = new Map<string, number>()
  const model = modelOf(cards, {}, (piece, row) => {
    measured.set(`${row.key}|${piece}`, (measured.get(`${row.key}|${piece}`) ?? 0) + 1)
    return 1_000
  })
  const drawn = model.mine.rows.filter(row => row.fit.isDrawn)
  // Mine shows ten of the fifty; the other forty are ranked and counted, and their words never worked out.
  expect(drawn).toHaveLength(MINE_SHOWN)
  expect(worked.size).toBe(MINE_SHOWN)
  expect(Math.max(...measured.values())).toBe(1)
  // Two kinds of piece for a row: its head, and its faces if it has pictures.
  expect(measured.size).toBeLessThanOrEqual(MINE_SHOWN * 2)
})

test('the model fills the room by what needs you; rows past the room are counted', async () => {
  const cards = Array.from({ length: 12 }, (_, i) =>
    toCard(HOST, rawMr(100 + i, { updatedAt: `2026-10-23T15:${String(10 + i).padStart(2, '0')}:00Z`, headPipeline: pipe(i % 2 === 0 ? 'FAILED' : 'SUCCESS') }))
  )
  const cost = (piece: Piece) => (piece === 'head' ? 10_000 : 1_000)
  const folded = modelOf(cards, { expanded: ['more'] }, cost)
  // Seven rows of 10,000 fit 79,000; the failing ones, latest first, come in before the passing.
  const drawn = folded.mine.rows.filter(row => row.fit.isDrawn)
  expect(drawn.length).toBe(7)
  expect(drawn.map(row => row.key).slice(0, 3)).toEqual(
    cards
      .filter((_, i) => i % 2 === 0)
      .map(card => card.key)
      .toReversed()
      .slice(0, 3)
  )
  // All in one repo, there is none to pick to see the rest.
  expect(folded.leftOut).toBe('5 more MRs left out to stay within what the app draws.')
})

test('while nothing has been read, one line per failing source says what to do, from the kind of failure and not its words', async () => {
  const failures = {
    gitlab: { message: 'anything at all', at: NOW, kind: 'no-token' as const },
    jira: { message: 'acli is not installed', at: NOW, kind: 'not-installed' as const },
    inbox: { message: 'boom', at: NOW, kind: 'unknown' as const },
  }
  expect(firstRunLines(failures, false)).toEqual(['GitLab: no access token: set one, or sign in, then press ↻', 'Inbox: boom'])
  expect(firstRunLines({ gitlab: { message: 'x', at: NOW, kind: 'network' } }, false)).toEqual(['GitLab: cannot be reached: check the network or VPN, then press ↻'])
  expect(firstRunLines({ inbox: { message: RAW, at: NOW, kind: 'failed' } }, false)).toEqual([`Inbox: ${CLEAN}`])
  // Once something has been read the pane has cards to show and the footer says the rest.
  expect(firstRunLines(failures, true)).toEqual([])
  const unread = { fetchedAt: null, attemptedAt: NOW, error: 'x', hosts: {}, failures: 1, ticketsAt: null, usualAt: null }
  expect(modelOf([], { failures, poll: unread }).firstRun.length).toBe(2)
})

/** What the list draws: its rows, with their lines, faces, marks and the comment each quotes. */
const drawnRows = (cards: MrCard[]) => {
  const model = modelOf(cards, { expanded: ['drafts'] }, () => 1)
  return { session: model.session, mine: model.mine.rows, drafts: model.drafts?.rows ?? [], more: model.mine.more, leftOut: model.leftOut }
}

test("the Mine tab and the repos count the same MRs, and this session's, the ready, the parked and the drafts add up to them", () => {
  const countOf = (label: string | undefined) => Number(/(\d+)$/u.exec(label ?? '')?.[1] ?? NaN)
  fc.assert(
    fc.property(fc.array(readCardArb, { maxLength: 8 }), fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }), (cards, isPinned) => {
      // One card to a key, and a pin's key that of its card, as the list holds them.
      // A third of them in a second repo, so the repos are offered.
      const full = cards.map((one, i) => {
        const path = i % 3 === 0 ? 'g/q' : one.path
        return { ...one, path, project: projectOf(one.host, path), repo: { ...one.repo, name: path }, iid: one.iid + 100 * i, key: cardKey(one.host, path, one.iid + 100 * i) }
      })
      const pinned = full.filter((_, i) => isPinned[i] === true).map(card => ({ url: card.url, host: card.host, path: card.path, iid: card.iid, origin: 'watched' as const }))
      const model = modelOf(full, { pinned, expanded: ['drafts', 'parked', 'more', 'others'] }, () => 1)
      expect(model.session.length).toBe(pinned.filter(pin => full.some(card => card.key === pinKey(pin) && !hasLeft(card))).length)
      const tab = countOf(model.tabs.mine)
      // All counts nothing the tab beside it does not; the repos it offers add up to the tab, and with one there is none.
      const [all, ...each] = model.repos?.choices ?? []
      expect(all?.label ?? 'All').toBe('All')
      expect(each.length !== 1).toBe(true)
      expect(each.reduce((sum, repo) => sum + countOf(repo.label), 0)).toBe(model.repos !== null ? tab : 0)
      expect(new Set(full.filter(card => !hasLeft(card)).map(card => card.project)).size > 1).toBe(model.repos !== null)
      expect(model.session.length + countOf(model.mine.heading) + countOf(model.parked?.label ?? '0') + countOf(model.drafts?.label ?? '0')).toBe(tab)
      // Folded, the one line counts all but this session's; with nothing of this session's, nothing folds.
      const folded = modelOf(full, { pinned }, () => 1).others
      expect(folded === null).toBe(model.session.length === 0 || model.session.length === tab)
      expect(model.session.length + Number(/(\d+) others?/u.exec(folded?.label ?? `${tab - model.session.length} others`)?.[1])).toBe(tab)
    })
  )
})

const pinOf = (card: MrCard, origin: 'raised' | 'watched' = 'watched') => ({ url: card.url, host: card.host, path: card.path, iid: card.iid, origin })

test('with this session holding MRs, the rest fold to one line counting them, what can merge and their news; a picked repo shows its MRs', () => {
  const failing = (iid: number) => toCard(HOST, rawMr(iid, { headPipeline: pipe('FAILED') }))
  const [held, other, news] = [failing(21), failing(22), failing(23)]
  const cards = [held, other, news, toCard(HOST, rawMr(24, { headPipeline: pipe('FAILED'), project: project('g/q') }))]
  const pinned = [pinOf(held)]
  // News from outside Mine is not counted among the folded.
  const folded = modelOf(cards, { pinned, news: { count: 2, keys: [news.key, 'gitlab.example.com/other/repo!9'] } })
  expect(folded.session.map(row => row.key)).toEqual([held.key])
  expect(folded.others).toEqual({ label: '▸ 3 others · 1 new', isOpen: false })
  // One GitLab says can merge is work to finish, so the folded line says so, news or not.
  const mergeable = { ...toCard(HOST, rawMr(25, { approvalsLeft: 0, headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays() }
  expect(modelOf([...cards, mergeable], { pinned, news: { count: 1, keys: [news.key] } }).others?.label).toBe('▸ 4 others · 1 can merge · 1 new')
  expect(folded.mine.rows).toEqual([])
  const opened = modelOf(cards, { pinned, expanded: ['others'] })
  expect(opened.others?.label).toBe('▾ 3 others')
  expect(opened.mine.rows.map(row => row.key)).toContain(other.key)
  // The line that says rows were left out sends the person to a repo, which shows them unfolded.
  const picked = modelOf(cards, { pinned, repoFilter: held.project })
  expect(picked.others).toBeNull()
  expect(picked.mine.rows).toHaveLength(2)
  expect(modelOf(cards).others).toBeNull()
})

const landedOf = (iid: number, over: Partial<Landed> = {}): Landed => ({
  host: HOST,
  path: 'g/p',
  iid,
  title: `feat: thing ${iid}`,
  url: `https://${HOST}/g/p/-/merge_requests/${iid}`,
  mergedAt: NOW - 3_600_000,
  targetBranch: 'main',
  sha: 'a'.repeat(40),
  build: { status: 'success', url: `https://${HOST}/g/p/-/pipelines/${iid}0` },
  checkedAt: NOW,
  hasFailed: false,
  ...over,
})

test("the user's merged MRs fold last in Mine without joining its count, its folds or its order, and only Mine draws them", () => {
  const [held, other] = [toCard(HOST, rawMr(21, { headPipeline: pipe('FAILED') })), toCard(HOST, rawMr(22, { headPipeline: pipe('SUCCESS') }))]
  const cards = [held, other]
  const landed = [landedOf(31), landedOf(32, { build: { status: 'failed', url: `https://${HOST}/g/p/-/pipelines/320` } })]
  const plain = modelOf(cards)
  const folded = modelOf(cards, { landed })
  expect(folded.merged).toEqual({ label: '▸ 2 merged · 1 build ✗', isOpen: false, rows: [] })
  // Not cards: what counts and orders the list does not see them.
  expect(folded.tabs.mine).toBe(plain.tabs.mine)
  expect(folded.mine).toEqual(plain.mine)
  // Its own fold, which the fold of the others neither holds nor opens.
  const pinned = [pinOf(held)]
  expect(modelOf(cards, { landed, pinned }).others).toMatchObject({ isOpen: false })
  expect(modelOf(cards, { landed, pinned }).merged?.label).toBe('▸ 2 merged · 1 build ✗')
  expect(modelOf(cards, { landed, expanded: ['merged'] }).merged).toMatchObject({ label: '▾ 2 merged', isOpen: true })
  expect(modelOf(cards, { landed, expanded: ['merged'] }).merged?.rows).toHaveLength(2)
  expect(modelOf(cards, { landed, view: 'inbox' }).merged).toBeNull()
  expect(modelOf(cards, { landed, view: 'reading' }).merged).toBeNull()
  expect(plain.merged).toBeNull()
})

test('an open merged section leaves the list less room, by what its rows may take, and a folded one leaves it all', () => {
  const cards = [51, 52, 53, 54, 55].map(iid => toCard(HOST, rawMr(iid)))
  const landed = [landedOf(61), landedOf(62)]
  // Room for four cards of 1,000 and the two merged rows' room besides, so opening them takes exactly that.
  const room = 4_000 + 2 * MERGED_ROW_SIZE
  const drawn = (over: Partial<PaneInput>) => modelOf(cards, { landed, ...over }, () => 1_000, room).mine.rows.filter(row => row.fit.isDrawn).length
  expect(drawn({})).toBe(5)
  expect(drawn({ expanded: ['merged'] })).toBe(4)
  // Nothing to say, nothing taken.
  expect(drawn({ landed: [], expanded: ['merged'] })).toBe(5)
})

test('an MR the list still draws is not also said merged, and the section follows the repo picked as the list does', () => {
  const [here, there] = [toCard(HOST, rawMr(41)), toCard(HOST, rawMr(42, { project: project('g/q') }))]
  const landed = [landedOf(41), landedOf(43), landedOf(44, { path: 'g/q' })]
  const open = (over: Partial<PaneInput> = {}) => modelOf([here, there], { landed, expanded: ['merged'], ...over }).merged?.rows.map(row => row.key)
  expect(open()).toEqual([cardKey(HOST, 'g/p', 43), cardKey(HOST, 'g/q', 44)])
  expect(open({ repoFilter: projectOf(HOST, 'g/q') })).toEqual([cardKey(HOST, 'g/q', 44)])
  // A pick that no longer narrows the list (its repo has no MR left to draw) narrows nothing, here as there.
  expect(modelOf([here], { landed, expanded: ['merged'], repoFilter: projectOf(HOST, 'g/q') }).merged?.rows.map(row => row.key)).toEqual([
    cardKey(HOST, 'g/p', 43),
    cardKey(HOST, 'g/q', 44),
  ])
})

test('a search lists what matches in place of the list, past the repo picked and every fold, with no picker while it is on', () => {
  const inRepo = (path: string, iid: number, over: Partial<Mr> = {}) => toCard(HOST, rawMr(iid, { project: project(path), ...over }))
  const pinnedHere = inRepo('g/web', 1, { title: 'feat: [ABC-123] Order history' })
  const parked = inRepo('g/web', 512, { title: 'fix: Order totals', updatedAt: '2026-10-01T15:00:00Z', headPipeline: null })
  const draft = inRepo('g/api', 7, { title: 'Draft: Order export', draft: true })
  const other = inRepo('g/api', 8, { title: 'chore: Bump Node' })
  const cards = [pinnedHere, parked, draft, other]
  const folded = { pinned: [pinOf(pinnedHere)], repoFilter: projectOf(HOST, 'g/api') }
  const model = modelOf(cards, { ...folded, search: 'order' })
  expect(model.found?.heading).toBe('Found · 3')
  expect(model.found?.rows.map(row => row.key).toSorted()).toEqual([pinnedHere.key, parked.key, draft.key].toSorted())
  expect(model.found?.rows.every(row => row.fit.isDrawn)).toBe(true)
  // Found in any repo, a card names its repo as with none picked: all but the home repo of this session's MRs.
  expect(model.found?.rows.map(row => [row.key, row.repo?.text ?? null])).toContainEqual([draft.key, '📁 api'])
  expect(model.found?.rows.map(row => [row.key, row.repo?.text ?? null])).toContainEqual([parked.key, null])
  // What the list would draw is not built; the picker, which a search looks past, is not drawn.
  expect(model.session).toEqual([])
  expect(model.repos).toBeNull()
  expect(modelOf(cards, { ...folded, search: '!512' }).found?.rows.map(row => row.key)).toEqual([parked.key])
  expect(modelOf(cards, { ...folded, search: 'abc123' }).found?.rows.map(row => row.key)).toEqual([pinnedHere.key])
  expect(modelOf(cards, { search: 'zebra' }).found).toMatchObject({ heading: 'Found · 0', isEmpty: true, rows: [] })
  // No search, or one of nothing to look for, is the list as it was; the inbox and an MR's page never search.
  for (const over of [{ search: '' }, { search: ' !- ' }, { search: 'order', view: 'inbox' as const }, { search: 'order', view: 'reading' as const }]) {
    expect(modelOf(cards, { ...folded, ...over }).found).toBeNull()
  }
  expect(modelOf(cards, folded).repos).not.toBeNull()
  // Rows a search leaves out are counted, with no word of a picker that is not drawn.
  expect(modelOf(cards, { search: 'order' }, () => 1_000, 1_500).leftOut).toBe('2 more MRs left out to stay within what the app draws.')
})

test('MRs a search finds that match as well come in the order the list puts them, most pressing first', () => {
  const plain = toCard(HOST, rawMr(1, { title: 'Retry one', headPipeline: pipe('SUCCESS') }))
  const failing = toCard(HOST, rawMr(2, { title: 'Retry two', headPipeline: pipe('FAILED') }))
  const ready = { ...toCard(HOST, rawMr(3, { title: 'Retry three', headPipeline: pipe('SUCCESS') })), mergeStatus: gitlabSays() }
  const cards = [plain, failing, ready]
  const listed = modelOf(cards).mine.rows.map(row => row.key)
  expect(listed).not.toEqual(cards.map(card => card.key))
  expect(modelOf(cards, { search: 'retry' }).found?.rows.map(row => row.key)).toEqual(listed)
})

test("a search finds the user's merged MRs and others' in the inbox as links, leaving the cards the room their rows take", () => {
  const cards = [51, 52, 53, 54, 55].map(iid => toCard(HOST, rawMr(iid, { title: `fix: Retry ${iid}` })))
  const landed = [landedOf(61, { title: 'fix: Retry payments' }), landedOf(62, { title: 'feat: Other' })]
  const inbox: InboxMr[] = [
    { host: HOST, path: 'g/p', iid: 71, title: 'Retry the queue', url: `https://${HOST}/g/p/-/merge_requests/71`, author: 'sam', authorName: 'Sam', isMine: false },
  ].map(each => ({ ...each, state: 'opened', isDraft: false, inQueue: false, isFollowed: false, cutoff: null, signals: [] }))
  const model = modelOf(cards, { landed, inbox, search: 'retry', expanded: ['merged'] }, () => 1_000, 2 * MERGED_ROW_SIZE + 3_500)
  expect(model.found?.heading).toBe('Found · 7')
  expect(model.found?.merged.map(row => row.key)).toEqual([cardKey(HOST, 'g/p', 61)])
  expect(model.found?.inbox).toEqual([
    {
      key: cardKey(HOST, 'g/p', 71),
      boxKey: `found-${shortHash(cardKey(HOST, 'g/p', 71))}`,
      mr: { href: `https://${HOST}/g/p/-/merge_requests/71`, text: '🔀 !71 Retry the queue' },
      about: 'p · Sam',
    },
  ])
  // The merged section is what the search found of it, so it is not drawn again below.
  expect(model.merged).toBeNull()
  // Two link rows take what two merged rows do, leaving three cards of 1,000.
  expect(model.found?.rows.filter(row => row.fit.isDrawn)).toHaveLength(3)
  expect(model.leftOut).toBe('2 more MRs left out to stay within what the app draws.')
})

test('the repo filter is 📁 with All and each repo with its count, the picked one current: one repo, or a pick whose MRs are gone, filters nothing', () => {
  const inRepo = (path: string, iid: number) => toCard(HOST, rawMr(iid, { project: project(path) }))
  const lone = inRepo('g/billing-api', 1)
  const cards = [lone, inRepo('g/storefront', 2), inRepo('g/billing-api', 3), inRepo('g/infra', 4)]
  const billing = projectOf(HOST, 'g/billing-api')
  const all = modelOf(cards).repos
  expect(all?.choices).toEqual([
    { value: REPO_ALL, label: 'All' },
    { value: billing, label: 'billing-api · 2' },
    { value: projectOf(HOST, 'g/storefront'), label: 'storefront · 1' },
    { value: projectOf(HOST, 'g/infra'), label: 'infra · 1' },
  ])
  expect(all?.value).toBe(REPO_ALL)
  // The repo's own mark, as on a card's repo link, says what is picked between, so All needs no word for it.
  expect(all?.mark).toBe('📁')
  // A pick is the repo itself, All none; the list narrows to the picked repo.
  expect(pickedRepo(REPO_ALL)).toBe('')
  expect(pickedRepo(billing)).toBe(billing)
  const picked = modelOf(cards, { repoFilter: billing })
  expect(picked.repos?.value).toBe(billing)
  expect(picked.mine.rows.map(row => row.key).toSorted()).toEqual([lone.key, cardKey(HOST, 'g/billing-api', 3)])
  // A pick whose MRs have all gone shows every MR under All, so the filter never hides the list with nothing to clear it.
  const gone = modelOf(cards, { repoFilter: projectOf(HOST, 'g/merged-away') })
  expect(gone.repos?.value).toBe(REPO_ALL)
  expect(gone.mine.rows).toHaveLength(4)
  // One repo leaves nothing to pick between: no filter, and a pick kept from when there were more neither narrows nor unfolds.
  const alone = [lone, inRepo('g/billing-api', 3)]
  const kept = modelOf(alone, { repoFilter: billing, pinned: [pinOf(lone)] })
  expect(kept.repos).toBeNull()
  expect(kept.others?.label).toBe('▸ 1 other')
  // Rows left out send the person to a repo only when there is one to pick, and none is picked already.
  expect(modelOf(cards, { repoFilter: billing }, () => 1_000, 0).leftOut).toBe('2 more MRs left out to stay within what the app draws.')
  expect(modelOf(alone, {}, () => 1_000, 0).leftOut).toBe('2 more MRs left out to stay within what the app draws.')
  expect(modelOf(cards, {}, () => 1_000, 0).leftOut).toBe('4 more MRs left out to stay within what the app draws; pick a repo above to see them.')
})

test('a ready MR untouched for a week parks until its pipeline runs or it has news; a draft stays with the drafts', () => {
  const old = '2026-10-10T15:00:00Z'
  const untouched = (iid: number, over: Parameters<typeof rawMr>[1] = {}) =>
    toCard(HOST, rawMr(iid, { updatedAt: old, headPipeline: pipe('FAILED', { startedAt: old, finishedAt: old }), ...over }))
  const stale = untouched(31)
  const spoken = untouched(32)
  // GitLab leaves the updated time alone when a pipeline runs, so a pipeline that just failed counts as a move.
  const rerun = untouched(35, { headPipeline: pipe('FAILED') })
  const fresh = toCard(HOST, rawMr(33))
  const draft = untouched(34, { draft: true })
  const model = modelOf([stale, spoken, rerun, fresh, draft], { news: { count: 1, keys: [spoken.key] } })
  expect(new Set(model.mine.rows.map(row => row.key))).toEqual(new Set([fresh.key, spoken.key, rerun.key]))
  expect(model.parked).toEqual({ label: '▸ Parked, untouched for a week · 1', isOpen: false, rows: [] })
  expect(model.drafts?.label).toBe('▸ Drafts · 1')
  // With every ready MR parked, Ready does not say nothing is open.
  const allParked = modelOf([stale], { expanded: ['parked'] })
  expect(allParked.parked?.rows.map(row => row.key)).toEqual([stale.key])
  expect(allParked.mine.isEmpty).toBe(false)
})

test("this session's MRs keep the order they came in; one it raised has no unpin, so its wakes cannot be dropped by a press", () => {
  const first = toCard(HOST, rawMr(41))
  const second = toCard(HOST, rawMr(42))
  const third = toCard(HOST, rawMr(43, { headPipeline: pipe('FAILED') }))
  const cards = [first, second, third]
  const pinned = [pinOf(first, 'raised'), pinOf(third), pinOf(second)]
  const model = modelOf(cards, { pinned })
  // The failing one would rank first; the person's order stands instead.
  expect(model.session.map(row => row.mr.text)).toEqual(['🔀 !41', '🔀 !43', '🔀 !42'])
  expect(model.session.map(row => row.pin?.press ?? null)).toEqual([null, 'unpin', 'unpin'])
  expect(modelOf(cards).mine.rows.map(row => row.pin?.press)).toEqual(['pin', 'pin', 'pin'])
  // The press is a star, as anywhere else: filled on an MR pinned here, hollow on one that is not.
  expect(model.session.map(row => row.pin?.mark ?? null)).toEqual([null, '★', '★'])
  expect(modelOf(cards).mine.rows.map(row => row.pin?.mark)).toEqual(['☆', '☆', '☆'])
})

test('the list draws a shared slim card as it draws the whole one', () => {
  fc.assert(
    fc.property(fc.array(readCardArb, { maxLength: 6 }), cards => {
      // One card to a key, as the list holds them.
      const full = cards.map((one, i) => ({ ...one, key: `${one.key}-${i}`, iid: one.iid + 100 * i }))
      const whole = drawnRows(full)
      expect(whole.mine.length + whole.drafts.length).toBe(full.length)
      expect(drawnRows(full.map(slimCard))).toEqual(whole)
    })
  )
})
