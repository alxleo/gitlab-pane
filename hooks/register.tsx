import type { Register } from 'claude-code'

import { cleanDrawing } from './controls'
import { readHosts, readPoll, startData } from './data'
import { field, isFilled, text } from './decode'
import { messageOf } from './failure'
import { forgetProblems, problems, quietly, reported } from './failures'
import { drawn, forgetFound, forgetProbed } from './in-flight'
import { rememberLogs } from './job-failures'
import { hostsLine, namedHosts, parseHosts } from './hosts'
import { briefCommand, setFollow } from './inbox'
import { setMoveTargets } from './jira-mover'
import { TICK_MS } from './lease'
import { dotted, EMPTY, foreign, line, URL_ROOM } from './model-text'
import type { ModelLine } from './model-text'
import { mrUrls } from './mr-url'
import { drawPane } from './pane'
import { bandOf, forgetScrolling, noteRing, openInbox, openPane, readScrolling, stepRing } from './panes'
import { pin, refresh, step } from './poll'
import { rememberSettings } from './tokens'

// The engine reads a hook's matcher from literals and this file's consts only, so the pane's id lives here too.
export const PANE = 'gitlab-pane'
const TOOL = 'mcp__gitlab-pane__watch_mr'

/** A tool's answer: only lines from model-text.ts, so text from GitLab cannot reach the model raw. */
const answer = (result: ModelLine) => ({ result })
/** A tool's refusal, which the model reads as it reads an answer. */
const refusal = (deny: ModelLine) => ({ deny })

