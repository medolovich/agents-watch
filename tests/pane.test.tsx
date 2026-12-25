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
