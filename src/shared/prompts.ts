// Questions the agent asks the user, and their answers. Shared by the permission manager, the
// orchestrator and the side panel (spec 17.1 cards). No chrome.* here.

import type { ActionReason, SiteAccess } from '../core/interfaces';

export type SiteDecision = 'once' | 'run' | 'always' | 'deny';

export type PromptSpec =
  | {
      kind: 'site';
      tool: string;
      host: string;
      url: string;
      access: SiteAccess;
      /** False on force-prompt (sensitive) sites: only "Allow once" and "Deny" are offered. */
      allowLasting: boolean;
      sensitive: boolean;
    }
  | {
      kind: 'action';
      tool: string;
      host: string;
      url: string;
      reason: ActionReason;
      summary: string;
      /** Shown in a monospace box; invisible characters are already escaped. */
      detail?: string;
    }
  | { kind: 'plan'; domains: string[]; approach: string[] }
  | { kind: 'question'; question: string; options?: string[] }
  | { kind: 'continue'; steps: number };

export type PromptKind = PromptSpec['kind'];

export type PromptResponse =
  | { kind: 'site'; decision: SiteDecision; subdomains?: boolean }
  | { kind: 'action'; allowed: boolean }
  | { kind: 'plan'; approved: boolean; feedback?: string }
  | { kind: 'question'; answer: string }
  | { kind: 'continue'; proceed: boolean };

export type ResponseFor<K extends PromptKind> = Extract<PromptResponse, { kind: K }>;

/** Shows a prompt and waits for the answer. Rejects with CancelledError when the signal aborts. */
export interface Prompter {
  ask<S extends PromptSpec>(spec: S, signal: AbortSignal): Promise<ResponseFor<S['kind']>>;
}

/** A one-line title for a prompt (side panel card header, notification text). */
export function promptTitle(spec: PromptSpec): string {
  switch (spec.kind) {
    case 'site': {
      const verb = spec.access === 'read' ? 'read' : spec.access === 'navigate' ? 'open' : 'act on';
      return spec.sensitive
        ? `${spec.host} is a sensitive site. Allow this one action?`
        : `Allow the agent to ${verb} ${spec.host}?`;
    }
    case 'action':
      return ACTION_TITLES[spec.reason];
    case 'plan':
      return 'Approve the plan?';
    case 'question':
      return 'The agent has a question';
    case 'continue':
      return `The agent has taken ${spec.steps} steps. Continue?`;
  }
}

const ACTION_TITLES: Record<ActionReason, string> = {
  consequential: 'Confirm this action',
  javascript: 'Allow the agent to run JavaScript on this page?',
  sensitive_site: 'Confirm this action on a sensitive site',
  exfiltration: 'This address could send page data to another site. Open it?',
  download: 'Allow this download?',
};
