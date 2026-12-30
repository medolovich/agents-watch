import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'agents-watch',
  component: 'Pane',
  requestId: 'agents-tasks',
  props: {
    title: 'Задачи',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const START = Date.UTC(2026, 11, 24, 12, 0, 0)

const AGENT = {
  id: 'a1',
  description: 'Починить тесты demo-api',
  type: 'general-purpose',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: '',
  startTime: START,
  cwd: '/',
  tokenCount: 1000,
  tokenSamples: [1000],
}

type World = { now: number; agents: unknown[]; result: unknown; opened: string[] }

// Движок под плагином: часы, список агентов и ответ инструмента задаёт тест.
const engine = (on: unknown, entries: Record<string, unknown> = {}): World => {
  const world: World = { now: START, agents: [], result: {}, opened: [] }
  const hook = on as (event: string, hook: (_: unknown, e: never) => unknown) => void
  hook('command.register', () => ({ value: { command: 'agents-tasks' } }))
  hook('ui.open', (_, e: { id: string }) => {
    world.opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  hook('session.start', (_, e: { cwd: string }) => ({ cwd: e.cwd }))
  hook('session.end', (_, e: { sessionId: string }) => ({ sessionId: e.sessionId }))
  hook('session.root', () => ({ value: '/work/demo-api' }))
  hook('prompt.submit', (_, e: { text: string }) => ({ text: e.text }))
  hook('tool.call', () => world.result)
  hook('agent.list', () => ({ value: world.agents }))
  hook('clock.now', () => ({ value: world.now }))
  mock.store(on as never, entries)

  return world
}

const notice = (id: string, status: string, summary: string) =>
  [
    '<task-notification>',
    `<task-id>${id}</task-id>`,
    ...(status === '' ? [] : [`<status>${status}</status>`]),
    `<summary>${summary}</summary>`,
    '</task-notification>',
  ].join('\n')

const START_INPUT = { cwd: '/', surface: 'vscode', isInteractive: true } as const
const OPEN = { command: 'agents-tasks', args: '' } as never

test('окно открывает своя команда, при старте сессии его нет', async ($, on) => {
  const world = engine(on)
  await $.session.start(START_INPUT)
  expect(world.opened).toEqual(['agents-watch'])

  await $.command.run(OPEN)
  expect(world.opened).toEqual(['agents-watch', 'agents-tasks'])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /задач пока нет\.$/ })).toBeDefined()
  expect(await ui.find({ type: 'Progress' })).toBeUndefined()
  await ui.unmount()
})

test('список дел TodoWrite: статусы, прогресс и история', async ($, on) => {
  const world = engine(on)
  await $.session.start(START_INPUT)
  const write = (...statuses: string[]) =>
    $.tool.call({
      tool: 'TodoWrite',
      todos: ['Разобрать код', 'Написать тесты', 'Обновить README'].map(
        (content, index) => ({ content, status: statuses[index], activeForm: content }),
      ),
    } as never)

  world.result = { result: { oldTodos: [], newTodos: [] } }
  await write('in_progress', 'pending', 'pending')
  world.now += 65_000
  await write('completed', 'in_progress', 'pending')
  await $.command.run(OPEN)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = async (pattern: RegExp) =>
      (await ui.find({ type: 'Text', text: pattern }))?.text

    expect(await text(/^Готово/)).toBe('Готово 1 из 3')
    expect(await text(/^в работе \d/)).toBe('в работе 1 · ожидает 1')
    expect(await text(/^Список дел/)).toBe('Список дел: 1 из 3')
    expect(await text(/^готово$/)).toBe('готово')
    expect(await text(/^в работе$/)).toBe('в работе')
    expect(await text(/^ожидает$/)).toBe('ожидает')
    expect(await text(/^начата/)).toBe(
      'начата 24.12 12:00, заняла 1 мин 5 с · список дел · demo-api',
    )
    await ui.unmount()
  }

  // Отказанный вызов список не меняет.
  world.result = { deny: 'нельзя' }
  await write('completed', 'completed', 'completed')
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Готово/ }))?.text).toBe('Готово 1 из 3')
  await ui.unmount()
})

