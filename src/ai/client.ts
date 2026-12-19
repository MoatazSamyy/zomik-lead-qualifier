import Anthropic from "@anthropic-ai/sdk";
import type { AppConfig } from "@/config/env";

/**
 * The Anthropic client for the app.
 *
 * With ANTHROPIC_API_KEY set, that key is used. Without it the SDK looks for
 * the machine's own sign-in (`ant auth login`), which is how a developer
 * machine can run without a key. A deployment always has the key: the
 * config check refuses to start on Vercel without one.
 */
export function createAnthropicClient(
  anthropic: Pick<AppConfig["anthropic"], "apiKey">,
): Anthropic {
  return anthropic.apiKey ? new Anthropic({ apiKey: anthropic.apiKey }) : new Anthropic();
}
