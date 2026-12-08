// Built-in site lists (spec 12.4). Users can add to and remove from both in Options.

import { hostMatches, normalizeHost } from '../shared/urls';

/** The agent never acts on these. */
export const BUILTIN_BLOCKED: readonly string[] = [
  'chromewebstore.google.com',
  'passwords.google.com',
  'myaccount.google.com',
  'vault.bitwarden.com',
  '1password.com',
  'lastpass.com',
  'dashlane.com',
  'keepersecurity.com',
  'nordpass.com',
];

/** Every action here needs a one-time confirmation, in every mode (financial and similar sites). */
export const BUILTIN_FORCE_PROMPT: readonly string[] = [
  'paypal.com',
  'venmo.com',
  'cash.app',
  'wise.com',
  'revolut.com',
  'stripe.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'capitalone.com',
  'americanexpress.com',
  'discover.com',
  'usbank.com',
  'pnc.com',
  'ally.com',
  'sofi.com',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
  'etrade.com',
  'robinhood.com',
  'interactivebrokers.com',
  'coinbase.com',
  'binance.com',
  'kraken.com',
  'crypto.com',
  'gemini.com',
  'hsbc.com',
  'barclays.co.uk',
  'lloydsbank.com',
  'natwest.com',
  'santander.com',
  'monzo.com',
  'n26.com',
  'irs.gov',
  'ssa.gov',
  'login.gov',
  'healthcare.gov',
  'mychart.org',
];

/**
 * Hosts whose name says they are a bank or credit union (examplebank.com, bank.example.com).
 * The `bank…` alternative is anchored to a label boundary so the "bank" inside embankment.com
 * does not match (spec 12.4). bankrate.com still matches.
 */
const BANK_LABEL_RE =
  /(^|[.-])(bank|banking|creditunion|onlinebanking|netbanking)([.-]|$)|(^|[.-])bank[a-z]*\.|[a-z]+bank\./;

export function inList(host: string, list: readonly string[]): boolean {
  return list.some((d) => hostMatches(host, d));
}

export function isForcePrompt(host: string, extra: readonly string[], removed: readonly string[]): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (inList(h, removed)) return false;
  return inList(h, BUILTIN_FORCE_PROMPT) || inList(h, extra) || BANK_LABEL_RE.test(h);
}

export function isBlockedHost(host: string, extra: readonly string[], removed: readonly string[]): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (inList(h, removed)) return false;
  return inList(h, BUILTIN_BLOCKED) || inList(h, extra);
}
