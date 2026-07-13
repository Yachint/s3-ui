// Typed env loading with fail-fast validation.

export interface Config {
  r2AccountId: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
  authUsername: string;
  authPin: string;
  sessionSecret: string;
  apiKey: string;
  publicBaseUrl: string;
  historyDbPath: string;
  port: number;
  nodeEnv: string;
}

const REQUIRED_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "AUTH_USERNAME",
  "AUTH_PIN",
  "SESSION_SECRET",
  "API_KEY",
  "PUBLIC_BASE_URL",
] as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing: string[] = [];

  for (const key of REQUIRED_KEYS) {
    if (!env[key] || env[key]!.trim() === "") {
      missing.push(key);
    }
  }

  const authPin = env.AUTH_PIN ?? "";
  if (authPin && !/^\d{4}$/.test(authPin)) {
    missing.push("AUTH_PIN (must be exactly 4 digits)");
  }

  const sessionSecret = env.SESSION_SECRET ?? "";
  if (sessionSecret && sessionSecret.length < 32) {
    missing.push("SESSION_SECRET (must be >= 32 chars)");
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing/invalid required environment variables: ${missing.join(", ")}`
    );
  }

  const port = env.PORT ? Number(env.PORT) : 8787;
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  return {
    r2AccountId: env.R2_ACCOUNT_ID!,
    r2AccessKeyId: env.R2_ACCESS_KEY_ID!,
    r2SecretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    r2Bucket: env.R2_BUCKET!,
    authUsername: env.AUTH_USERNAME!,
    authPin: env.AUTH_PIN!,
    sessionSecret: env.SESSION_SECRET!,
    apiKey: env.API_KEY!,
    publicBaseUrl: env.PUBLIC_BASE_URL!.replace(/\/+$/, ""),
    historyDbPath: env.HISTORY_DB_PATH?.trim() || "./data/history.sqlite",
    port,
    nodeEnv: env.NODE_ENV ?? "development",
  };
}