test('TaskCreate и TaskUpdate ведут общий список', async ($, on) => {
  const world = engine(on)
  await $.session.start(START_INPUT)
  world.result = { result: { task: { id: '1', subject: 'Собрать данные' } } }
  await $.tool.call({ tool: 'TaskCreate', subject: 'Собрать данные' } as never)
  world.result = { result: { task: { id: '2', subject: 'Лишнее' } } }
  await $.tool.call({ tool: 'TaskCreate', subject: 'Лишнее' } as never)

  world.result = { result: { success: true } }
  const move = (taskId: string, status: string) =>
    $.tool.call({ tool: 'TaskUpdate', taskId, status } as never)
  await move('1', 'in_progress')
  world.now += 10_000
  await move('1', 'completed')
  await move('2', 'deleted')
  // Пункт создан до загрузки панели.
  await move('7', 'in_progress')

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Готово/ }))?.text).toBe('Готово 1 из 2')
  expect(await ui.find({ type: 'Text', text: /^Задача #7$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Лишнее/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^начата/ }))?.text).toMatch(/заняла 10 с/)
  await ui.unmount()
})

test('фоновые команды: уведомления, остановка и названия без секретов', async ($, on) => {
  const world = engine(on)
  await $.session.start(START_INPUT)
  const run = async (id: string, input: Record<string, unknown>) => {
    world.result = { result: { stdout: '', stderr: '', backgroundTaskId: id } }
    await $.tool.call({ tool: 'Bash', run_in_background: true, ...input } as never)
  }
  await run('b1', { command: 'npm test', description: 'Прогнать тесты' })
  await run('b2', { command: 'API_TOKEN=abc123 ./deploy.sh' })
  await run('b3', { command: 'x', description: 'Вход с token=qwerty123' })
  await run('b4', { command: 'sleep 100', description: 'Ждать' })
  // Обычная команда задачей не считается.
  world.result = { result: { stdout: 'ok', stderr: '' } }
  await $.tool.call({ tool: 'Bash', command: 'ls', description: 'Список файлов' } as never)

  world.now += 30_000
  const submit = (text: string, kind: string) =>
    $.prompt.submit({ text, wait: false, origin: { kind } } as never)
  // Текст пользователя, похожий на уведомление, ничего не меняет.
  await submit(notice('b1', 'completed', 'x'), 'composer')
  await submit(
    notice('b1', 'failed', 'Background command "Прогнать тесты" failed with exit code 143'),
    'task-notification',
  )
  // Событие без статуса — задача ещё идёт.
  await submit(notice('b2', '', 'событие'), 'task-notification')
  world.result = { result: { message: '', task_id: 'b4', task_type: 'local_bash' } }
  await $.tool.call({ tool: 'TaskStop', task_id: 'b4' } as never)
  // Уведомление после остановки итог не меняет.
  await submit(notice('b4', 'failed', 'failed with exit code 143'), 'task-notification')

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const text = async (pattern: RegExp) =>
    (await ui.find({ type: 'Text', text: pattern }))?.text
  expect(await text(/^Готово/)).toBe('Готово 0 из 4')
  expect(await text(/^в работе \d/)).toBe('в работе 2 · с ошибкой 1 · остановлено 1')
  expect(await text(/код выхода/)).toBe(
    'начата 24.12 12:00, заняла 30 с · команда · код выхода 143 · demo-api',
  )
  expect(await text(/^остановлена$/)).toBeDefined()
  expect(await text(/^команда без описания$/)).toBeDefined()
  expect(await text(/^Вход с/)).toBe('Вход с token=***')
  expect(await text(/abc123|qwerty|Список файлов/)).toBeUndefined()
  await ui.unmount()
})

test('уведомление из очереди может опередить результат запуска', async ($, on) => {
  const world = engine(on)
  await $.session.start(START_INPUT)
  await $.session.append({
    door: 'queue',
    origin: { kind: 'task-notification' },
    uuid: 'u1',
    message: {
      type: 'user',
      content: [{ type: 'text', text: notice('q1', 'completed', 'completed (exit code 0)') }],
    },
  } as never)
  world.result = { result: { stdout: '', stderr: '', backgroundTaskId: 'q1' } }
  await $.tool.call({ tool: 'Bash', command: 'true', description: 'Быстрая' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Готово/ }))?.text).toBe('Готово 1 из 1')
  expect(await ui.find({ type: 'Text', text: /код выхода 0/ })).toBeDefined()
  await ui.unmount()
})

