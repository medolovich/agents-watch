// Пометка агента воркфлоу: запуск, имя воркфлоу (пусто, пока не узнали) и фаза.
export type FlowTag = { runId: string; name: string; phase: string }

export type AgentRow = {
  id: string
  description: string
  parentId?: string
  status: string
  label: string
  startTime: number
  endTime: number
  tokenCount: number
  // Есть только у агента воркфлоу.
  flow?: FlowTag
}

export type Board = { now: number; rows: AgentRow[] }

export type StepNote = { at: number; tool: string; detail: string }

export type LastStep = {
  tool: string
  detail: string
  count: number
  at: number
  log?: StepNote[]
}

export type DetailEntry = {
  at: number
  kind: 'text' | 'tool' | 'inbox'
  title: string
  body: string
  isFailed: boolean
}

export type Detail = {
  agentId: string
  entries: DetailEntry[]
  total: number
  prompt: string
  report: string
  error: string
}

export type View = { agentId: string }

export type TurnEnd = { at: number; reason: string }

declare module 'claude-code' {
  interface PluginState {
    'agents-watch': {
      board: Shaped<Board>
      steps: Shaped<Record<string, LastStep>>
      view: Shaped<View>
      detail: Shaped<Detail>
      flows: Shaped<Record<string, string>>
      ends: Shaped<Record<string, TurnEnd>>
    }
  }
}
