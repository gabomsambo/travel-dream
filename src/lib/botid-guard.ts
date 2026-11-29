import { checkBotId } from 'botid/server';

/**
 * Ask BotID whether the request is a bot.
 *
 * BotID throws when Vercel OIDC is not enabled or the upstream check fails.
 * Those are availability failures, not bot verdicts, so they fail open and let
 * the rate limiters decide; only a positive verdict is treated as a bot.
 */
export async function isBotRequest(): Promise<boolean> {
  try {
    const { isBot } = await checkBotId({ advancedOptions: { checkLevel: 'basic' } });
    return isBot;
  } catch (error) {
    console.warn(
      '[Auth] BotID check unavailable; continuing without it:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return false;
  }
}
