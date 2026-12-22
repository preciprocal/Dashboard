// lib/ai/drafts.ts
// Shared pieces of the two draft-writing agents (lib/ai/support-agent.ts,
// lib/ai/lifecycle-agent.ts): the Claude call with a JSON schema, and the
// dash checks. Drafts land in ai_drafts (migration 0077) and nothing here
// sends anything: a person approves every draft in the ERP.
import type Anthropic from '@anthropic-ai/sdk';
import type { ZodType } from 'zod';
import { anthropic, createMessage, extractText, extractJsonString, logUsage, FAST_MODEL } from '@/lib/ai/claude';

/** createMessage always runs FAST_MODEL (claude-sonnet-5-5) unless it declines. */
export const DRAFT_MODEL = FAST_MODEL;

export const aiConfigured = (): boolean => anthropic !== null;

const DASHES = /[\u2012\u2013\u2014\u2015]/;

/** True when the text contains an em, en or figure dash. */
export function hasDashes(text: string): boolean {
  return DASHES.test(text);
}

/**
 * One Claude call that must come back as JSON matching `schema` (sent as
 * output_config.format) and `validator` (checked again here, because the
 * refusal fallback model and a truncated reply are both possible).
 * Returns null on any failure; the caller then writes no draft.
 */
export async function draftJson<T>(opts: {
  label: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  validator: ZodType<T>;
  maxTokens?: number;
  /** Earlier turns, for a retry that tells the model what was wrong. */
  history?: Anthropic.MessageParam[];
}): Promise<{ value: T; model: string; raw: string } | null> {
  if (!aiConfigured()) return null;
  try {
    const response = await createMessage({
      max_tokens: opts.maxTokens ?? 2000,
      system: opts.system,
      messages: [...(opts.history ?? []), { role: 'user', content: opts.user }],
      output_config: { format: { type: 'json_schema', schema: opts.schema } },
    });
    logUsage(opts.label, response);
    if ((response.stop_reason as string) === 'refusal') return null;
    const raw = extractText(response);
    const parsed = opts.validator.safeParse(JSON.parse(extractJsonString(raw)));
    if (!parsed.success) {
      console.warn(`[${opts.label}] draft failed validation:`, parsed.error.issues.slice(0, 3));
      return null;
    }
    return { value: parsed.data, model: response.model, raw };
  } catch (err) {
    console.error(`[${opts.label}] Claude call failed:`, err);
    return null;
  }
}
