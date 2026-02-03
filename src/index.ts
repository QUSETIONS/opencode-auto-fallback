import type { Hooks, PluginInput, Part, UserMessage, Event } from "@opencode-ai/plugin"
import path from "path"

type ModelRef = {
  providerID: string
  modelID: string
}

type Toast = {
  variant: "info" | "success" | "warning" | "error"
  duration?: number
}

type Options = {
  enabled: boolean
  confirmCommand: string
  cancelCommand: string
  maxAttempts: number
  cooldownMs: number
  modelCacheMs: number
  confirmAutoAppend: boolean
  confirmCaseInsensitive: boolean
  requireTextModality: boolean
  ignoreRetryable: boolean
  providerErrorPatterns: Record<string, string[]>
  modelAllowlist: string[]
  modelDenylist: string[]
  statusCodes: number[]
  errorPatterns: string[]
  toast: Toast
}

type Last = {
  id: string
  sessionID: string
  parts: Part[]
  agent: string
  model: ModelRef
  system?: string
  tools?: Record<string, boolean>
}

type Pending = {
  next: ModelRef
  last: Last
  reason: string
  created: number
}

type Attempt = {
  tried: Set<string>
  at: number
}

type PatternSet = {
  allow: RegExp[]
  deny: RegExp[]
}

const DEFAULTS: Options = {
  enabled: true,
  confirmCommand: "/fallback yes",
  cancelCommand: "/fallback no",
  maxAttempts: 5,
  cooldownMs: 8000,
  modelCacheMs: 60000,
  confirmAutoAppend: true,
  confirmCaseInsensitive: true,
  requireTextModality: true,
  ignoreRetryable: true,
  providerErrorPatterns: {},
  modelAllowlist: [],
  modelDenylist: [],
  statusCodes: [401, 403, 404],
  errorPatterns: [
    "model not found",
    "not supported",
    "invalid model",
    "no api key",
    "api key",
    "unauthorized",
    "forbidden",
    "access denied",
  ],
  toast: {
    variant: "warning",
    duration: 8000,
  },
}

const key = (m: ModelRef) => `${m.providerID}/${m.modelID}`

const norm = (value: string) => value.trim().toLowerCase()

const toRegex = (pattern: string) => {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*")
  return new RegExp(`^${escaped}$`, "i")
}

const buildPatterns = (allow: string[], deny: string[]): PatternSet => {
  return {
    allow: allow.map(toRegex),
    deny: deny.map(toRegex),
  }
}

const matches = (patterns: RegExp[], value: string) => patterns.some((re) => re.test(value))

const firstText = (parts: Part[]) => {
  for (const part of parts) {
    if (part.type !== "text") continue
    if (part.ignored) continue
    const text = part.text.trim()
    if (!text) continue
    return text
  }
}

const markIgnored = (parts: Part[]) => {
  for (const part of parts) {
    if (part.type !== "text") continue
    part.ignored = true
  }
}

const isRetry = (parts: Part[]) => {
  return parts.some((part) => {
    if (part.type !== "text") return false
    const meta = part.metadata as any
    return Boolean(meta?.fallback?.of)
  })
}

const errorMessage = (err: { name: string; data?: { message?: string } }) => {
  if (err.data?.message) return String(err.data.message)
  return err.name
}

const shouldFallback = (err: any, cfg: Options, providerID?: string) => {
  if (!err) return false
  if (err.name === "ProviderAuthError") return true
  if (err.name === "MessageAbortedError") return false
  if (err.name === "MessageOutputLengthError") return false

  const msg = errorMessage(err)
  const lower = norm(msg)
  if (providerID) {
    const list = cfg.providerErrorPatterns[providerID]
    if (Array.isArray(list) && list.some((p) => lower.includes(p))) return true
  }

  if (err.name === "APIError") {
    const codeMatch = cfg.statusCodes.includes(err.data?.statusCode ?? -1)
    const msgMatch = cfg.errorPatterns.some((p) => lower.includes(p))
    if (codeMatch || msgMatch) return true
    if (cfg.ignoreRetryable && err.data?.isRetryable) return false
  }

  if (err.name === "UnknownError") {
    if (cfg.errorPatterns.some((p) => lower.includes(p))) return true
  }

  return false
}

const toParts = (parts: Part[], originalID: string) => {
  const meta = {
    fallback: {
      of: originalID,
    },
  }

  const marker = {
    type: "text" as const,
    text: " ",
    ignored: true,
    metadata: meta,
  }

  const mapped = parts.flatMap((part) => {
    if (part.type === "text") {
      return [
        {
          type: "text" as const,
          text: part.text,
          synthetic: part.synthetic,
          ignored: part.ignored,
          time: part.time,
          metadata: part.metadata,
        },
      ]
    }
    if (part.type === "file") {
      return [
        {
          type: "file" as const,
          mime: part.mime,
          filename: part.filename,
          url: part.url,
          source: part.source,
        },
      ]
    }
    if (part.type === "agent") {
      return [
        {
          type: "agent" as const,
          name: part.name,
          source: part.source,
        },
      ]
    }
    if (part.type === "subtask") {
      return [
        {
          type: "subtask" as const,
          prompt: part.prompt,
          description: part.description,
          agent: part.agent,
        },
      ]
    }
    return []
  })

  return [marker, ...mapped]
}