export const register: Register = (on, options) => {
  // What the pane last did, so /gitlab can say why it is blank. It lives here, in what this load of the mod owns, because the
  // render hook that keeps it may not write an atom (the engine denies a write while drawing); a reload starts it over.
  const health = { loadedAt: EMPTY, draws: 0, last: line`never asked to draw` }
  on('session.start', async ($, e, next) => {
    forgetProbed()
    const hosts = parseHosts(options.gitlabHosts)
    await Promise.all([
      startData($, options.jiraUrl, hosts),
      setMoveTargets($, options.jiraInReview, options.jiraOnMerge),
      setFollow($, options.inboxFollow),
      rememberSettings(options.gitlabTokens, hosts, namedHosts(options.gitlabHosts)[0]),
      rememberLogs($, options.failureLogs),
      forgetProblems($),
      forgetScrolling($),
    ])
    health.loadedAt = foreign(new Date(await $.clock.now()).toISOString().slice(11, 19))
    await $.command.register({
      name: 'gitlab',
      description: 'Open the GitLab pane: your open merge requests, their pipelines and reviewers',
    })
    await $.tool.register({
      name: 'watch_mr',
      description:
        'Pin a GitLab merge request to this session: answers its pipeline and merge blockers now and puts it at the top of the GitLab pane. It does not wake the session; an MR this session creates does, when its pipeline fails or it can merge.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'https://<host>/<project>/-/merge_requests/<iid>, on one of the GitLab hosts the settings name' } },
        required: ['url'],
      },
      isDeferred: false,
    })
    await $.command.register({
      name: 'mrs',
      description: 'Brief several GitLab MRs into this conversation, threads and all: /mrs <repo!iid …> or /mrs --rule <name>',
    })
    $.clock.every(TICK_MS, () => quietly($, step($), 'gitlab'))
    // Retires the separate reading pane an earlier version opened, under the plugin's old name; the app keeps a pane across reloads.
    quietly($, $.ui.close({ id: 'gitlab-ci-mr' }))
    // Opened unasked only where something draws it, or the engine logs the miss.
    if ((await $.session.surfaces()).length > 0) {
      await openPane($).catch(reported($, 'pane'))
    }
    // A start or a reload takes its part at once (the pane is open by now, or is not to be), so what is drawn first is a
    // snapshot of the leader's, or the leader's own first read, and not rows kept from an older version.
    quietly($, step($), 'gitlab')
    return next(e)
  })

  on('command.run', { command: 'mrs' }, async ($, e) => briefCommand($, e.args))

  // One line: the MRs belong in the pane. It still says enough to explain a pane that is blank or missing.
  on('command.run', { command: 'gitlab' }, async $ => {
    // Opening that throws is said as an opening refused: whoever asked is answered either way.
    const opened = await openPane($).catch((error: unknown) => ({ isPlaced: false as const, reason: messageOf(error) }))
    // Asked by hand, so a host that had no token is looked at again: glab may have signed in since.
    forgetFound()
    quietly($, refresh($), 'gitlab')
    const scrolling = await readScrolling($)
    const isGoingBackStuck = scrolling.goingBack !== '' && scrolling.goingBack !== 'done'
    const failures = await problems($)
    const hostLine = hostsLine((await readPoll($)).hosts)
    if (opened.isPlaced && !health.last.startsWith('threw') && scrolling.refused === '' && !isGoingBackStuck && failures.length === 0) {
      return { text: 'GitLab pane open' }
    }
    // Why the engine refused, and what a drawing threw, are not this code's words, so each goes in through `foreign`.
    return {
      text: dotted([
        opened.isPlaced ? line`GitLab pane open` : line`GitLab pane not placed: ${foreign(opened.reason, URL_ROOM)}`,
        line`${health.last} (${health.draws} draws since ${health.loadedAt} UTC)`,
        scrolling.refused !== '' ? line`last scroll refused: ${foreign(scrolling.refused, URL_ROOM)}` : EMPTY,
        isGoingBackStuck ? line`going back: ${foreign(scrolling.goingBack, URL_ROOM)}` : EMPTY,
        hostLine,
        ...failures,
      ]),
    }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const url = field(e, 'url')
    try {
      const result = await pin($, text(url), 'watched')
      quietly($, openPane($))
      return answer(result)
    } catch (error) {
      return refusal(foreign(messageOf(error), URL_ROOM))
    }
  })

  // An MR opened from this session is pinned as raised here, as the app picks up a GitHub PR; only those wake it. Once the
  // command has run, nothing here may throw: the hook's catch below runs the command again, which could open a second MR.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    const command = text(field(e, 'command'))
    if (!/\bmr create\b|merge_request\.create/u.test(command) || !isFilled(ran.text)) {
      return ran
    }
    const raise = async (output: string) => {
      const urls = new Set(output.match(mrUrls(await readHosts($))) ?? [])
      for (const url of urls) {
        await pin($, url, 'raised').catch(reported($, 'gitlab'))
      }
      if (urls.size > 0) {
        quietly($, openPane($))
      }
    }
    await raise(ran.text)
      .catch(reported($, 'gitlab'))
      .catch(() => undefined)
    return ran
  }).catch(($, e, next) => next(e))

  // On the inbox an arrow moves the focus ring a card at a time instead of scrolling a row; Enter presses the card's title.
  // Which scrolls are arrows is `arrowSteps` in inbox-ring.ts.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    const scroll = { isPerson: e.origin.kind === 'person', hasPointer: e.pointer !== undefined, by: e.by, bodyRows: e.bodyRows }
    return (await stepRing($, scroll)) ? {} : next(e)
  }).catch(($, e, next) => next(e))
  // Where the ring lands, the person's move or the mod's, so the next arrow knows where it is. Failing to note it costs
  // only that the next arrow starts from where the ring was before.
  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    if (moved.deny === undefined) {
      await noteRing($, e.element ?? '').catch(() => undefined)
    }
    return moved
  })

  // The band above the prompt, in every session: the inbox news while the pane's tabs do not say it. Otherwise the band is
  // passed on, so a survey or another mod has it. Pressed, it opens the pane on the Inbox tab.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const label = await bandOf($, e.props.hasSurvey)
    if (label === null) {
      return next(e)
    }
    const { Button, Text } = $.ui.resolve(e)
    return (
      <Button
        key="inbox-band"
        plain
        label={label}
        onPress={() =>
          quietly(
            $,
            openInbox($).then(() => step($)),
            'gitlab'
          )
        }
      >
        <Text color="warning">{label}</Text>
      </Button>
    )
  })

  // A drawing that throws says why in the pane, where the engine would only report it in the debug log.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    health.draws += 1
    try {
      const tree = cleanDrawing(await drawPane($, e))
      drawn(e.props.scroll.offset)
      health.last = line`drew ${JSON.stringify(tree).length} characters on ${e.surface}`
      return tree
    } catch (error) {
      const message = foreign(messageOf(error), URL_ROOM)
      health.last = line`threw on ${e.surface}: ${message}`
      const { Text } = $.ui.resolve(e)
      return <Text color="error">{`The GitLab pane failed to draw: ${message}`}</Text>
    }
  })
}
