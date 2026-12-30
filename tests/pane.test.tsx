import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'agents-watch',
  component: 'Pane',
  requestId: 'agents-watch',
  props: {
    title: 'Агенты',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const AGENT = {
  id: 'a1',
  description: 'Починить тесты сервиса demo-api',
  type: 'general-purpose',
  status: 'running',
  kind: 'local_agent',
  taskStatus: 'running',
  label: 'Починить тесты сервиса demo-api',
  startTime: 1_000_000,
  cwd: '/',
  tokenCount: 42_000,
  tokenSamples: [42_000],
}

const REVIEW = {
  ...AGENT,
  id: 'a2',
  description: '/code-review',
  label: '/code-review',
  parentId: 'a1',
  startTime: 1_100_000,
}

test('панель показывает агента, время работы и последний шаг', async ($, on) => {
  let list: unknown[] = [AGENT, REVIEW]
  on('command.register', () => ({ value: { command: 'agents-watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('agent.list', () => ({ value: list as never }))
  on('clock.now', () => ({ value: 1_125_000 }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.tool.call({
    tool: 'Bash',
    command: 'npm test -- --reporter dot',
    description: 'Прогнать тесты',
    agentId: 'a1',
  })
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /Работает/ }))?.text).toMatch(
      /^Работает 1 из 1 · /,
    )
    expect(await ui.find({ type: 'Button', text: /demo-api/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /^работает$/ }))?.text).toBe(
      'работает',
    )
    expect((await ui.find({ type: 'Text', text: /2 мин 5 с/ }))?.text).toBe(
      '2 мин 5 с',
    )
    expect((await ui.find({ type: 'Text', text: /сейчас/ }))?.text).toBe(
      'сейчас: Bash — Прогнать тесты',
    )
    // Вложенный агент показан под своей задачей и не считается отдельной.
    expect(await ui.find({ type: 'Button', text: /code-review/ })).toBeDefined()
    await ui.unmount()
  }

  // Движок убрал запись об агенте: строка остаётся как завершённая.
  list = []
  await $.command.run({ command: 'agents-watch', args: '' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /Работает/ }))?.text).toMatch(
    /^Работает 0 из 1 · /,
  )
  expect((await ui.find({ type: 'Text', text: /^завершён$/ }))?.text).toBe(
    'завершён',
  )
  expect((await ui.find({ type: 'Text', text: /вложенных/ }))?.text).toBe(
    'вложенных агентов завершено: 1',
  )
  await ui.unmount()
})

