import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  AgentRow,
  Board,
  Detail,
  DetailEntry,
  LastStep,
  View,
} from '../types'

const PANE = 'agents-watch'
const TITLE = 'Агенты'
const PERIOD_MS = 3000
const LIVE = ['pending', 'running', 'waiting', 'idle']
const CHUNK = 1024 * 1024
const SHOWN = 150

const EMPTY: Board = { now: 0, rows: [] }
const NO_STEPS: Record<string, LastStep> = {}
const NO_VIEW: View = { agentId: '' }
const NO_DETAIL: Detail = {
  agentId: '',
  entries: [],
  total: 0,
  prompt: '',
  report: '',
  error: '',
}

// Смени метку, когда меняются поля: значения прошлой версии переживают перезагрузку.
const board = atom({ plugin: 'agents-watch', key: 'board' } as const, EMPTY, {
  shape: 'board-1',
})
const steps = atom({ plugin: 'agents-watch', key: 'steps' } as const, NO_STEPS, {
  shape: 'steps-1',
})
const view = atom({ plugin: 'agents-watch', key: 'view' } as const, NO_VIEW, {
  shape: 'view-1',
})
const detail = atom({ plugin: 'agents-watch', key: 'detail' } as const, NO_DETAIL, {
  shape: 'detail-1',
})

const STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: 'ждёт запуска', color: 'inactive' },
  running: { text: 'работает', color: 'warning' },
  waiting: { text: 'ждёт', color: 'warning' },
  idle: { text: 'простаивает', color: 'inactive' },
  completed: { text: 'завершён', color: 'success' },
  failed: { text: 'упал', color: 'error' },
  killed: { text: 'остановлен', color: 'error' },
  gone: { text: 'завершён', color: 'success' },
}

