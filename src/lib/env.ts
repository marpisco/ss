/**
 * Template defaults for the URL vars, resolved per request so a fresh deploy works on any host with no setup:
 * an unset app or share URL is the request's own origin, unset files default to the share URL (served by the Worker),
 * and an unset sign-in callback sits on the app URL. Vars that are set are kept as they are.
 */
export function withDefaults(env: Env, origin: string): Env {
  const publicBase = env.PUBLIC_BASE_URL || origin;
  const shareBase = env.SHARE_BASE_URL || origin;
  return {
    ...env,
    PUBLIC_BASE_URL: publicBase,
    SHARE_BASE_URL: shareBase,
    FILES_BASE_URL: env.FILES_BASE_URL || shareBase,
    OIDC_REDIRECT_URI: env.OIDC_REDIRECT_URI || `${publicBase}/auth/callback`,
  };
}

/** No FILES_BASE_URL (checked before the defaults): the Worker serves public files itself, at /<name> on the share host. */
export const workerServesFiles = (env: Env): boolean => !env.FILES_BASE_URL;