// Запись хода работы агента: задание, сообщение с вызовом Bash, ошибка вызова,
// правка файла, итоговое сообщение; одна служебная строка, которая не должна попасть в вид.
const TRAIL_BASE64 =
  'eyJ0eXBlIjoidXNlciIsInRpbWVzdGFtcCI6IjIwMjYtMTItMjRUMTI6MDA6MDAuMDAwWiIsIm1lc3NhZ2UiOnsicm9sZSI6InVzZXIiLCJjb250ZW50Ijoi0J/QvtGH0LjQvdC4INGC0LXRgdGC0YsgZGVtby1hcGkifX0KeyJ0eXBlIjoiYXNzaXN0YW50IiwidGltZXN0YW1wIjoiMjAyNi0xMi0yNFQxMjowMDowNS4wMDBaIiwibWVzc2FnZSI6eyJyb2xlIjoiYXNzaXN0YW50IiwiY29udGVudCI6W3sidHlwZSI6InRleHQiLCJ0ZXh0Ijoi0KHQvNC+0YLRgNGOINCy0YvQstC+0LQg0YLQtdGB0YLQvtCyLiJ9LHsidHlwZSI6InRvb2xfdXNlIiwiaWQiOiJ0MSIsIm5hbWUiOiJCYXNoIiwiaW5wdXQiOnsiY29tbWFuZCI6Im5wbSB0ZXN0IC0tIC0tcmVwb3J0ZXIgZG90IC0tYmFpbCIsImRlc2NyaXB0aW9uIjoi0J/RgNC+0LPQvdCw0YLRjCDRgtC10YHRgtGLIn19XX19CnsidHlwZSI6ImFwaS1yZXF1ZXN0LWJsb2IiLCJtZXNzYWdlIjp7InJvbGUiOiJhc3Npc3RhbnQiLCJjb250ZW50IjpbeyJ0eXBlIjoidGV4dCIsInRleHQiOiLRgdC70YPQttC10LHQvdCw0Y8g0YHRgtGA0L7QutCwLCDQsiDRhdC+0LQg0YDQsNCx0L7RgtGLINC90LUg0L/QvtC/0LDQtNCw0LXRgiJ9XX19CnsidHlwZSI6InVzZXIiLCJ0aW1lc3RhbXAiOiIyMDI2LTEyLTI0VDEyOjAwOjA5LjAwMFoiLCJtZXNzYWdlIjp7InJvbGUiOiJ1c2VyIiwiY29udGVudCI6W3sidHlwZSI6InRvb2xfcmVzdWx0IiwidG9vbF91c2VfaWQiOiJ0MSIsImlzX2Vycm9yIjp0cnVlLCJjb250ZW50IjoiYm9vbSJ9XX19CnsidHlwZSI6ImFzc2lzdGFudCIsInRpbWVzdGFtcCI6IjIwMjYtMTItMjRUMTI6MDE6MDAuMDAwWiIsIm1lc3NhZ2UiOnsicm9sZSI6ImFzc2lzdGFudCIsImNvbnRlbnQiOlt7InR5cGUiOiJ0b29sX3VzZSIsImlkIjoidDIiLCJuYW1lIjoiRWRpdCIsImlucHV0Ijp7ImZpbGVfcGF0aCI6Ii93b3JrL2RlbW8tYXBpL3NyYy9zZXJ2ZXIudHMiLCJvbGRfc3RyaW5nIjoiYSIsIm5ld19zdHJpbmciOiJiIn19XX19CnsidHlwZSI6ImFzc2lzdGFudCIsInRpbWVzdGFtcCI6IjIwMjYtMTItMjRUMTI6MDI6MDAuMDAwWiIsIm1lc3NhZ2UiOnsicm9sZSI6ImFzc2lzdGFudCIsImNvbnRlbnQiOlt7InR5cGUiOiJ0ZXh0IiwidGV4dCI6ItCY0YLQvtCzOiDQv9GA0LjRh9C40L3QsCDQvdCw0LnQtNC10L3QsC4ifV19fQo='
const TRAIL_SIZE = 1181

test('нажатие на задачу открывает ход работы агента', async ($, on) => {
  const paths: string[] = []
  on('command.register', () => ({ value: { command: 'agents-watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [{ ...AGENT, status: 'completed' }] as never }))
  on('clock.now', () => ({ value: 1_125_000 }))
  on('session.info', () => ({ value: { transcriptPath: '/t/main.jsonl' } as never }))
  on('fs.stat', (_, e) => {
    paths.push((e as { path: string }).path)

    return { value: { size: TRAIL_SIZE } as never }
  })
  on('fs.read', () => ({ value: { base64: TRAIL_BASE64 } as never }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'open-a1' })

  expect(paths[0]).toBe('/t/main/subagents/agent-a1.jsonl')
  expect((await ui.find({ type: 'Text', text: /^Почини тесты/ }))?.text).toBe(
    'Почини тесты demo-api',
  )
  expect(
    (await ui.find({ type: 'Text', text: /^Bash — / }))?.text,
  ).toBe('Bash — Прогнать тесты')
  expect(
    (await ui.find({ type: 'Text', text: /^npm test/ }))?.text,
  ).toBe('npm test -- --reporter dot --bail')
  expect((await ui.find({ type: 'Text', text: /^ошибка$/ }))?.text).toBe('ошибка')
  expect((await ui.find({ type: 'Text', text: /^Edit — / }))?.text).toBe(
    'Edit — src/server.ts',
  )
  expect(await ui.find({ type: 'Text', text: /Смотрю вывод тестов/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /служебная/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Итоговый отчёт$/ })).toBeDefined()
  expect(
    (await ui.find({ type: 'Text', text: /шагов с ошибкой/ }))?.text,
  ).toMatch(/записей в ходе работы 4 · шагов с ошибкой 1$/)

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /^Работает/ })).toBeDefined()
  await ui.unmount()
})

// ── Агенты воркфлоу ────────────────────────────────────────────────────────
// Движок не называет их в $.agent.list(): панель находит их по папкам запусков
// <сессия>/subagents/workflows/<runId>/ — журналу и записям хода работы.

const NOW = 2_000_000
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const toBase64 = (bytes: Uint8Array): string => {
  let out = ''
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at] ?? 0
    const b = bytes[at + 1] ?? 0
    const c = bytes[at + 2] ?? 0
    out += B64.charAt(a >> 2) + B64.charAt(((a & 3) << 4) | (b >> 4))
    out += at + 1 < bytes.length ? B64.charAt(((b & 15) << 2) | (c >> 6)) : '='
    out += at + 2 < bytes.length ? B64.charAt(c & 63) : '='
  }

  return out
}

