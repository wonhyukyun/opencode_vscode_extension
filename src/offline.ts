/**
 * Environment that keeps the engine off the internet, for on-premise installs.
 *
 * The engine ships a catalog of hosted providers (OpenCode's own free models, Anthropic, OpenAI,
 * OpenRouter and so on). Out of the box it lists OpenCode's free models, downloads a newer catalog
 * from models.opencode.ai, checks for updates, and enables any hosted provider whose API key is
 * in the environment. With an empty catalog none of those providers exist, so only the providers
 * written in `opencode.json` are left.
 */
export const EMPTY_MODEL_CATALOG = "{}\n"

/**
 * `catalogPath` is a file holding `EMPTY_MODEL_CATALOG`. A catalog the user already points the
 * engine at (`OPENCODE_MODELS_PATH`) is kept, so a site can supply its own.
 */
export function offlineEnv(env: Readonly<Record<string, string | undefined>>, catalogPath: string): Record<string, string> {
  return {
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_FREE_MODELS: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_MODELS_PATH: env.OPENCODE_MODELS_PATH?.trim() ? env.OPENCODE_MODELS_PATH : catalogPath,
  }
}