const loadConfig = async (input: PluginInput) => {
  const env = process.env.OPENCODE_FALLBACK_CONFIG
  const join = (base: string | undefined, ...parts: string[]) => (base ? path.join(base, ...parts) : undefined)
  const paths = [
    env,
    join(input.directory, ".opencode", "auto-fallback.json"),
    join(input.directory, ".opencode", "plugin", "auto-fallback.json"),
    join(input.directory, ".opencode", "plugins", "auto-fallback.json"),
    join(input.worktree, ".opencode", "auto-fallback.json"),
  ].filter(Boolean) as string[]

  for (const p of paths) {
    const file = Bun.file(p)
    const exists = await file.exists()
    if (!exists) continue
    const data = await file.json().catch(() => undefined)
    if (!data || typeof data !== "object") continue
    const cfg = data as Partial<Options>
    return {
      ...DEFAULTS,
      ...cfg,
      toast: {
        ...DEFAULTS.toast,
        ...(cfg.toast ?? {}),
      },
      modelAllowlist: Array.isArray(cfg.modelAllowlist) ? cfg.modelAllowlist : DEFAULTS.modelAllowlist,
      modelDenylist: Array.isArray(cfg.modelDenylist) ? cfg.modelDenylist : DEFAULTS.modelDenylist,
      statusCodes: Array.isArray(cfg.statusCodes) ? cfg.statusCodes : DEFAULTS.statusCodes,
      errorPatterns: Array.isArray(cfg.errorPatterns) ? cfg.errorPatterns.map(norm) : DEFAULTS.errorPatterns,
      providerErrorPatterns:
        cfg.providerErrorPatterns && typeof cfg.providerErrorPatterns === "object"
          ? Object.fromEntries(
              Object.entries(cfg.providerErrorPatterns).map(([k, v]) => [k, Array.isArray(v) ? v.map(norm) : []]),
            )
          : DEFAULTS.providerErrorPatterns,
    }
  }

  return DEFAULTS
}