const jsonl = (rows: unknown[]): string =>
  rows.map(row => JSON.stringify(row)).join('\n') + '\n'

const file = (name: string, size = 0, mtimeMs = 0) => ({
  name,
  kind: 'file',
  size,
  mtimeMs,
  isLink: false,
})

const dir = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })

// Диск сессии для теста: списки папок и содержимое файлов по путям.
const disk = (
  on: unknown,
  lists: Record<string, unknown[]>,
  files: Record<string, string>,
) => {
  const paths: string[] = []
  const bytesOf = (path: string) => new TextEncoder().encode(files[path] ?? '')
  const hook = on as (event: string, hook: (_: unknown, e: never) => unknown) => void
  hook('fs.list', (_, e: { path: string }) => ({ value: lists[e.path] ?? [] }))
  hook('fs.stat', (_, e: { path: string }) => {
    paths.push(e.path)

    return {
      value: { kind: 'file', size: bytesOf(e.path).length, mtimeMs: NOW, isLink: false },
    }
  })
  hook(
    'fs.read',
    (_, e: { path: string; as: string; offset?: number; length?: number }) => {
      if (e.as !== 'bytes') return { value: files[e.path] ?? '' }
      const from = e.offset ?? 0
      const bytes = bytesOf(e.path).subarray(from, from + (e.length ?? Infinity))

      return { value: { base64: toBase64(bytes) } }
    },
  )

  return paths
}

const launched = (runId: string, workflowName: string) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x' }] },
  toolUseResult: { status: 'async_launched', taskId: 't', workflowName, runId },
})

