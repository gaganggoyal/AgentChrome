// Heuristics for actions that need the user's confirmation (spec 12.6): purchases, messages,
// deletions, account changes, accepting terms, bookings. False positives cost one click; false
// negatives are backstopped by the system prompt and site permissions.

import type { ElementSummary } from '../core/types';

interface Rule {
  reason: string;
  re: RegExp;
}

/**
 * Spec 12.6 word boundary. JavaScript's `\b` only treats ASCII [A-Za-z0-9_] as word characters,
 * so `\büberweisen\b` never matches (there is no boundary before `ü`) and a listed word glued to
 * an accented letter matches inside a longer word. A match may not touch a Unicode letter, digit
 * or `_` on either side.
 */
function bounded(alternation: string, flags = 'i'): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternation})(?![\\p{L}\\p{N}_])`, `${flags}u`);
}

const RULES: Rule[] = [
  {
    reason: 'makes a purchase or payment',
    re: bounded(
      String.raw`buy( now| it now)?|purchase|place (your |my )?order|order now|complete (your |my )?(order|purchase)|check ?out|pay( now| \$?\d)?|confirm (and pay|payment|purchase|order)|proceed to (checkout|payment)|submit (payment|order)|subscribe|donate|start (my |your )?(free )?trial|upgrade (now|plan)|kaufen|zahlungspflichtig bestellen|jetzt bestellen|acheter|commander|payer|comprar|pagar|realizar pedido`,
    ),
  },
  {
    reason: 'sends a message or publishes content',
    re: bounded(
      'send( message| email| now| invite| invitation)?|post( comment| reply)?|publish|reply|tweet|share now|submit (review|comment|post|application)|envoyer|senden|enviar',
    ),
  },
  {
    reason: 'deletes data or closes an account',
    // "permanently" alone is not a deletion; "delete permanently" still matches through delete.
    re: bounded(
      'delete|erase|deactivate|close (my |your )?account|cancel (my |your )?(subscription|order|account|membership|plan)|empty trash|löschen|supprimer|eliminar|borrar',
    ),
  },
  {
    reason: 'changes account or security settings',
    re: bounded(
      'change (my |your )?(password|email|phone|address)|update (my |your )?(password|email)|reset password|enable two|disable two|turn off two|add (a )?(new )?(payment|card)|link (bank|account)',
    ),
  },
  {
    reason: 'moves money',
    re: bounded('transfer|withdraw|send money|confirm transfer|wire|überweisen|virement|transferir'),
  },
  {
    reason: 'accepts terms or signs an agreement',
    re: bounded(
      'i agree|agree (to|and)|accept (the )?(terms|agreement|conditions|contract|offer|invitation)|accept and (continue|sign)|sign (and submit|contract|agreement|document)|e-?sign',
    ),
  },
  {
    reason: 'makes a booking or reservation',
    re: bounded('book( now| it| this)?|reserve( now)?|confirm (booking|reservation|appointment)|schedule (appointment|now)'),
  },
];

/**
 * Single words from spec 12.6. Tested only after navigation phrases are removed, so "Sign in"
 * and "Order history" do not ask. The phrase rules above still see the original label, so
 * "Sign in and place order" asks because of "place order".
 */
const BARE_RULES: Rule[] = [
  { reason: 'makes a purchase or payment', re: bounded('order') },
  { reason: 'deletes data or closes an account', re: bounded('remove') },
  { reason: 'cancels a subscription', re: bounded('unsubscribe') },
  { reason: 'accepts terms or signs an agreement', re: bounded('accept|agree|sign') },
];

/**
 * View and account-navigation phrases. Stripped before the bare-word rules only (spec 12.6).
 * A fresh RegExp per call: a shared /g pattern would keep lastIndex.
 */
const NAV_PHRASE =
  String.raw`sign[-\s](?:in|up|on|out)|order (?:history|status|details|tracking)|track(?: (?:my|your|an|the))? order|sort order|order by|remove all filters|remove filters?|accept all|accept and close|accept & close`;

function stripNavPhrases(text: string): string {
  return text.replace(bounded(NAV_PHRASE, 'gi'), ' ').replace(/\s+/g, ' ').trim();
}

/** Cookie banners say "accept" all day; never ask for those. */
const COOKIE_RE = bounded(String.raw`cookies?|consent preferences`);

/** Phrase rules on the full label, then bare words on the label with navigation phrases removed. */
function labelVerdict(text: string): string | null {
  const label = text.replace(/\s+/g, ' ').trim();
  if (!label || COOKIE_RE.test(label)) return null;
  for (const rule of RULES) if (rule.re.test(label)) return rule.reason;
  const stripped = stripNavPhrases(label);
  for (const rule of BARE_RULES) if (rule.re.test(stripped)) return rule.reason;
  return null;
}

export interface ConsequentialVerdict {
  reason: string;
  label: string;
}

/** Why clicking this element is consequential, or null. */
export function consequentialClick(el: ElementSummary | null): ConsequentialVerdict | null {
  if (!el) return null;
  const label = (el.actionText || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const reason = labelVerdict(label);
  if (reason) return { reason, label };
  const isSubmit = el.inputType === 'submit' || el.inputType === 'image' || (el.role === 'button' && !!el.form);
  if (isSubmit && el.form && (el.form.hasPayment || el.form.hasPassword || el.form.fieldCount > 3)) {
    return { reason: formReason(el.form), label: label || 'Submit' };
  }
  return null;
}

function formReason(form: NonNullable<ElementSummary['form']>): string {
  if (form.hasPayment) return 'submits a form with payment details';
  if (form.hasPassword) return 'submits a form with a password';
  return `submits a form with ${form.fieldCount} fields`;
}

/**
 * Pressing Enter in a field submits its form: same rules as clicking that form's submit button.
 * `actionText` of a focused field is the text of its form's submit button (set by the page tools).
 */
export function consequentialEnter(focused: ElementSummary | null): ConsequentialVerdict | null {
  if (!focused?.form) return null;
  if (focused.form.hasPayment || focused.form.hasPassword || focused.form.fieldCount > 3) {
    return { reason: formReason(focused.form), label: 'Enter' };
  }
  if (focused.actionText) {
    const reason = labelVerdict(focused.actionText);
    if (reason) return { reason, label: 'Enter' };
  }
  return null;
}
