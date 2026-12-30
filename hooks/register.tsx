import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  AgentRow,
  Board,
  Detail,
  DetailEntry,
  FlowTag,
  HistoryRow,
  JobNote,
  LastStep,
  TaskKind,
  TaskLog,
  TaskRow,
  TaskState,
  TodoNote,
  TurnEnd,
  View,
} from '../types'

const PANE = 'agents-watch'
const TITLE = 'Агенты'
const TASKS_PANE = 'agents-tasks'
const TASKS_TITLE = 'Задачи'
const PERIOD_MS = 3000
const LIVE = ['pending', 'running', 'waiting', 'idle']
const CHUNK = 1024 * 1024
const SHOWN = 150
const KEPT = 60
const KEPT_FLOW = 240
// Агент воркфлоу, чья запись хода работы молчит дольше, считается затихшим:
// самый долгий вызов инструмента (Bash) длится до десяти минут.
const QUIET_MS = 15 * 60 * 1000
// Последние строки записи ложатся на диск чуть позже конца хода.
const GRACE_MS = 10 * 1000
// Начало записи хода работы: по нему узнаётся время запуска агента.
const HEAD = 64 * 1024
const HEADS_PER_ROUND = 24
// История задач: сколько хранится между сессиями и сколько показано.
const HISTORY_KEY = 'history'
const HISTORY_KEPT = 200
const HISTORY_SHOWN = 50
const TODOS_KEPT = 200
const JOBS_KEPT = 100
const HARNESS = '[Workflow harness — '

const EMPTY: Board = { now: 0, rows: [] }
const NO_STEPS: Record<string, LastStep> = {}
const NO_VIEW: View = { agentId: '' }
const NO_FLOWS: Record<string, string> = {}
const NO_ENDS: Record<string, TurnEnd> = {}
const NO_TASKS: TaskLog = { todos: [], jobs: [] }
const NO_HISTORY: HistoryRow[] = []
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
  shape: 'board-2',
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
// Имя воркфлоу по идентификатору запуска.
const flows = atom({ plugin: 'agents-watch', key: 'flows' } as const, NO_FLOWS, {
  shape: 'flows-1',
})
// Когда и чем закончился ход агента: список движка агентов воркфлоу не называет.
const ends = atom({ plugin: 'agents-watch', key: 'ends' } as const, NO_ENDS, {
  shape: 'ends-1',
})