test('панель показывает агентов воркфлоу с именем воркфлоу, запуском и фазой', async ($, on) => {
  const runs = '/t/flow/subagents/workflows'
  const journal = jsonl([
    { type: 'launched', inputSha256: 'x' },
    { type: 'started', key: 'k1', agentId: 'w1', label: 'review:core', phase: 'Review' },
    { type: 'started', key: 'k2', agentId: 'w2', label: 'review:api', phase: 'Review' },
    { type: 'result', key: 'k2', agentId: 'w2', result: '{}' },
    { type: 'started', key: 'k3', agentId: 'w3', label: 'verify:api:1/1', phase: 'Verify' },
    // Тот же вызов скрипта начат заново другим агентом: первый своё отработал.
    { type: 'started', key: 'k3', agentId: 'w4', label: 'verify:api:1/1', phase: 'Verify' },
  ])
  // Время запуска агента — в записи хода работы: пересказ запроса пользователя
  // несёт время самого запроса, задание от скрипта — время запуска.
  const trail = jsonl([
    {
      type: 'user',
      timestamp: new Date(NOW - 600_000).toISOString(),
      message: {
        role: 'user',
        content: '[Workflow harness — user request] The harness relays it:\n  найди баги',
      },
    },
    {
      type: 'user',
      timestamp: new Date(NOW - 125_000).toISOString(),
      message: {
        role: 'user',
        content:
          '[Workflow harness — computed task] The computed task text follows:\n  Проверь модуль core',
      },
    },
    {
      type: 'assistant',
      timestamp: new Date(NOW - 120_000).toISOString(),
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 't1',
            name: 'Read',
            input: { file_path: '/work/demo-api/src/core.ts' },
          },
        ],
      },
    },
  ])
  const files: Record<string, string> = {
    // Оба запуска — одного воркфлоу: различает их только идентификатор запуска.
    '/t/flow.jsonl': jsonl([
      launched('wf_aaa-111', 'demo-audit'),
      { type: 'user', message: { role: 'user', content: 'workflowName и ничего больше' } },
      launched('wf_bbb-222', 'demo-audit'),
    ]),
    [`${runs}/wf_aaa-111/journal.jsonl`]: journal,
    [`${runs}/wf_aaa-111/agent-w1.jsonl`]: trail,
    // Второй запуск: журнал агентов ещё не назвал, метка и фаза — в meta.json.
    [`${runs}/wf_bbb-222/journal.jsonl`]: jsonl([{ type: 'launched', inputSha256: 'y' }]),
    [`${runs}/wf_bbb-222/agent-w5.meta.json`]: JSON.stringify({
      agentType: 'general-purpose',
      description: 'review:ui',
      workflowPhase: 'Review',
    }),
    [`${runs}/wf_bbb-222/agent-w6.meta.json`]: JSON.stringify({
      description: 'review:db',
      workflowPhase: 'Review',
    }),
  }
  const size = (path: string) => new TextEncoder().encode(files[path] ?? '').length
  const lists: Record<string, unknown[]> = {
    [runs]: [dir('wf_aaa-111'), dir('wf_bbb-222'), file('notes.txt', 1, NOW)],
    [`${runs}/wf_aaa-111`]: [
      file('journal.jsonl', size(`${runs}/wf_aaa-111/journal.jsonl`), NOW),
      file('agent-w1.jsonl', 100, NOW - 5_000),
      // Агента продолжали после паузы: meta.json переписан, запись начата раньше.
      file('agent-w1.meta.json', 10, NOW - 20_000),
      file('agent-w2.jsonl', 100, NOW - 60_000),
      file('agent-w2.meta.json', 10, NOW - 120_000),
      file('agent-w3.jsonl', 100, NOW - 90_000),
      file('agent-w3.meta.json', 10, NOW - 100_000),
      file('agent-w4.jsonl', 100, NOW - 1_000),
      file('agent-w4.meta.json', 10, NOW - 80_000),
    ],
    [`${runs}/wf_bbb-222`]: [
      file('journal.jsonl', size(`${runs}/wf_bbb-222/journal.jsonl`), NOW),
      file('agent-w5.jsonl', 100, NOW - 3_000),
      file('agent-w5.meta.json', 10, NOW - 70_000),
      // Запись молчит двадцать минут, а итога нет.
      file('agent-w6.jsonl', 100, NOW - 1_200_000),
      file('agent-w6.meta.json', 10, NOW - 1_500_000),
    ],
  }

  on('command.register', () => ({ value: { command: 'agents-watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: [AGENT] as never }))
  on('clock.now', () => ({ value: NOW }))
  on('session.info', () => ({ value: { transcriptPath: '/t/flow.jsonl' } as never }))
  const paths = disk(on, lists, files)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.tool.call({
    tool: 'Read',
    file_path: '/work/demo-api/src/core.ts',
    agentId: 'w1',
  })
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const text = async (pattern: RegExp) =>
      (await ui.find({ type: 'Text', text: pattern }))?.text

    // Обычный субагент и шесть агентов воркфлоу в одном списке.
    expect(await text(/^Работает/)).toMatch(/^Работает 4 из 7 · /)
    expect(await ui.find({ type: 'Button', text: /demo-api/ })).toBeDefined()
    expect(await text(/тыс\. токенов/)).toBe('42 тыс. токенов')

    // Заголовок запуска: имя воркфлоу и идентификатор запуска.
    expect(await text(/^Воркфлоу/)).toBe('Воркфлоу demo-audit')
    expect(await text(/^wf_aaa-111$/)).toBe('wf_aaa-111')
    expect(await text(/^wf_bbb-222$/)).toBe('wf_bbb-222')
    expect(await text(/^агентов работает 2 из 4$/)).toBeDefined()
    expect(await text(/^агентов работает 1 из 2$/)).toBeDefined()

    // У каждого агента — своя метка; у работающего ещё и пометка: воркфлоу, запуск, фаза.
    expect((await ui.find({ key: 'open-w1' }))?.text).toBe('review:core')
    expect((await ui.find({ key: 'open-w4' }))?.text).toBe('verify:api:1/1')
    expect((await ui.find({ key: 'open-w5' }))?.text).toBe('review:ui')
    expect(await text(/wf_aaa-111 · фаза Review$/)).toBe(
      'demo-audit · wf_aaa-111 · фаза Review',
    )
    expect(await text(/wf_aaa-111 · фаза Verify$/)).toBe(
      'demo-audit · wf_aaa-111 · фаза Verify',
    )
    expect(await text(/wf_bbb-222 · фаза Review$/)).toBe(
      'demo-audit · wf_bbb-222 · фаза Review',
    )

    // Статусы: итог в журнале, перезапуск вызова, замолчавшая запись.
    expect(await text(/^завершён$/)).toBe('завершён')
    expect(await text(/^перезапущен$/)).toBe('перезапущен')
    expect(await text(/^нет активности$/)).toBe('нет активности')
    expect(await text(/^2 мин 5 с$/)).toBe('2 мин 5 с')
    expect(await text(/^1 мин 0 с$/)).toBe('1 мин 0 с')
    // Закончивший агент — одной строкой под заголовком своего запуска.
    expect(await text(/^фаза Review$/)).toBe('фаза Review')
    expect(await ui.findAll({ type: 'Text', text: / · wf_aaa-111 · / })).toHaveLength(2)
    expect(await text(/^сейчас/)).toBe('сейчас: Read — src/core.ts')
    await ui.unmount()
  }

  // Ход агента воркфлоу кончился ошибкой: итога в журнале не будет.
  await $.turn.complete({
    answer: '',
    durationMs: 1,
    isAborted: false,
    turnId: 't5',
    agentId: 'w5',
    reason: 'error',
  })
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Работает/ }))?.text).toMatch(
    /^Работает 3 из 7 · /,
  )
  expect((await ui.find({ type: 'Text', text: /^упал$/ }))?.text).toBe('упал')
  expect(
    await ui.find({ type: 'Text', text: /^агентов работает 0 из 2$/ }),
  ).toBeDefined()

  // Подробности: запись хода работы лежит в папке запуска.
  await ui.press({ key: 'open-w1' })
  expect(paths).toContain(`${runs}/wf_aaa-111/agent-w1.jsonl`)
  expect(paths).not.toContain('/t/flow/subagents/agent-w1.jsonl')
  expect((await ui.find({ type: 'Text', text: /^воркфлоу / }))?.text).toBe(
    'воркфлоу demo-audit · wf_aaa-111 · фаза Review',
  )
  expect((await ui.find({ type: 'Text', text: /^Проверь/ }))?.text).toBe(
    'Проверь модуль core',
  )
  expect(await ui.find({ type: 'Text', text: /Сообщение агенту/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /тыс\. токенов/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Read — / }))?.text).toBe(
    'Read — src/core.ts',
  )

  await ui.press({ key: 'back' })
  expect(await ui.find({ type: 'Text', text: /^Воркфлоу demo-audit$/ })).toBeDefined()
  await ui.unmount()
})

