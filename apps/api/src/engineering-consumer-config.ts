const GEMINI_KEY_NAME = /^GEMINI_API_KEY\d*$/i;
const OPENROUTER_KEY_NAME = /^OPEN_?ROUTER_(?:API_)?KEY\d*$/i;

function hasCredential(env: Record<string, unknown>, pattern: RegExp): boolean {
  return Object.entries(env).some(([name, value]) =>
    pattern.test(name) && typeof value === "string" && value.trim().length > 0
  );
}

/**
 * Runtime prerequisites for the engineering queue consumer.
 *
 * Provider keys intentionally accept the numbered and legacy aliases supported
 * by providerEnv (for example GEMINI_API_KEY1, OPEN_ROUTER_KEY1, Gemini_Api_Key,
 * and OpenRouter_Api_Key). Requiring only one exact alias silently disabled the
 * consumer when a valid provider key existed under another supported name.
 */
export function isEngineeringConsumerConfigured(env: Record<string, unknown>): boolean {
  const requiredStrings = [
    "LEARNING_DATABASE_URL",
    "NEON_FILES_FUNCTION_URL",
    "ENGINEERING_EVIDENCE_SERVICE_TOKEN",
    "ENGINEERING_RUNNER_ATTESTATION_PRIVATE_KEY",
    "ENGINEERING_RUNNER_ATTESTATION_PUBLIC_KEY",
    "ENGINEERING_UPLOAD_HMAC_SECRET",
    "GITHUB_APP_ID",
    "GITHUB_APP_INSTALLATION_ID",
    "GITHUB_APP_PRIVATE_KEY",
  ];
  if (env.ENGINEERING_CONSUMER_ENABLED !== "true"
    || env.ENGINEERING_QUEUE_CONSUMER_CONFIGURED !== "true"
    || !env.ENGINEERING_QUEUE
    || !requiredStrings.every((key) => typeof env[key] === "string" && (env[key] as string).trim().length > 0)) {
    return false;
  }

  const appId = env.GITHUB_APP_ID as string;
  const installationId = env.GITHUB_APP_INSTALLATION_ID as string;
  if (!/^[1-9][0-9]{0,15}$/.test(appId)
    || !/^[1-9][0-9]{0,19}$/.test(installationId)
    || !Number.isSafeInteger(Number(appId))
    || !Number.isSafeInteger(Number(installationId))) {
    return false;
  }

  if ((env.ENGINEERING_EVIDENCE_SERVICE_TOKEN as string).length < 32
    || (env.ENGINEERING_UPLOAD_HMAC_SECRET as string).length < 32) {
    return false;
  }

  return hasCredential(env, GEMINI_KEY_NAME) && hasCredential(env, OPENROUTER_KEY_NAME);
}