// Список дел и фоновые задачи, замеченные по вызовам инструментов.
const tasks = atom({ plugin: 'agents-watch', key: 'tasks' } as const, NO_TASKS, {
  shape: 'tasks-1',
})
// Копия истории из $.store: чтение её при отрисовке подписывает окно на изменения.
const history = atom({ plugin: 'agents-watch', key: 'history' } as const, NO_HISTORY, {
  shape: 'history-1',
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
  quiet: { text: 'нет активности', color: 'inactive' },
  replaced: { text: 'перезапущен', color: 'inactive' },
}

const TASK_STATE: Record<TaskState, { text: string; color: string }> = {
  pending: { text: 'ожидает', color: 'inactive' },
  running: { text: 'в работе', color: 'warning' },
  completed: { text: 'готово', color: 'success' },
  failed: { text: 'ошибка', color: 'error' },
  killed: { text: 'остановлена', color: 'error' },
  quiet: { text: 'нет активности', color: 'inactive' },
  lost: { text: 'не закончена до конца сессии', color: 'inactive' },
}

const TASK_KIND: Record<TaskKind, string> = {
  todo: 'список дел',
  agent: 'агент',
  workflow: 'воркфлоу',
  bash: 'команда',
  monitor: 'наблюдение',
}

const ENDED: TaskState[] = ['completed', 'failed', 'killed', 'lost']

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

// Пометка агента воркфлоу: имя воркфлоу, запуск и фаза — что известно.
const flowTag = (flow: FlowTag): string =>
  [flow.name, flow.runId, flow.phase === '' ? '' : `фаза ${flow.phase}`]
    .filter(part => part !== '')
    .join(' · ')

// Обвязка воркфлоу кладёт текст под своей шапкой, со сдвигом в два пробела.
const unframe = (text: string): string => {
  const cut = text.indexOf('\n')

  return cut < 0 ? '' : text.slice(cut + 1).replace(/^ {2}/gm, '')
}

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

// ── Задачи ─────────────────────────────────────────────────────────────────

const stamp = (at: number): string => {
  const iso = new Date(at).toISOString()

  return `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}`
}

// Название задачи уходит в историю на диск: похожее на ключ или пароль закрываем.
const safeTitle = (text: string): string =>
  oneLine(
    text
      .replace(/:\/\/[^\s/@]+@/g, '://***@')
      .replace(/(bearer\s+)\S+/gi, '$1***')
      .replace(
        /((?:token|secret|passw(?:or)?d|api[_-]?key|пароль|токен|ключ)["']?\s*[=:]\s*)\S+/gi,
        '$1***',
      )
      .replace(/\b(?:sk|pk|rk|glpat|xox[a-z])-[\w-]{10,}/g, '***')
      .replace(/\b(?:gh[a-z]|github_pat|npm|sk|pk|rk)_\w{16,}/g, '***')
      .replace(/\bAKIA\w{12,}|\beyJ[\w-]{10,}[\w.-]*|\b[a-f0-9]{32,}\b/gi, '***'),
    120,
  )

// Команда без описания: только имя программы — в аргументах бывают секреты.
const commandTitle = (e: unknown): string => {
  const said = safeTitle(field(e, 'description'))
  if (said !== '') return said
  const program = field(e, 'command').trim().split(/\s+/)[0] ?? ''

  return /^[\w./-]{1,60}$/.test(program)
    ? safeTitle(`${program} (без описания)`)
    : 'команда без описания'
}

const todoState = (status: string): TaskState => {
  if (status === 'completed') return 'completed'

  return status === 'in_progress' ? 'running' : 'pending'
}

// Пункт в новом состоянии: время ставится, когда панель увидела переход.
const moveTodo = (todo: TodoNote, state: TaskState, now: number): TodoNote => {
  if (todo.state === state) return todo
  // Закрытый пункт открыли снова — это новая работа, прошлая остаётся в истории.
  if (todo.state === 'completed') {
    return {
      ...todo,
      state,
      createdAt: now,
      startedAt: state === 'running' ? now : 0,
      endedAt: 0,
    }
  }

  return {
    ...todo,
    state,
    startedAt: state === 'running' ? todo.startedAt || now : todo.startedAt,
    endedAt: state === 'completed' ? now : 0,
  }
}

const newTodo = (
  id: string,
  owner: string,
  title: string,
  state: TaskState,
  now: number,
): TodoNote =>
  moveTodo(
    { id, owner, title, state: 'pending', createdAt: now, startedAt: 0, endedAt: 0 },
    state,
    now,
  )

// TodoWrite присылает список целиком и без идентификаторов: пункт узнаётся по тексту.
const replaceTodos = (
  old: TodoNote[],
  owner: string,
  list: unknown[],
  now: number,
): TodoNote[] => {
  const before = new Map(
    old.filter(todo => todo.owner === owner).map(todo => [todo.id, todo]),
  )
  const times = new Map<string, number>()
  const fresh = list.map(item => {
    const title = safeTitle(field(item, 'content'))
    const count = (times.get(title) ?? 0) + 1
    times.set(title, count)
    const id = `${owner}/${title}${count > 1 ? `/${count}` : ''}`
    const state = todoState(field(item, 'status'))
    const known = before.get(id)

    return known === undefined
      ? newTodo(id, owner, title, state, now)
      : moveTodo(known, state, now)
  })

  return [...old.filter(todo => todo.owner !== owner), ...fresh].slice(-TODOS_KEPT)
}

// Общий список сессии: TaskCreate и TaskUpdate называют пункт по номеру.
const SHARED = 'session'

const patchTodo = (
  old: TodoNote[],
  id: string,
  title: string,
  status: string,
  now: number,
): TodoNote[] => {
  if (status === 'deleted') {
    return old.filter(todo => todo.owner !== SHARED || todo.id !== id)
  }
  const known = old.find(todo => todo.owner === SHARED && todo.id === id)
  // Пункт создан до загрузки панели: название могло остаться неизвестным.
  const todo =
    known ?? newTodo(id, SHARED, title === '' ? `Задача #${id}` : title, 'pending', now)
  const named = title === '' ? todo : { ...todo, title }
  const next = status === '' ? named : moveTodo(named, todoState(status), now)

  return known === undefined
    ? [...old, next].slice(-TODOS_KEPT)
    : old.map(one => (one === known ? next : one))
}

type Finish = { state: TaskState; note: string; at: number }

// Уведомление может опередить результат вызова, который запустил задачу.
const early = new Map<string, Finish>()

const addJob = async ($: EngineInterface, job: JobNote) => {
  const over = early.get(job.id)
  early.delete(job.id)
  const row: JobNote =
    over === undefined
      ? job
      : { ...job, state: over.state, note: over.note, endedAt: over.at }
  await update($, tasks, old => ({
    ...old,
    jobs: [...old.jobs.filter(one => one.id !== job.id), row].slice(-JOBS_KEPT),
  }))
}

const finishJob = async (
  $: EngineInterface,
  id: string,
  state: TaskState,
  note: string,
) => {
  const at = await $.clock.now()
  const { jobs } = await read($, tasks)
  if (!jobs.some(job => job.id === id)) {
    if (early.size > 50) early.clear()
    early.set(id, { state, note, at })

    return
  }
  await update($, tasks, old => ({
    ...old,
    jobs: old.jobs.map(job =>
      job.id === id && job.state === 'running'
        ? { ...job, state, note, endedAt: at }
        : job,
    ),
  }))
}

const NOTICE = '<task-notification>'
const NOTICE_STATE: Record<string, TaskState> = {
  completed: 'completed',
  failed: 'failed',
  killed: 'killed',
  stopped: 'killed',
}

// Уведомление движка о конце фоновой задачи: берём номер, статус и код выхода.
const noteNotices = async ($: EngineInterface, text: string) => {
  if (!text.includes(NOTICE)) return
  for (const block of text.split(NOTICE).slice(1)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(block)?.[1]
    // Событие наблюдения приходит без статуса: задача ещё идёт.
    const state = NOTICE_STATE[/<status>([^<]+)<\/status>/.exec(block)?.[1] ?? '']
    if (id === undefined || state === undefined) continue
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? ''
    const code = /exit code (\d+)\)?\s*$/.exec(summary)?.[1]
    await finishJob($, id, state, code === undefined ? '' : `код выхода ${code}`)
  }
}

const agentState = (row: AgentRow, end: TurnEnd | undefined): TaskState => {
  if (row.status === 'pending') return 'pending'
  if (isLiveRow(row)) return 'running'
  if (row.status === 'failed' || row.status === 'killed') return row.status
  // Движок убрал запись, не назвав итога: его знает конец хода.
  if (row.status === 'gone' && end?.reason === 'error') return 'failed'
  if (row.status === 'gone' && end?.reason === 'aborted') return 'killed'

  return 'completed'
}

// Сколько агентов запуска закончили: сколько их будет всего, движок не говорит.
const crewNote = (crew: AgentRow[]): string => {
  const counted = crew.filter(row => row.status !== 'replaced')
  if (counted.length === 0) return ''
  const over = counted.filter(row => !isLiveRow(row) && row.status !== 'quiet')
  const failed = over.filter(row => row.status !== 'completed').length

  return `закончили ${over.length} из ${counted.length} запущенных агентов${
    failed > 0 ? `, с ошибкой ${failed}` : ''
  }`
}

// Все задачи сессии одним списком: дела, агенты основного диалога, воркфлоу, команды.
const collect = (
  rows: AgentRow[],
  over: Record<string, TurnEnd>,
  log: TaskLog,
): TaskRow[] => {
  const found = new Map<string, TaskRow>()
  const add = (row: TaskRow) => found.set(row.key, row)

  for (const todo of log.todos) {
    add({
      key: `todo:${todo.createdAt}:${todo.id}`,
      kind: 'todo',
      title: todo.title,
      state: todo.state,
      startedAt: todo.startedAt,
      endedAt: todo.endedAt,
      note: '',
    })
  }

  const byId = new Map(rows.map(row => [row.id, row]))
  const crews = new Map<string, AgentRow[]>()
  for (const row of rows) {
    if (row.flow !== undefined) {
      crews.set(row.flow.runId, [...(crews.get(row.flow.runId) ?? []), row])
      continue
    }
    if (rootOf(row, byId).id !== row.id) continue
    add({
      key: `agent:${row.id}`,
      kind: 'agent',
      title: safeTitle(row.description),
      state: agentState(row, over[row.id]),
      startedAt: row.startTime,
      endedAt: isLiveRow(row) ? 0 : row.endTime,
      note: '',
      agentId: row.id,
    })
  }

  // Запуск, начатый до загрузки панели: его состояние видно только по агентам.
  for (const [runId, crew] of crews) {
    const isLive = crew.some(isLiveRow)
    const isQuiet = crew.some(row => row.status === 'quiet')
    const name = crew[0]?.flow?.name ?? ''
    add({
      key: `workflow:${runId}`,
      kind: 'workflow',
      title: safeTitle(name === '' ? runId : name),
      state: isLive ? 'running' : isQuiet ? 'quiet' : 'completed',
      startedAt: Math.min(...crew.map(row => row.startTime)),
      endedAt: isLive || isQuiet ? 0 : Math.max(...crew.map(row => row.endTime)),
      note: crewNote(crew),
    })
  }

  for (const job of log.jobs) {
    const crew = job.runId === '' ? undefined : crews.get(job.runId)
    add({
      key: `${job.kind}:${job.runId === '' ? job.id : job.runId}`,
      kind: job.kind,
      title: job.title,
      state: job.state,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      note: crew === undefined ? job.note : crewNote(crew),
    })
  }

  return [...found.values()]
}

const isHistoryRow = (value: unknown): value is HistoryRow =>
  isRecord(value) &&
  typeof value.key === 'string' &&
  typeof value.title === 'string' &&
  typeof value.note === 'string' &&
  typeof value.project === 'string' &&
  typeof value.startedAt === 'number' &&
  typeof value.endedAt === 'number' &&
  typeof value.kind === 'string' &&
  value.kind in TASK_KIND &&
  typeof value.state === 'string' &&
  value.state in TASK_STATE

const mergeHistory = (
  old: HistoryRow[],
  fresh: TaskRow[],
  project: string,
): HistoryRow[] => {
  const byKey = new Map(old.map(row => [row.key, row]))
  for (const row of fresh) {
    const known = byKey.get(row.key)
    // Прежний итог меняет только более поздний: задачу продолжили и закончили снова.
    if (known !== undefined && known.state !== 'lost' && known.endedAt >= row.endedAt) {
      continue
    }
    if (known !== undefined && row.state === 'lost') continue
    byKey.set(row.key, {
      key: row.key,
      kind: row.kind,
      title: row.title,
      state: row.state,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      note: row.note,
      project: known?.project ?? project,
    })
  }

  return [...byKey.values()]
    .sort((a, b) => a.endedAt - b.endedAt)
    .slice(-HISTORY_KEPT)
}

// Что уже записано: без новых итогов хранилище не трогаем.
let archived = ''

const store = async ($: EngineInterface, isClosing: boolean) => {
  const [{ rows }, over, log] = await Promise.all([
    read($, board),
    read($, ends),
    read($, tasks),
  ])
  const all = collect(rows, over, log)
  const fresh = all.filter(row => ENDED.includes(row.state))
  if (isClosing) {
    const now = await $.clock.now()
    for (const row of all) {
      if (row.kind !== 'todo' && row.state === 'running') {
        fresh.push({ ...row, state: 'lost', endedAt: now })
      }
    }
  }
  const mark = JSON.stringify(fresh.map(row => [row.key, row.state, row.endedAt]))
  if (mark === archived) return
  const root = await $.session.root().catch(() => '')
  const project = typeof root === 'string' ? (root.split('/').pop() ?? '') : ''

  // Хранилище общее для всех сессий: пишем, только если его не изменили после чтения.
  for (let round = 0; round < 5; round += 1) {
    const { value, version } = await $.store.get(HISTORY_KEY, { isVersioned: true })
    const old = Array.isArray(value) ? value.filter(isHistoryRow) : []
    const merged = mergeHistory(old, fresh, project)
    if (JSON.stringify(merged) !== JSON.stringify(old)) {
      const { isSet } = await $.store.set(HISTORY_KEY, merged, { ifVersion: version })
      if (!isSet) continue
    }
    await update($, history, () => merged)
    archived = mark

    return
  }
}

let archiving: Promise<void> = Promise.resolve()

// Записи идут по одной; сбой хранилища не мешает панели: повтор — на следующем обходе.
const archive = ($: EngineInterface, isClosing = false): Promise<void> => {
  archiving = archiving.then(() => store($, isClosing)).catch(() => undefined)

  return archiving
}

const WATCHED = [
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'Bash',
  'PowerShell',
  'Monitor',
  'Workflow',
  'TaskStop',
]

// Что вызов инструмента сказал о задачах: вызов уже закончился без ошибки.
const noteCall = async (
  $: EngineInterface,
  tool: string,
  e: unknown,
  result: unknown,
  startedAt: number,
) => {
  const now = await $.clock.now()
  const job = {
    runId: '',
    state: 'running' as const,
    startedAt: startedAt || now,
    endedAt: 0,
    note: '',
  }

  if (tool === 'TodoWrite') {
    const list = isRecord(e) ? e.todos : undefined
    if (!Array.isArray(list)) return
    const owner = field(e, 'agentId') || 'main'
    await update($, tasks, old => ({
      ...old,
      todos: replaceTodos(old.todos, owner, list, now),
    }))
  } else if (tool === 'TaskCreate') {
    const made = isRecord(result) ? result.task : undefined
    const id = field(made, 'id')
    if (id === '') return
    const title = safeTitle(field(e, 'subject') || field(made, 'subject'))
    await update($, tasks, old => ({
      ...old,
      todos: patchTodo(old.todos, id, title, 'pending', now),
    }))
  } else if (tool === 'TaskUpdate') {
    const id = field(e, 'taskId')
    if (id === '' || (isRecord(result) && result.success === false)) return
    const title = safeTitle(field(e, 'subject'))
    await update($, tasks, old => ({
      ...old,
      todos: patchTodo(old.todos, id, title, field(e, 'status'), now),
    }))
  } else if (tool === 'Bash' || tool === 'PowerShell') {
    const id = field(result, 'backgroundTaskId')
    if (id === '') return
    await addJob($, { ...job, id, kind: 'bash', title: commandTitle(e) })
  } else if (tool === 'Monitor') {
    const id = field(result, 'taskId')
    if (id === '') return
    await addJob($, { ...job, id, kind: 'monitor', title: commandTitle(e) })
  } else if (tool === 'Workflow') {
    const id = field(result, 'taskId')
    if (id === '' || field(result, 'error') !== '') return
    const runId = field(result, 'runId')
    const name = field(result, 'workflowName') || runId || id
    await addJob($, { ...job, id, runId, kind: 'workflow', title: safeTitle(name) })
  } else if (tool === 'TaskStop') {
    const id = field(result, 'task_id')
    if (id === '') return
    await finishJob($, id, 'killed', '')
  }
  await archive($)
}

// Файл читается по мере роста: помним, докуда дочитали.
type Cursor = { offset: number; isSkipping: boolean }

// Дочитывает файл с места остановки и отдаёт целые строки.
const drain = async (
  $: EngineInterface,
  path: string,
  size: number,
  cursor: Cursor,
  rounds: number,
  take: (line: string) => void,
) => {
  for (let round = 0; round < rounds && cursor.offset < size; round += 1) {
    const length = Math.min(CHUNK, size - cursor.offset)
    const { base64 } = await $.fs.read(path, {
      as: 'bytes',
      offset: cursor.offset,
      length,
    })
    const bytes = decodeBase64(base64)
    const end = bytes.lastIndexOf(10)
    if (end < 0) {
      // Строка длиннее куска: пропускаем её целиком. Короткий хвост — ещё пишется.
      if (bytes.length < CHUNK) break
      cursor.offset += bytes.length
      cursor.isSkipping = true
      continue
    }
    const lines = new TextDecoder().decode(bytes.subarray(0, end + 1)).split('\n')
    cursor.offset += end + 1
    if (cursor.isSkipping) {
      lines.shift()
      cursor.isSkipping = false
    }
    for (const line of lines) {
      if (line !== '') take(line)
    }
  }
}

type Trail = Cursor & {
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
      const framed = content.startsWith(HARNESS) ? clip(unframe(content), 1200) : ''
      if (framed !== '') {
        // Задание агента воркфлоу — текст скрипта; запрос пользователя идёт перед ним.
        const isTask = content.startsWith(`${HARNESS}computed task]`)
        if (isTask || trail.prompt === '') trail.prompt = framed

        return true
      }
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
    const [{ transcriptPath }, { rows }] = await Promise.all([
      $.session.info(),
      read($, board),
    ])
    const runId = rows.find(row => row.id === agentId)?.flow?.runId
    const folder = `${transcriptPath.replace(/\.jsonl$/, '')}/subagents`
    const path =
      runId === undefined
        ? `${folder}/agent-${agentId}.jsonl`
        : `${folder}/workflows/${runId}/agent-${agentId}.jsonl`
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
    const loaded = trail
    await drain($, path, size, loaded, 16, line => {
      if (absorb(loaded, line)) isChanged = true
    })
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

// Что известно о запуске воркфлоу из его папки на диске.
type RunScan = Cursor & {
  started: Map<string, { label: string; phase: string }>
  byKey: Map<string, string>
  done: Set<string>
  replaced: Set<string>
  metas: Map<string, { label: string; phase: string }>
  births: Map<string, number>
  isSettled: boolean
}

const runScans = new Map<string, RunScan>()
const mainCursor: Cursor = { offset: 0, isSkipping: false }
let scanRound = 0

// Строка журнала запуска: «started» — агент запущен, «result» — его вызов дал итог.
// Вызов скрипта узнаётся по ключу: после лимита или сбоя его начинает новый агент.
const noteJournal = (run: RunScan, line: string) => {
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  const id = field(row, 'agentId')
  if (!isRecord(row) || id === '') return
  if (row.type === 'started') {
    const key = field(row, 'key')
    const before = key === '' ? undefined : run.byKey.get(key)
    if (before !== undefined && before !== id) run.replaced.add(before)
    if (key !== '') run.byKey.set(key, id)
    run.started.set(id, { label: field(row, 'label'), phase: field(row, 'phase') })
    run.done.delete(id)
    run.replaced.delete(id)
  }
  if (row.type === 'result') run.done.add(id)
}

// Когда агент воркфлоу запущен: время первой строки его записи. Пересказ запроса
// пользователя не в счёт — он несёт время самого запроса, а не запуска агента.
const bornAt = (head: string): number => {
  // Последняя строка начала файла может быть оборвана.
  for (const line of head.split('\n').slice(0, -1)) {
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(row)) continue
    const said = isRecord(row.message) ? row.message.content : undefined
    if (typeof said === 'string' && said.startsWith(`${HARNESS}user request]`)) continue
    const at = Date.parse(field(row, 'timestamp'))
    if (at > 0) return at
  }

  return 0
}

// Что с агентом воркфлоу: по журналу запуска, по концу его хода, по свежести записи.
const flowStatus = (
  run: RunScan,
  id: string,
  end: TurnEnd | undefined,
  writtenAt: number,
  now: number,
): string => {
  if (run.done.has(id)) return 'completed'
  if (run.replaced.has(id)) return 'replaced'
  // Запись росла и после конца хода — агента запустили снова.
  if (end !== undefined && writtenAt <= end.at + GRACE_MS) {
    if (end.reason === 'error') return 'failed'

    return end.reason === 'aborted' ? 'killed' : 'completed'
  }

  return now - writtenAt < QUIET_MS ? 'running' : 'quiet'
}

// Имена воркфлоу для запусков, начатых до загрузки панели: из записей основного
// диалога, где результат вызова Workflow называет и запуск, и воркфлоу.
const findNames = async ($: EngineInterface, transcriptPath: string) => {
  const { size } = await $.fs.stat(transcriptPath)
  if (size < mainCursor.offset) {
    mainCursor.offset = 0
    mainCursor.isSkipping = false
  }
  const found: Record<string, string> = {}
  await drain($, transcriptPath, size, mainCursor, 4, line => {
    if (!line.includes('"workflowName"')) return
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      return
    }
    const result = isRecord(row) ? row.toolUseResult : undefined
    const runId = field(result, 'runId')
    const name = field(result, 'workflowName')
    if (runId !== '' && name !== '') found[runId] = name
  })
  if (Object.keys(found).length > 0) {
    await update($, flows, old => ({ ...old, ...found }))
  }
}

// Агенты воркфлоу: движок не называет их в $.agent.list(), зато каждый запуск
// ведёт на диске свою папку — журнал и записи хода работы агентов.
const scanFlows = async (
  $: EngineInterface,
  now: number,
): Promise<AgentRow[] | undefined> => {
  const { transcriptPath } = await $.session.info()
  if (typeof transcriptPath !== 'string' || transcriptPath === '') return undefined
  const base = `${transcriptPath.replace(/\.jsonl$/, '')}/subagents/workflows`
  // Папки нет, пока в сессии не запускали воркфлоу.
  const dirs = await $.fs.list(base).catch(() => [])
  if (!Array.isArray(dirs)) return undefined
  const [{ rows: before }, over] = await Promise.all([read($, board), read($, ends)])
  const known = new Map(before.map(row => [row.id, row]))
  scanRound += 1
  const found: AgentRow[] = []
  let heads = 0

  for (const dir of dirs) {
    if (dir.kind !== 'dir' || !dir.name.startsWith('wf_')) continue
    const runId = dir.name
    let run = runScans.get(runId)
    // Запуск, где никто не работает, перечитывается раз в пять обходов.
    if (run !== undefined && run.isSettled && scanRound % 5 !== 0) {
      found.push(...before.filter(row => row.flow?.runId === runId))
      continue
    }
    const files = await $.fs.list(`${base}/${runId}`).catch(() => undefined)
    if (!Array.isArray(files)) {
      found.push(...before.filter(row => row.flow?.runId === runId))
      continue
    }
    const journal = files.find(file => file.name === 'journal.jsonl')
    if (run === undefined || (journal !== undefined && journal.size < run.offset)) {
      run = {
        offset: 0,
        isSkipping: false,
        started: new Map(),
        byKey: new Map(),
        done: new Set(),
        replaced: new Set(),
        metas: new Map(),
        births: new Map(),
        isSettled: false,
      }
      runScans.set(runId, run)
    }
    const scan = run
    if (journal !== undefined && journal.size > scan.offset) {
      await drain($, `${base}/${runId}/journal.jsonl`, journal.size, scan, 8, line =>
        noteJournal(scan, line),
      ).catch(() => undefined)
    }
    // meta.json пишется при запуске агента и заново — при его продолжении.
    const marked = new Map<string, number>()
    for (const file of files) {
      const id = /^agent-(.+)\.meta\.json$/.exec(file.name)?.[1]
      if (id !== undefined) marked.set(id, file.mtimeMs)
    }
    let live = 0
    for (const file of files) {
      const id = /^agent-(.+)\.jsonl$/.exec(file.name)?.[1]
      if (id === undefined) continue
      let note = scan.started.get(id) ?? scan.metas.get(id)
      if (note === undefined && marked.has(id)) {
        // Журнал агента не назвал: метка и фаза есть в его meta.json.
        const text = await $.fs
          .read(`${base}/${runId}/agent-${id}.meta.json`)
          .catch(() => undefined)
        if (typeof text === 'string') {
          let meta: unknown
          try {
            meta = JSON.parse(text)
          } catch {
            meta = undefined
          }
          note = {
            label: field(meta, 'description'),
            phase: field(meta, 'workflowPhase'),
          }
          scan.metas.set(id, note)
        }
      }
      if (!scan.births.has(id) && heads < HEADS_PER_ROUND) {
        heads += 1
        const head = await $.fs
          .read(`${base}/${runId}/${file.name}`, { offset: 0, length: HEAD })
          .catch(() => undefined)
        if (typeof head === 'string') scan.births.set(id, bornAt(head))
      }
      const old = known.get(id)
      const status = flowStatus(scan, id, over[id], file.mtimeMs, now)
      const isLive = LIVE.includes(status)
      if (isLive) live += 1
      found.push({
        id,
        description:
          note === undefined || note.label === '' ? `агент ${id.slice(0, 8)}` : note.label,
        parentId: '',
        status,
        label: '',
        startTime:
          scan.births.get(id) ||
          old?.startTime ||
          marked.get(id) ||
          file.mtimeMs ||
          now,
        endTime: isLive ? 0 : file.mtimeMs || now,
        tokenCount: 0,
        flow: { runId, name: '', phase: note?.phase ?? '' },
      })
    }
    scan.isSettled = live === 0
  }

  const runIds = [...new Set(found.map(row => row.flow?.runId ?? ''))]
  let names = await read($, flows)
  if (runIds.some(runId => names[runId] === undefined)) {
    await findNames($, transcriptPath).catch(() => undefined)
    names = await read($, flows)
  }

  return found
    .map(row =>
      row.flow === undefined
        ? row
        : { ...row, flow: { ...row.flow, name: names[row.flow.runId] ?? '' } },
    )
    .sort((a, b) => a.startTime - b.startTime)
    .slice(-KEPT_FLOW)
}

const reload = async ($: EngineInterface) => {
  const [list, now] = await Promise.all([$.agent.list(), $.clock.now()])
  const seen = new Map(list.map(one => [one.id, one]))
  const crew = await scanFlows($, now).catch(() => undefined)

  await update($, board, old => {
    const plain = old.rows.filter(row => row.flow === undefined)
    const known = new Set(plain.map(row => row.id))
    const kept: AgentRow[] = plain.map(row => {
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

    return {
      now,
      rows: [
        ...[...kept, ...added].slice(-KEPT),
        // Папки не прочитались — остаётся то, что знали.
        ...(crew ?? old.rows.filter(row => row.flow !== undefined)),
      ],
    }
  })

  void archive($)

  const { agentId } = await read($, view)
  if (agentId !== '') await loadDetail($, agentId)
}

// Обходы идут по одному: два сразу прочли бы одни и те же строки журнала дважды.
let queue: Promise<void> = Promise.resolve()
let waiting = 0

const refresh = ($: EngineInterface): Promise<void> => {
  waiting += 1
  const run = queue.then(() => reload($))
  queue = run
    .catch(() => undefined)
    .then(() => {
      waiting -= 1
    })

  return run
}

let isTicking = false

const tick = ($: EngineInterface) => {
  if (isTicking) return
  isTicking = true
  void refresh($).catch(() => undefined)
  $.clock.every(PERIOD_MS, () => {
    // Прошлый обход ещё идёт — этот пропускаем.
    if (waiting === 0) void refresh($).catch(() => undefined)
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
    await $.command.register({
      name: 'agents-tasks',
      description: 'Показать окно с задачами сессии, их прогрессом и историей',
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

  on('command.run', { command: 'agents-tasks' }, async $ => {
    tick($)
    // Историю могла дополнить другая сессия: перечитываем.
    archived = ''
    await refresh($).catch(() => undefined)
    await archive($)
    await $.ui.open({ id: TASKS_PANE, title: TASKS_TITLE })

    return { text: 'Окно задач открыто.' }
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

    // Списки дел и фоновые задачи движок не отдаёт модам списком, но каждый
    // вызов, который их меняет, проходит здесь.
    if (!WATCHED.includes(e.tool)) return next(e)
    const startedAt = await $.clock.now().catch(() => 0)
    const out = await next(e)
    try {
      if (out.deny === undefined && out.isError !== true) {
        await noteCall($, e.tool, e, out.result, startedAt)
      }
    } catch {
      // Окно не должно мешать вызову инструмента.
    }

    return out
  })

  // Результат вызова Workflow называет запуск и воркфлоу: запоминаем имя.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const out = await next(e)
    try {
      const runId = field(out.result, 'runId')
      const name = field(out.result, 'workflowName')
      if (runId !== '' && name !== '') {
        await update($, flows, old => ({ ...old, [runId]: name }))
      }
    } catch {
      // Панель не должна мешать вызову инструмента.
    }

    return out
  })

  // Конец фоновой задачи движок сообщает уведомлением. В очередь оно встаёт сразу,
  // а до модели доходит позже: новым ходом или посреди идущего.
  on('session.append', { door: 'queue' }, async ($, e, next) => {
    try {
      for (const block of e.message.content) {
        const text = field(block, 'text')
        if (text.trimStart().startsWith(NOTICE)) await noteNotices($, text)
      }
    } catch {
      // Окно не должно мешать записи диалога.
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      try {
        await noteNotices($, e.text)
      } catch {
        // Окно не должно мешать уведомлению.
      }
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    try {
      // После /clear и смены сессии процесс живёт дальше, и фоновые задачи могут идти.
      const isClosing = !['clear', 'resume', 'unload'].includes(e.reason)
      await archive($, isClosing)
      if (e.reason === 'clear' || e.reason === 'resume') {
        await update($, tasks, old => ({ ...old, todos: [] }))
      }
    } catch {
      // Окно не должно мешать концу сессии.
    }

    return next(e)
  })

  // Конец хода агента: для агентов воркфлоу другого знака завершения может не быть.
  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      try {
        const at = await $.clock.now()
        await update($, ends, old => ({
          ...Object.fromEntries(Object.entries(old).slice(-400)),
          [id]: { at, reason: e.reason },
        }))
      } catch {
        // Панель не должна мешать ходу агента.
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
            {picked.flow !== undefined && (
              <Text dimColor wrap="wrap">
                воркфлоу {flowTag(picked.flow)}
              </Text>
            )}
            <Text dimColor>
              начат {clock(picked.startTime)} UTC
              {picked.flow === undefined
                ? ` · ${Math.round(picked.tokenCount / 1000)} тыс. токенов`
                : ''}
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

    const plain = rows.filter(row => row.flow === undefined)
    const groups = plain
      .filter(row => rootOf(row, byId).id === row.id)
      .map(root => {
        const nested = plain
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
    // Агенты воркфлоу — по запускам: у трёх запусков одного воркфлоу имя общее.
    const crews = new Map<string, AgentRow[]>()
    for (const row of rows) {
      if (row.flow === undefined) continue
      crews.set(row.flow.runId, [...(crews.get(row.flow.runId) ?? []), row])
    }
    const runs = [...crews.entries()]
      .map(([runId, crew]) => ({
        runId,
        name: crew[0]?.flow?.name ?? '',
        crew: [...crew].sort(
          (a, b) =>
            Number(isLiveRow(b)) - Number(isLiveRow(a)) || a.startTime - b.startTime,
        ),
        live: crew.filter(isLiveRow).length,
        startTime: Math.min(...crew.map(row => row.startTime)),
      }))
      .sort(
        (a, b) =>
          Number(b.live > 0) - Number(a.live > 0) || a.startTime - b.startTime,
      )
    const total = groups.length + runs.reduce((sum, run) => sum + run.crew.length, 0)
    const live =
      groups.filter(group => group.isLive).length +
      runs.reduce((sum, run) => sum + run.live, 0)

    return (
      <Box flexDirection="column" gap={1}>
        <Text dimColor>
          {total === 0
            ? 'Агентов пока нет.'
            : `Работает ${live} из ${total} · нажмите на задачу, чтобы увидеть подробности`}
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
        {runs.map(run => (
          <Box key={`run-${run.runId}`} flexDirection="column">
            <Box flexDirection="row" gap={1}>
              <Text bold dimColor={run.live === 0}>
                {run.name === '' ? 'Воркфлоу' : `Воркфлоу ${run.name}`}
              </Text>
              <Text dimColor>{run.runId}</Text>
            </Box>
            <Text dimColor>
              агентов работает {run.live} из {run.crew.length}
            </Text>
            {run.crew.map(row => {
              const isLive = isLiveRow(row)
              const status = STATUS[row.status] ?? { text: row.status, color: 'text' }
              const step = last[row.id]

              return (
                <Box key={row.id} flexDirection="column" paddingLeft={2}>
                  <Box flexDirection="row" gap={1}>
                    <Button
                      key={`open-${row.id}`}
                      plain
                      dimColor={!isLive}
                      onPress={() => openDetail($, row.id)}
                    >
                      {row.description}
                    </Button>
                    <Text color={status.color}>{status.text}</Text>
                    <Text dimColor>
                      {duration((isLive ? now : row.endTime || now) - row.startTime)}
                    </Text>
                    {!isLive && row.flow !== undefined && row.flow.phase !== '' && (
                      <Text dimColor>фаза {row.flow.phase}</Text>
                    )}
                  </Box>
                  {isLive && row.flow !== undefined && (
                    <Text dimColor wrap="wrap">
                      {flowTag(row.flow)}
                    </Text>
                  )}
                  {isLive && step !== undefined && (
                    <Text wrap="truncate-end">
                      сейчас: {step.tool}
                      {step.detail === '' ? '' : ` — ${step.detail}`}
                    </Text>
                  )}
                  {isLive && step !== undefined && (
                    <Text dimColor>
                      шагов {step.count}, {duration(now - step.at)} назад
                    </Text>
                  )}
                </Box>
              )
            })}
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: TASKS_PANE }, async ($, e) => {
    const { Box, Text, Progress } = $.ui.resolve(e)
    const { now, rows } = await read($, board)
    const last = await read($, steps)
    const all = collect(rows, await read($, ends), await read($, tasks))
    const past = await read($, history)
    const count = (list: TaskRow[], state: TaskState) =>
      list.filter(row => row.state === state).length

    const done = count(all, 'completed')
    const todos = all.filter(row => row.kind === 'todo')
    const jobs = all.filter(row => row.kind !== 'todo')
    // Закончившие фоновые задачи — в истории, чтобы не показывать их дважды.
    const open = jobs
      .filter(row => !ENDED.includes(row.state))
      .sort((a, b) => a.startedAt - b.startedAt)
    const shown = [...past].reverse().slice(0, HISTORY_SHOWN)
    const totals = [
      ['в работе', count(all, 'running')] as const,
      ['ожидает', count(all, 'pending')] as const,
      ['с ошибкой', count(all, 'failed')] as const,
      ['остановлено', count(all, 'killed')] as const,
      ['без активности', count(all, 'quiet')] as const,
    ]
      .filter(([, amount]) => amount > 0)
      .map(([name, amount]) => `${name} ${amount}`)
      .join(' · ')

    const line = (row: TaskRow) => {
      const state = TASK_STATE[row.state]
      const step = row.agentId === undefined ? undefined : last[row.agentId]
      const until = row.state === 'running' ? now : row.endedAt

      return (
        <Box key={row.key} flexDirection="column">
          <Box flexDirection="row" gap={1}>
            <Text wrap="truncate-end" dimColor={row.state === 'completed'}>
              {row.title}
            </Text>
            <Text color={state.color}>{state.text}</Text>
            {row.startedAt > 0 && until > 0 && (
              <Text dimColor>{duration(until - row.startedAt)}</Text>
            )}
          </Box>
          {row.kind !== 'todo' && (
            <Text dimColor wrap="truncate-end">
              {[
                TASK_KIND[row.kind],
                row.note,
                step === undefined ? '' : `шагов ${step.count}, сейчас: ${step.tool}`,
              ]
                .filter(part => part !== '')
                .join(' · ')}
            </Text>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {all.length === 0 ? (
          <Text dimColor>В этой сессии задач пока нет.</Text>
        ) : (
          <Box flexDirection="column">
            <Text bold>{`Готово ${done} из ${all.length}`}</Text>
            <Progress
              label="Задачи сессии"
              value={done}
              max={all.length}
              valueText={`${done} из ${all.length}`}
            />
            {totals !== '' && <Text dimColor>{totals}</Text>}
          </Box>
        )}
        {todos.length > 0 && (
          <Box flexDirection="column">
            <Text bold>
              {`Список дел: ${count(todos, 'completed')} из ${todos.length}`}
            </Text>
            {todos.map(line)}
          </Box>
        )}
        {jobs.length > 0 && (
          <Box flexDirection="column">
            <Text bold>
              {`Фоновые задачи: ${count(jobs, 'completed')} из ${jobs.length}`}
            </Text>
            {open.length === 0 && <Text dimColor>Все закончились.</Text>}
            {open.map(line)}
          </Box>
        )}
        <Box flexDirection="column">
          <Text bold>
            История, новое сверху, время UTC
            {past.length > shown.length
              ? ` (последние ${shown.length} из ${past.length})`
              : ''}
          </Text>
          {shown.length === 0 && <Text dimColor>Завершённых задач пока нет.</Text>}
          {shown.map(row => {
            const state = TASK_STATE[row.state]

            return (
              <Box key={`past-${row.key}`} flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  <Text wrap="truncate-end">{row.title}</Text>
                  <Text color={state.color}>{state.text}</Text>
                </Box>
                <Text dimColor wrap="wrap">
                  {[
                    row.startedAt > 0
                      ? `начата ${stamp(row.startedAt)}, заняла ${duration(
                          row.endedAt - row.startedAt,
                        )}`
                      : `закончена ${stamp(row.endedAt)}, начало не отмечено`,
                    TASK_KIND[row.kind],
                    row.note,
                    row.project,
                  ]
                    .filter(part => part !== '')
                    .join(' · ')}
                </Text>
              </Box>
            )
          })}
        </Box>
      </Box>
    )
  })
}