const duration = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} ч ${minutes} мин`
  if (minutes > 0) return `${minutes} мин ${seconds} с`

  return `${seconds} с`
}

const clock = (at: number): string =>
  at > 0 ? new Date(at).toISOString().slice(11, 19) : '--:--:--'

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()

  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const clip = (text: string, max: number): string => {
  const trimmed = text.trim()

  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const field = (input: unknown, key: string): string => {
  if (!isRecord(input)) return ''
  const value = input[key]

  return typeof value === 'string' ? value : ''
}

// Что агент делает этим вызовом, одной короткой строкой.
const describe = (input: unknown): string => {
  const path = field(input, 'file_path') || field(input, 'path')
  const text =
    field(input, 'description') ||
    field(input, 'skill') ||
    (path === '' ? '' : path.split('/').slice(-2).join('/')) ||
    field(input, 'pattern') ||
    field(input, 'command') ||
    field(input, 'query')

  return oneLine(text, 90)
}

// Подробности вызова для детального вида: команда, путь, аргументы.
const explain = (input: unknown): string => {
  const command = field(input, 'command')
  if (command !== '') return clip(command, 400)
  const path = field(input, 'file_path') || field(input, 'path')
  if (path !== '') return path
  const args = field(input, 'args') || field(input, 'prompt') || field(input, 'message')

  return clip(args, 300)
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Байты из base64: встроенным разбором, а где его нет — своим.
const decodeBase64 = (text: string): Uint8Array => {
  const native = (
    Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array }
  ).fromBase64
  if (typeof native === 'function') return native.call(Uint8Array, text)
  const clean = text.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let acc = 0
  let bits = 0
  let at = 0
  for (let index = 0; index < clean.length; index += 1) {
    acc = ((acc << 6) | B64.indexOf(clean.charAt(index))) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at] = (acc >> bits) & 255
      at += 1
    }
  }

  return out
}

const isLiveRow = (row: AgentRow): boolean => LIVE.includes(row.status)

// Задача, к которой относится агент: вверх по родителям до того, кого запустил основной диалог.
const rootOf = (row: AgentRow, byId: Map<string, AgentRow>): AgentRow => {
  let at = row
  for (let depth = 0; depth < 8; depth += 1) {
    const up =
      at.parentId === undefined || at.parentId === ''
        ? undefined
        : byId.get(at.parentId)
    if (up === undefined) return at
    at = up
  }

  return at
}

// Запись хода работы агента читается по мере роста: помним, докуда дочитали.
type Trail = {
  offset: number
  isSkipping: boolean
  entries: DetailEntry[]
  byTool: Map<string, DetailEntry>
  prompt: string
  report: string
}

const trails = new Map<string, Trail>()
const loading = new Set<string>()

const absorb = (trail: Trail, line: string): boolean => {
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) {
    return false
  }
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return false
  }
  if (!isRecord(row) || !isRecord(row.message)) return false
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) || 0 : 0
  const content = row.message.content

  if (row.type === 'user') {
    if (typeof content === 'string') {
      if (trail.prompt === '') {
        trail.prompt = clip(content, 1200)
      } else {
        trail.entries.push({
          at,
          kind: 'inbox',
          title: 'Сообщение агенту',
          body: clip(content, 700),
          isFailed: false,
        })
      }

      return true
    }
    if (!Array.isArray(content)) return false
    let isChanged = false
    for (const block of content) {
      if (
        isRecord(block) &&
        block.type === 'tool_result' &&
        block.is_error === true &&
        typeof block.tool_use_id === 'string'
      ) {
        const entry = trail.byTool.get(block.tool_use_id)
        if (entry !== undefined) {
          entry.isFailed = true
          isChanged = true
        }
      }
    }

    return isChanged
  }

  if (row.type !== 'assistant' || !Array.isArray(content)) return false
  let isChanged = false
  for (const block of content) {
    if (!isRecord(block)) continue
    if (block.type === 'text' && typeof block.text === 'string') {
      if (block.text.trim() === '') continue
      trail.report = clip(block.text, 12000)
      trail.entries.push({
        at,
        kind: 'text',
        title: '',
        body: clip(block.text, 900),
        isFailed: false,
      })
      isChanged = true
    }
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      const summary = describe(block.input)
      const body = explain(block.input)
      const entry: DetailEntry = {
        at,
        kind: 'tool',
        title: summary === '' ? block.name : `${block.name} — ${summary}`,
        body: oneLine(body, 90) === summary ? '' : body,
        isFailed: false,
      }
      trail.entries.push(entry)
      if (typeof block.id === 'string') trail.byTool.set(block.id, entry)
      isChanged = true
    }
  }

  return isChanged
}

const loadDetail = async ($: EngineInterface, agentId: string) => {
  if (agentId === '' || loading.has(agentId)) return
  loading.add(agentId)
  try {
    const { transcriptPath } = await $.session.info()
    const path = `${transcriptPath.replace(/\.jsonl$/, '')}/subagents/agent-${agentId}.jsonl`
    let trail = trails.get(agentId)
    const { size } = await $.fs.stat(path)
    if (trail === undefined || size < trail.offset) {
      trail = {
        offset: 0,
        isSkipping: false,
        entries: [],
        byTool: new Map(),
        prompt: '',
        report: '',
      }
      trails.set(agentId, trail)
    }
    let isChanged = false
    for (let round = 0; round < 16 && trail.offset < size; round += 1) {
      const length = Math.min(CHUNK, size - trail.offset)
      const { base64 } = await $.fs.read(path, {
        as: 'bytes',
        offset: trail.offset,
        length,
      })
      const bytes = decodeBase64(base64)
      const end = bytes.lastIndexOf(10)
      if (end < 0) {
        // Строка длиннее куска: пропускаем её целиком. Короткий хвост — ещё пишется.
        if (bytes.length < CHUNK) break
        trail.offset += bytes.length
        trail.isSkipping = true
        continue
      }
      const lines = new TextDecoder().decode(bytes.subarray(0, end + 1)).split('\n')
      trail.offset += end + 1
      if (trail.isSkipping) {
        lines.shift()
        trail.isSkipping = false
      }
      for (const line of lines) {
        if (line !== '' && absorb(trail, line)) isChanged = true
      }
    }
    const loaded = trail
    await update($, detail, old =>
      old.agentId === agentId && old.error === '' && !isChanged && old.total > 0
        ? old
        : {
            agentId,
            entries: loaded.entries.slice(-SHOWN).map(entry => ({ ...entry })),
            total: loaded.entries.length,
            prompt: loaded.prompt,
            report: loaded.report,
            error: '',
          },
    )
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    await update($, detail, () => ({ ...NO_DETAIL, agentId, error: oneLine(text, 200) }))
  } finally {
    loading.delete(agentId)
  }
}

let isTicking = false

const refresh = async ($: EngineInterface) => {
  const [list, now] = await Promise.all([$.agent.list(), $.clock.now()])
  const seen = new Map(list.map(one => [one.id, one]))

  await update($, board, old => {
    const known = new Set(old.rows.map(row => row.id))
    const kept: AgentRow[] = old.rows.map(row => {
      const one = seen.get(row.id)
      // Движок убрал запись: агент закончил, держим последнее, что знали.
      if (one === undefined) {
        const isLive = LIVE.includes(row.status)

        return {
          ...row,
          status: isLive ? 'gone' : row.status,
          endTime: row.endTime || now,
        }
      }
      const isLive = LIVE.includes(one.status)

      return {
        ...row,
        description: one.description,
        parentId: one.parentId ?? '',
        status: one.status,
        label: one.label,
        tokenCount: one.tokenCount,
        endTime: isLive ? 0 : row.endTime || now,
      }
    })
    const added: AgentRow[] = list
      .filter(one => !known.has(one.id))
      .map(one => ({
        id: one.id,
        description: one.description,
        parentId: one.parentId ?? '',
        status: one.status,
        label: one.label,
        startTime: one.startTime,
        endTime: LIVE.includes(one.status) ? 0 : now,
        tokenCount: one.tokenCount,
      }))

    return { now, rows: [...kept, ...added].slice(-60) }
  })

  const { agentId } = await read($, view)
  if (agentId !== '') await loadDetail($, agentId)
}

const tick = ($: EngineInterface) => {
  if (isTicking) return
  isTicking = true
  void refresh($).catch(() => undefined)
  $.clock.every(PERIOD_MS, () => {
    void refresh($).catch(() => undefined)
  })
}

const openDetail = async ($: EngineInterface, agentId: string) => {
  await update($, view, () => ({ agentId }))
  await loadDetail($, agentId)
}

const closeDetail = async ($: EngineInterface) => {
  await update($, view, () => NO_VIEW)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'agents-watch',
      description: 'Показать панель с ходом работы фоновых агентов',
    })
    void $.ui.open({ id: PANE, title: TITLE })
    tick($)

    return next(e)
  })

  on('command.run', { command: 'agents-watch' }, async $ => {
    tick($)
    await refresh($).catch(() => undefined)
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: 'Панель агентов открыта.' }
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      try {
        const at = await $.clock.now()
        const info = describe(e)
        await update($, steps, old => ({
          ...old,
          [id]: {
            tool: e.tool,
            detail: info,
            count: (old[id]?.count ?? 0) + 1,
            at,
            log: [...(old[id]?.log ?? []), { at, tool: e.tool, detail: info }].slice(-40),
          },
        }))
      } catch {
        // Панель не должна мешать вызову инструмента.
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const { now, rows } = await read($, board)
    const last = await read($, steps)
    const { agentId } = await read($, view)
    const byId = new Map(rows.map(row => [row.id, row]))
    const picked = agentId === '' ? undefined : byId.get(agentId)

    if (picked !== undefined) {
      const loaded = await read($, detail)
      const isLoaded = loaded.agentId === picked.id
      const isLive = isLiveRow(picked)
      const status = STATUS[picked.status] ?? { text: picked.status, color: 'text' }
      const spent = duration((isLive ? now : picked.endTime || now) - picked.startTime)
      const parent =
        picked.parentId === undefined || picked.parentId === ''
          ? undefined
          : byId.get(picked.parentId)
      const nested = rows
        .filter(row => row.parentId === picked.id)
        .sort((a, b) => a.startTime - b.startTime)
      const entries = isLoaded ? [...loaded.entries].reverse() : []
      const fallback = [...(last[picked.id]?.log ?? [])].reverse()
      const failed = entries.filter(entry => entry.isFailed).length

      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <Button key="back" variant="secondary" onPress={() => closeDetail($)}>
              ← К списку
            </Button>
            {parent !== undefined && (
              <Button
                key={`up-${parent.id}`}
                plain
                onPress={() => openDetail($, parent.id)}
              >
                {`↑ ${parent.description}`}
              </Button>
            )}
          </Box>
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1}>
              <Text bold>{picked.description}</Text>
              <Text color={status.color}>{status.text}</Text>
              <Text dimColor>{spent}</Text>
            </Box>
            <Text dimColor>
              начат {clock(picked.startTime)} UTC ·{' '}
              {Math.round(picked.tokenCount / 1000)} тыс. токенов
              {isLoaded && loaded.error === ''
                ? ` · записей в ходе работы ${loaded.total}`
                : ''}
              {failed > 0 ? ` · шагов с ошибкой ${failed}` : ''}
            </Text>
          </Box>
          {nested.length > 0 && (
            <Box flexDirection="column">
              <Text bold>Вложенные агенты</Text>
              {nested.map(child => {
                const childStatus = STATUS[child.status] ?? {
                  text: child.status,
                  color: 'text',
                }

                return (
                  <Box key={child.id} flexDirection="row" gap={1}>
                    <Button
                      key={`open-${child.id}`}
                      plain
                      onPress={() => openDetail($, child.id)}
                    >
                      {`↳ ${child.description}`}
                    </Button>
                    <Text color={childStatus.color}>{childStatus.text}</Text>
                    <Text dimColor>
                      {duration(
                        (isLiveRow(child) ? now : child.endTime || now) -
                          child.startTime,
                      )}
                    </Text>
                  </Box>
                )
              })}
            </Box>
          )}
          {isLoaded && loaded.prompt !== '' && (
            <Box flexDirection="column">
              <Text bold>Задание</Text>
              <Text dimColor wrap="wrap" maxLines={8}>
                {loaded.prompt}
              </Text>
            </Box>
          )}
          {isLoaded && !isLive && loaded.report !== '' && (
            <Box flexDirection="column">
              <Text bold>Итоговый отчёт</Text>
              <Text wrap="wrap">{loaded.report}</Text>
            </Box>
          )}
          {!isLoaded && <Text dimColor>Загружаю ход работы…</Text>}
          {isLoaded && loaded.error !== '' && (
            <Box flexDirection="column">
              <Text color="warning" wrap="wrap">
                Запись хода работы не прочиталась: {loaded.error}
              </Text>
              <Text bold>Шаги, замеченные панелью</Text>
              {fallback.length === 0 && <Text dimColor>Шагов пока нет.</Text>}
              {fallback.map(step => (
                <Text wrap="truncate-end">
                  {clock(step.at)} {step.tool}
                  {step.detail === '' ? '' : ` — ${step.detail}`}
                </Text>
              ))}
            </Box>
          )}
          {isLoaded && loaded.error === '' && (
            <Box flexDirection="column">
              <Text bold>
                Ход работы, новое сверху, время UTC
                {loaded.total > entries.length
                  ? ` (последние ${entries.length} из ${loaded.total})`
                  : ''}
              </Text>
              {entries.length === 0 && <Text dimColor>Записей пока нет.</Text>}
              {entries.map(entry => (
                <Box flexDirection="column" marginTop={entry.kind === 'tool' ? 0 : 1}>
                  {entry.kind === 'tool' && (
                    <Box flexDirection="row" gap={1}>
                      <Text dimColor>{clock(entry.at)}</Text>
                      <Text wrap="truncate-end">{entry.title}</Text>
                      {entry.isFailed && <Text color="error">ошибка</Text>}
                    </Box>
                  )}
                  {entry.kind === 'tool' && entry.body !== '' && (
                    <Box paddingLeft={2}>
                      <Text dimColor mono wrap="wrap" maxLines={3}>
                        {entry.body}
                      </Text>
                    </Box>
                  )}
                  {entry.kind !== 'tool' && (
                    <Text dimColor>
                      {clock(entry.at)}{' '}
                      {entry.kind === 'inbox' ? entry.title : 'Агент пишет'}
                    </Text>
                  )}
                  {entry.kind !== 'tool' && (
                    <Box paddingLeft={2} marginBottom={1}>
                      <Text wrap="wrap" maxLines={12}>
                        {entry.body}
                      </Text>
                    </Box>
                  )}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )
    }

    const groups = rows
      .filter(row => rootOf(row, byId).id === row.id)
      .map(root => {
        const nested = rows
          .filter(row => row.id !== root.id && rootOf(row, byId).id === root.id)
          .sort((a, b) => a.startTime - b.startTime)

        return {
          root,
          nested,
          isLive: isLiveRow(root) || nested.some(isLiveRow),
        }
      })
      .sort(
        (a, b) =>
          Number(b.isLive) - Number(a.isLive) ||
          a.root.startTime - b.root.startTime,
      )
    const live = groups.filter(group => group.isLive).length

    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          {groups.length === 0
            ? 'Агентов пока нет.'
            : `Работает ${live} из ${groups.length} · нажмите на задачу, чтобы увидеть подробности`}
        </Text>
        {groups.map(({ root: row, nested, isLive: isGroupLive }) => {
          const isLive = isLiveRow(row)
          const status = STATUS[row.status] ?? { text: row.status, color: 'text' }
          const step = last[row.id]
          const spent = duration((isLive ? now : row.endTime || now) - row.startTime)
          const summary = oneLine(row.label, 160)
          const running = nested.filter(isLiveRow)
          const finished = nested.length - running.length

          return (
            <Box key={row.id} flexDirection="column">
              <Box flexDirection="row" gap={1}>
                <Button
                  key={`open-${row.id}`}
                  plain
                  dimColor={!isGroupLive}
                  onPress={() => openDetail($, row.id)}
                >
                  {row.description}
                </Button>
                <Text color={status.color}>{status.text}</Text>
                <Text dimColor>{spent}</Text>
              </Box>
              {step !== undefined && (
                <Text dimColor={!isLive} wrap="truncate-end">
                  {isLive ? 'сейчас' : 'последнее'}: {step.tool}
                  {step.detail === '' ? '' : ` — ${step.detail}`}
                </Text>
              )}
              <Text dimColor>
                {step === undefined ? '' : `шагов ${step.count}`}
                {step !== undefined && isLive
                  ? `, ${duration(now - step.at)} назад`
                  : ''}
                {step === undefined ? '' : ' · '}
                {Math.round(row.tokenCount / 1000)} тыс. токенов
              </Text>
              {summary !== '' && summary !== row.description && (
                <Text dimColor wrap="wrap" maxLines={2}>
                  {summary}
                </Text>
              )}
              {running.map(child => {
                const childStatus = STATUS[child.status] ?? {
                  text: child.status,
                  color: 'text',
                }
                const childStep = last[child.id]

                return (
                  <Box key={child.id} flexDirection="column" paddingLeft={2}>
                    <Box flexDirection="row" gap={1}>
                      <Button
                        key={`open-${child.id}`}
                        plain
                        onPress={() => openDetail($, child.id)}
                      >
                        {`↳ ${child.description}`}
                      </Button>
                      <Text color={childStatus.color}>{childStatus.text}</Text>
                      <Text dimColor>{duration(now - child.startTime)}</Text>
                    </Box>
                    {childStep !== undefined && (
                      <Text dimColor wrap="truncate-end">
                        сейчас: {childStep.tool}
                        {childStep.detail === '' ? '' : ` — ${childStep.detail}`}
                      </Text>
                    )}
                  </Box>
                )
              })}
              {finished > 0 && (
                <Text dimColor>вложенных агентов завершено: {finished}</Text>
              )}
            </Box>
          )
        })}
      </Box>
    )
  })
}
