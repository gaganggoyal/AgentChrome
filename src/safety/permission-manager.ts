// Permission manager (spec 12.1, 12.2, 12.4, 12.5 steps 3, 4, 7, 8). One instance per run.
// Storage and the UI come in through deps, so this file has no chrome.* and is unit-tested.

import type {
  ActionReason,
  PermissionDecision,
  PermissionRequest,
  Permissions,
  SiteAccess,
} from '../core/interfaces';
import type { PermissionMode } from '../core/types';
import type { Prompter } from '../shared/prompts';
import { escapeInvisible, oneLine } from '../shared/text';
import { normalizeHost } from '../shared/urls';
import { isBlockedHost, isForcePrompt } from './domain-lists';

export interface StoredGrant {
  host: string;
  subdomains: boolean;
  createdAt: number;
}

export interface SiteLists {
  /** User additions to the built-in list. */
  extra: string[];
  /** Built-in entries the user removed. */
  removed: string[];
}

export interface PermissionSettings {
  mode: PermissionMode;
  blocked: SiteLists;
  forcePrompt: SiteLists;
  /** Advanced: in Auto mode, consequential actions still ask unless this is false. */
  confirmConsequentialInAuto: boolean;
}

export interface PermissionManagerDeps {
  settings: PermissionSettings;
  /** Snapshot of "always" grants, loaded before the run. */
  grants: readonly StoredGrant[];
  saveGrant(g: StoredGrant): Promise<void>;
  prompter: Prompter;
  /** Host of the tab the task was started from: it may be read without a prompt. */
  startHost?: string;
  now?: () => number;
}

export const siteDenied = (host: string): string => `Error: The user did not allow the agent to act on ${host}.`;
export const siteBlocked = (host: string): string => `Error: ${host} is blocked by the user's site settings.`;

const ACTION_DENIED: Record<ActionReason, string> = {
  consequential: 'The user did not confirm this action',
  javascript: 'The user did not allow running JavaScript',
  sensitive_site: 'The user did not confirm this action',
  exfiltration: 'The user did not allow opening this address',
  download: 'The user did not allow this download',
};

/** Reasons that always ask, in every mode (spec 12.5 step 8, 13.5, 12.6 downloads, 12.4). */
const ALWAYS_CONFIRM: ReadonlySet<ActionReason> = new Set(['javascript', 'exfiltration', 'download', 'sensitive_site']);

export class PermissionManager implements Permissions {
  private readonly lasting: StoredGrant[];
  private readonly run = new Map<string, boolean>();
  private readonly startHost: string;

  constructor(private readonly deps: PermissionManagerDeps) {
    this.lasting = [...deps.grants];
    this.startHost = normalizeHost(deps.startHost ?? '');
  }

  get mode(): PermissionMode {
    return this.deps.settings.mode;
  }

  isBlocked(host: string): boolean {
    const { extra, removed } = this.deps.settings.blocked;
    return isBlockedHost(host, extra, removed);
  }

  private isSensitive(host: string): boolean {
    const { extra, removed } = this.deps.settings.forcePrompt;
    return isForcePrompt(host, extra, removed);
  }

  private hasGrant(host: string): boolean {
    const h = normalizeHost(host);
    if (this.run.has(h)) return true;
    for (const [g, subdomains] of this.run) if (subdomains && h.endsWith(`.${g}`)) return true;
    return this.lasting.some((g) => {
      const gh = normalizeHost(g.host);
      return h === gh || (g.subdomains && h.endsWith(`.${gh}`));
    });
  }

  wouldAllow(host: string, access: SiteAccess): boolean {
    const h = normalizeHost(host);
    if (!h) return true;
    if (this.isBlocked(h)) return false;
    if (access !== 'read' && this.isSensitive(h)) return false;
    if (this.mode === 'auto') return true;
    if (this.hasGrant(h)) return true;
    return access === 'read' && h === this.startHost;
  }

  grantForRun(hosts: string[]): void {
    for (const host of hosts) {
      const h = normalizeHost(host);
      if (h && !this.isBlocked(h)) this.run.set(h, this.run.get(h) ?? false);
    }
  }

  async check(req: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> {
    return req.kind === 'site' ? this.checkSite(req, signal) : this.checkAction(req, signal);
  }

  private async checkSite(req: Extract<PermissionRequest, { kind: 'site' }>, signal: AbortSignal): Promise<PermissionDecision> {
    const host = normalizeHost(req.host);
    if (!host) return { allowed: true };
    if (this.isBlocked(host)) return { allowed: false, message: siteBlocked(host) };

    // Sensitive sites: every act or navigation needs a one-time confirmation, in every mode.
    if (req.access !== 'read' && this.isSensitive(host)) {
      const r = await this.deps.prompter.ask(
        { kind: 'site', tool: req.tool, host, url: safeUrl(req.url), access: req.access, allowLasting: false, sensitive: true },
        signal,
      );
      return r.decision === 'deny' ? { allowed: false, message: siteDenied(host) } : { allowed: true };
    }
    if (this.wouldAllow(host, req.access)) return { allowed: true };

    const r = await this.deps.prompter.ask(
      { kind: 'site', tool: req.tool, host, url: safeUrl(req.url), access: req.access, allowLasting: true, sensitive: false },
      signal,
    );
    switch (r.decision) {
      case 'deny':
        return { allowed: false, message: siteDenied(host) };
      case 'once':
        return { allowed: true };
      case 'run':
        this.run.set(host, Boolean(r.subdomains));
        return { allowed: true };
      case 'always': {
        const grant: StoredGrant = { host, subdomains: Boolean(r.subdomains), createdAt: (this.deps.now ?? Date.now)() };
        this.lasting.push(grant);
        await this.deps.saveGrant(grant);
        return { allowed: true };
      }
    }
  }

  private async checkAction(req: Extract<PermissionRequest, { kind: 'action' }>, signal: AbortSignal): Promise<PermissionDecision> {
    const host = normalizeHost(req.host);
    if (host && this.isBlocked(host)) return { allowed: false, message: siteBlocked(host) };
    const mustAsk =
      ALWAYS_CONFIRM.has(req.reason) ||
      this.mode !== 'auto' ||
      this.deps.settings.confirmConsequentialInAuto ||
      (host !== '' && this.isSensitive(host));
    if (!mustAsk) return { allowed: true };
    const summary = escapeInvisible(oneLine(req.summary, 300));
    const r = await this.deps.prompter.ask(
      {
        kind: 'action',
        tool: req.tool,
        host,
        url: safeUrl(req.url),
        reason: req.reason,
        summary,
        ...(req.detail !== undefined ? { detail: req.detail } : {}),
      },
      signal,
    );
    return r.allowed ? { allowed: true } : { allowed: false, message: `Error: ${ACTION_DENIED[req.reason]}: ${summary}.` };
  }
}

/** What the approver reads must show exactly what will happen: no hidden characters (spec 12.6). */
function safeUrl(url: string): string {
  return escapeInvisible(oneLine(url, 2048));
}
