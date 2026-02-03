# OpenCode Auto Fallback Plugin

Automatically switches to the next available model when the current model cannot chat (missing API key, unsupported model, not found, etc.), and resumes the same work **after user confirmation**.

This plugin uses the same model list as `/models` (via the provider list endpoint), so it only falls back to models that are actually available in the current OpenCode instance.

## Features

- Detects non-chat / invalid-model errors and proposes a fallback
- Uses `/models` list ordering (opencode providers first, then alphabetical)
- Requires user confirmation without blocking the workflow
- Retries the **original user message** with the next model
- Configurable allowlist/denylist and error matching
- Avoids duplicate prompts in the LLM context

## Install

### Option A: Local plugin (no build)
1. Copy `src/index.ts` into your project at `.opencode/plugin/auto-fallback.ts` (or `.opencode/plugins/`)
2. Restart OpenCode

### Option B: GitHub repo (recommended)
1. Clone this repo
2. Build once:

```bash
bun install
bun run build
```

3. Add the built plugin to your `opencode.json`:

```json
{
  "plugin": ["file:///ABSOLUTE/PATH/TO/opencode-auto-fallback/dist/index.js"]
}
```

Restart OpenCode.

## Usage

When a non-chat error occurs, the plugin will show a toast and pre-fill the prompt with the confirmation command:

- Confirm: `/fallback yes`
- Cancel: `/fallback no`

After confirmation, the plugin re-sends the last user message with the next model.

## Demo (text)

Typical flow:

```
Model openai/bad-model failed: Model not found.
Switch to anthropic/claude-3-5-sonnet? Type /fallback yes to continue or /fallback no to cancel.
```

To record a quick terminal demo:

```bash
brew install asciinema   # macOS
sudo apt install asciinema # Ubuntu/Debian
asciinema rec demo.cast
# reproduce the failure and confirm flow, then Ctrl+D
```

Upload `demo.cast` to asciinema.org or attach it to the GitHub release.

## Configuration

Create a JSON config file in one of these locations (first match wins):

1. `OPENCODE_FALLBACK_CONFIG` (absolute path)
2. `.opencode/auto-fallback.json`
3. `.opencode/plugin/auto-fallback.json`
4. `.opencode/plugins/auto-fallback.json`

Example: `config.example.json`

```json
{
  "enabled": true,
  "confirmCommand": "/fallback yes",
  "cancelCommand": "/fallback no",
  "maxAttempts": 5,
  "cooldownMs": 8000,
  "modelCacheMs": 60000,
  "confirmAutoAppend": true,
  "confirmCaseInsensitive": true,
  "requireTextModality": true,
  "ignoreRetryable": true,
  "providerErrorPatterns": {
    "openai": ["does not exist", "invalid model", "not supported"],
    "anthropic": ["model is not supported", "not allowed"],
    "google": ["model not found", "unsupported model"]
  },
  "modelAllowlist": [],
  "modelDenylist": [],
  "statusCodes": [401, 403, 404],
  "errorPatterns": ["model not found", "not supported", "invalid model", "no api key"],
  "toast": {
    "variant": "warning",
    "duration": 8000
  }
}
```

### Options

- `enabled` (boolean): enable/disable plugin.
- `confirmCommand` (string): user confirmation command.
- `cancelCommand` (string): user cancel command.
- `maxAttempts` (number): max fallback models to try (does not count the original model).
- `cooldownMs` (number): minimum time between fallback prompts per session.
- `modelCacheMs` (number): cache provider/model list for this duration.
- `confirmAutoAppend` (boolean): pre-fill the input with the confirm command.
- `confirmCaseInsensitive` (boolean): case-insensitive confirm/cancel matching.
- `requireTextModality` (boolean): only consider models that support text input/output when modality info is present.
- `ignoreRetryable` (boolean): skip fallback when the error is marked retryable (unless status/message matches).
- `providerErrorPatterns` (object): provider-specific error patterns by provider ID.
- `modelAllowlist` (array): list of model patterns to allow (supports `*`).
- `modelDenylist` (array): list of model patterns to deny (supports `*`).
- `statusCodes` (array): HTTP status codes that trigger fallback.
- `errorPatterns` (array): substring patterns (case-insensitive) that trigger fallback.
- `toast.variant` (`info` | `success` | `warning` | `error`)
- `toast.duration` (ms)

## Notes

- This plugin never changes OpenCode core behavior; it only reacts to errors.
- If no model is available, it will notify you and stop.
- For best results, keep `/models` up-to-date and connected providers configured.

## Development

```bash
bun install
bun run typecheck
bun run build
```

## CI/Release

- CI: `.github/workflows/ci.yml` runs typecheck + build on push/PR
- Release: tag `vX.Y.Z` to build and attach a zip to GitHub Releases

## License

MIT