export default async function AutoFallback(input: PluginInput): Promise<Hooks> {
  let cfg = await loadConfig(input)
  let patterns = buildPatterns(cfg.modelAllowlist, cfg.modelDenylist)
  const pending = new Map<string, Pending>()
  const last = new Map<string, Last>()
  const attempts = new Map<string, Attempt>()
  const cache = { list: [] as ModelRef[], at: 0 }

  const current = () => cfg
  const confirm = () => (current().confirmCaseInsensitive ? norm(current().confirmCommand) : current().confirmCommand)
  const cancel = () => (current().confirmCaseInsensitive ? norm(current().cancelCommand) : current().cancelCommand)

  const matchCommand = (text: string, value: string) => {
    if (current().confirmCaseInsensitive) return norm(text) === value
    return text.trim() === value
  }

  const refresh = async () => {
    cfg = await loadConfig(input)
    patterns = buildPatterns(cfg.modelAllowlist, cfg.modelDenylist)
    cache.list = []
    cache.at = 0
  }

  const getAttempts = (sessionID: string) => {
    const existing = attempts.get(sessionID)
    if (existing) return existing
    const entry = { tried: new Set<string>(), at: 0 }
    attempts.set(sessionID, entry)
    return entry
  }

  const modelList = async () => {
    const now = Date.now()
    if (now - cache.at < cfg.modelCacheMs && cache.list.length > 0) return cache.list

    const resp = await input.client.provider
      .list({
        query: {
          directory: input.directory,
        },
      })
      .catch(() => undefined)
    const all = resp?.data?.all ?? []
    const ordered = all.slice().sort((a, b) => {
      const aOpen = a.id.startsWith("opencode")
      const bOpen = b.id.startsWith("opencode")
      if (aOpen && !bOpen) return -1
      if (!aOpen && bOpen) return 1
      return a.id.localeCompare(b.id)
    })

    const models = ordered.flatMap((provider) => {
      const ids = Object.keys(provider.models).sort((a, b) => a.localeCompare(b))
      return ids.flatMap((modelID) => {
        const value = `${provider.id}/${modelID}`
        if (patterns.allow.length > 0 && !matches(patterns.allow, value)) return []
        if (patterns.deny.length > 0 && matches(patterns.deny, value)) return []
        const info = provider.models[modelID]
        if (cfg.requireTextModality && info?.modalities) {
          const inputOk = info.modalities.input?.includes("text") ?? true
          const outputOk = info.modalities.output?.includes("text") ?? true
          if (!inputOk || !outputOk) return []
        }
        return [{ providerID: provider.id, modelID }]
      })
    })

    cache.list = models
    cache.at = now
    return models
  }

  const pickNext = (list: ModelRef[], current: ModelRef | undefined, tried: Set<string>) => {
    if (list.length === 0) return
    const currentKey = current ? key(current) : undefined
    const start = currentKey ? list.findIndex((m) => key(m) === currentKey) : -1
    const ordered = start >= 0 ? [...list.slice(start + 1), ...list.slice(0, start + 1)] : list
    for (const item of ordered) {
      const k = key(item)
      if (tried.has(k)) continue
      return item
    }
  }

  const notify = async (text: string) => {
    await input.client.tui
      .showToast({
        body: {
          message: text,
          variant: cfg.toast.variant,
          duration: cfg.toast.duration,
        },
      })
      .catch(() => {})
  }

  const showPending = async (sessionID: string, item: Pending) => {
    const from = key(item.last.model)
    const to = key(item.next)
    const msg = `Model ${from} failed: ${item.reason}. Switch to ${to}? Type ${cfg.confirmCommand} to continue or ${cfg.cancelCommand} to cancel.`
    await notify(msg)
    if (!cfg.confirmAutoAppend) return
    await input.client.tui
      .appendPrompt({
        body: {
          text: cfg.confirmCommand,
        },
      })
      .catch(() => {})
  }

  const handleConfirm = async (sessionID: string, cmd: string) => {
    const item = pending.get(sessionID)
    if (!item) {
      await notify("No pending fallback request.")
      return
    }
    if (matchCommand(cmd, cancel())) {
      pending.delete(sessionID)
      attempts.delete(sessionID)
      await notify("Fallback cancelled.")
      return
    }
    if (!matchCommand(cmd, confirm())) return

    pending.delete(sessionID)
    const attempt = getAttempts(sessionID)
    attempt.tried.add(key(item.next))
    attempt.at = Date.now()

    await notify(`Switching to ${key(item.next)} and retrying...`)

    await input.client.session
      .prompt({
        path: {
          id: sessionID,
        },
        body: {
          model: item.next,
          agent: item.last.agent,
          system: item.last.system,
          tools: item.last.tools,
          parts: toParts(item.last.parts, item.last.id),
        },
      })
      .catch(() => {})
  }

  const handleError = async (evt: Extract<Event, { type: "session.error" }>) => {
    const props = evt.properties
    const err = props.error
    if (!err) return
    const sessionID = props.sessionID
    if (!sessionID) return
    if (pending.has(sessionID)) return

    const item = last.get(sessionID)
    if (!item) return
    if (!shouldFallback(err, cfg, item.model.providerID)) return

    const attempt = getAttempts(sessionID)
    if (Date.now() - attempt.at < cfg.cooldownMs) return

    attempt.tried.add(key(item.model))

    const fallbackCount = Math.max(0, attempt.tried.size - 1)
    if (fallbackCount >= cfg.maxAttempts) {
      await notify("Fallback stopped: maximum attempts reached.")
      return
    }

    const list = await modelList()
    const next = pickNext(list, item.model, attempt.tried)
    if (!next) {
      await notify("No available models to fall back to.")
      return
    }

    const reason = errorMessage(err)
    const record: Pending = {
      next,
      last: item,
      reason,
      created: Date.now(),
    }

    pending.set(sessionID, record)
    attempt.at = Date.now()

    await showPending(sessionID, record)
  }

  return {
    config: async () => {
      await refresh()
    },
    event: async ({ event }) => {
      if (!cfg.enabled) return
      if (event.type !== "session.error") return
      await handleError(event)
    },
    "chat.message": async (input, output) => {
      if (!cfg.enabled) return

      const text = firstText(output.parts)
      const sessionID = output.message.sessionID

      if (text && (matchCommand(text, confirm()) || matchCommand(text, cancel()))) {
        markIgnored(output.parts)
        await handleConfirm(sessionID, text)
        return
      }

      const msg = output.message as UserMessage
      last.set(sessionID, {
        id: msg.id,
        sessionID,
        parts: output.parts,
        agent: msg.agent,
        model: msg.model,
        system: msg.system,
        tools: msg.tools,
      })
      pending.delete(sessionID)
      if (!isRetry(output.parts)) attempts.delete(sessionID)
    },
    "experimental.chat.messages.transform": async (_input, output) => {
      const replaced = new Set<string>()
      for (const msg of output.messages) {
        for (const part of msg.parts) {
          if (part.type !== "text") continue
          const meta = part.metadata as any
          const of = meta?.fallback?.of
          if (!of) continue
          replaced.add(String(of))
        }
      }
      if (replaced.size === 0) return
      output.messages = output.messages.filter((msg) => !replaced.has(msg.info.id))
    },
  }
}