test('имя воркфлоу берётся из результата вызова Workflow', async ($, on) => {
  const runs = '/t/live/subagents/workflows'
  const journal = jsonl([
    { type: 'started', key: 'k1', agentId: 'v1', label: 'scan:one', phase: 'Scan' },
  ])
  const files: Record<string, string> = {
    // В записи основного диалога запуск ещё не назван.
    '/t/live.jsonl': jsonl([{ type: 'user', message: { role: 'user', content: 'привет' } }]),
    [`${runs}/wf_ccc-333/journal.jsonl`]: journal,
  }
  const lists: Record<string, unknown[]> = {
    [runs]: [dir('wf_ccc-333')],
    [`${runs}/wf_ccc-333`]: [
      file('journal.jsonl', new TextEncoder().encode(journal).length, NOW),
      file('agent-v1.jsonl', 100, NOW - 2_000),
      file('agent-v1.meta.json', 10, NOW - 30_000),
    ],
  }

  on('command.register', () => ({ value: { command: 'agents-watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({
    result: {
      status: 'async_launched',
      taskId: 't9',
      workflowName: 'live-flow',
      runId: 'wf_ccc-333',
    },
  }))
  on('agent.list', () => ({ value: [] as never }))
  on('clock.now', () => ({ value: NOW }))
  on('session.info', () => ({ value: { transcriptPath: '/t/live.jsonl' } as never }))
  disk(on, lists, files)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  // Имя пока неизвестно: запуск всё равно виден и различим по идентификатору.
  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Работает/ }))?.text).toMatch(
    /^Работает 1 из 1 · /,
  )
  expect((await ui.find({ type: 'Text', text: /^Воркфлоу/ }))?.text).toBe('Воркфлоу')
  expect((await ui.find({ type: 'Text', text: /фаза Scan$/ }))?.text).toBe(
    'wf_ccc-333 · фаза Scan',
  )
  await ui.unmount()

  await $.tool.call({ tool: 'Workflow', script: 'export const meta = {}' } as never)
  await $.command.run({ command: 'agents-watch', args: '' } as never)

  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /^Воркфлоу/ }))?.text).toBe(
    'Воркфлоу live-flow',
  )
  expect((await ui.find({ type: 'Text', text: /фаза Scan$/ }))?.text).toBe(
    'live-flow · wf_ccc-333 · фаза Scan',
  )
  expect((await ui.find({ key: 'open-v1' }))?.text).toBe('scan:one')
  await ui.unmount()
})