test('агенты и воркфлоу: ход, итог и конец сессии', async ($, on) => {
  const world = engine(on)
  world.agents = [AGENT, { ...AGENT, id: 'a2', parentId: 'a1', description: 'Вложенный' }]
  await $.session.start(START_INPUT)
  world.result = {
    result: {
      status: 'async_launched',
      taskId: 'w1',
      runId: 'wf_x-1',
      workflowName: 'demo-audit',
    },
  }
  await $.tool.call({ tool: 'Workflow', name: 'demo-audit' } as never)
  world.result = { result: {} }
  await $.tool.call({ tool: 'Read', file_path: '/x', agentId: 'a1' } as never)
  world.now += 60_000
  await $.command.run(OPEN)

  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Фоновые/ }))?.text).toBe(
    'Фоновые задачи: 0 из 2',
  )
  expect(await ui.find({ type: 'Text', text: /^demo-audit$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^агент/ }))?.text).toBe(
    'агент · шагов 1, сейчас: Read',
  )
  expect(await ui.find({ type: 'Text', text: /Вложенный/ })).toBeUndefined()
  await ui.unmount()

  world.agents = [{ ...AGENT, status: 'failed' }]
  await $.command.run(OPEN)
  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^начата/ }))?.text).toBe(
    'начата 24.12 12:00, заняла 1 мин 0 с · агент · demo-api',
  )
  expect(await ui.find({ type: 'Text', text: /^ошибка$/ })).toBeDefined()

  // Сессия закрылась, а воркфлоу итога не дал.
  await $.session.end({ reason: 'other', sessionId: 's', resume: {} } as never)
  expect(await ui.find({ type: 'Text', text: /^не закончена до конца/ })).toBeDefined()
  await ui.unmount()
})

test('история переживает перезапуск, чужое в хранилище отбрасывается, размер ограничен', async ($, on) => {
  const past = Array.from({ length: 200 }, (_, index) => ({
    key: `bash:old${index}`,
    kind: 'bash',
    title: `Старая ${index}`,
    state: 'completed',
    startedAt: START - 1_000_000 + index * 1000,
    endedAt: START - 999_000 + index * 1000,
    note: '',
    project: 'demo-web',
  }))
  const saved: unknown[] = []
  on('store.set', { key: 'history' }, (_, e, next) => {
    saved.push(e.value)

    return next(e)
  })
  const world = engine(on, { history: [{ key: 'сломано' }, ...past] })
  await $.session.start(START_INPUT)
  await $.command.run(OPEN)

  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^История/ }))?.text).toMatch(
    /\(последние 50 из 200\)$/,
  )
  expect(await ui.find({ type: 'Text', text: /^Старая 199$/ })).toBeDefined()
  await ui.unmount()

  world.result = { result: { stdout: '', stderr: '', backgroundTaskId: 'n1' } }
  await $.tool.call({ tool: 'Bash', command: 'true', description: 'Новая' } as never)
  world.result = { result: { message: '', task_id: 'n1', task_type: 'local_bash' } }
  await $.tool.call({ tool: 'TaskStop', task_id: 'n1' } as never)

  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^История/ }))?.text).toMatch(/из 200\)$/)
  expect(await ui.find({ type: 'Text', text: /^Новая$/ })).toBeDefined()
  await ui.unmount()

  // Итог лёг в само хранилище, а не только в состояние сессии.
  const kept = saved.at(-1) as { title: string }[]
  expect(kept).toHaveLength(200)
  expect(kept.at(-1)?.title).toBe('Новая')
})
