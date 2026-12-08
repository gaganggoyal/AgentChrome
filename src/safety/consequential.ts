// Heuristics for actions that need the user's confirmation (spec 12.6): purchases, messages,
// deletions, account changes, accepting terms, bookings. False positives cost one click; false
// negatives are backstopped by the system prompt and site permissions.

import type { ElementSummary } from '../core/types';

interface Rule {
  reason: string;
  re: RegExp;
}

const RULES: Rule[] = [
  {
    reason: 'makes a purchase or payment',
    re: /\b(buy( now| it now)?|purchase|place (your |my )?order|order now|complete (your |my )?(order|purchase)|check ?out|pay( now| \$?\d)?|confirm (and pay|payment|purchase|order)|proceed to (checkout|payment)|submit (payment|order)|subscribe|donate|start (my |your )?(free )?trial|upgrade (now|plan)|kaufen|zahlungspflichtig bestellen|jetzt bestellen|acheter|commander|payer|comprar|pagar|realizar pedido)\b/i,
  },
  {
    reason: 'sends a message or publishes content',
    re: /\b(send( message| email| now| invite| invitation)?|post( comment| reply)?|publish|reply|tweet|share now|submit (review|comment|post|application)|envoyer|senden|enviar)\b/i,
  },
  {
    reason: 'deletes data or closes an account',
    re: /\b(delete|erase|permanently|deactivate|close (my |your )?account|cancel (my |your )?(subscription|order|account|membership|plan)|empty trash|löschen|supprimer|eliminar|borrar)\b/i,
  },
  {
    reason: 'changes account or security settings',
    re: /\b(change (my |your )?(password|email|phone|address)|update (my |your )?(password|email)|reset password|enable two|disable two|turn off two|add (a )?(new )?(payment|card)|link (bank|account))\b/i,
  },
  {
    reason: 'moves money',
    re: /\b(transfer|withdraw|send money|confirm transfer|wire|überweisen|virement|transferir)\b/i,
  },
  {
    reason: 'accepts terms or signs an agreement',
    re: /\b(i agree|agree (to|and)|accept (the )?(terms|agreement|conditions|contract|offer|invitation)|accept and (continue|sign)|sign (and submit|contract|agreement|document)|e-?sign)\b/i,
  },
  {
    reason: 'makes a booking or reservation',
    re: /\b(book( now| it| this)?|reserve( now)?|confirm (booking|reservation|appointment)|schedule (appointment|now))\b/i,
  },
];

/** Cookie banners say "accept" all day; never ask for those. */
const COOKIE_RE = /\bcookies?\b|\bconsent preferences\b/i;

export interface ConsequentialVerdict {
  reason: string;
  label: string;
}

/** Why clicking this element is consequential, or null. */
export function consequentialClick(el: ElementSummary | null): ConsequentialVerdict | null {
  if (!el) return null;
  const label = (el.actionText || el.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (label && !COOKIE_RE.test(label)) {
    for (const rule of RULES) if (rule.re.test(label)) return { reason: rule.reason, label };
  }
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
  if (focused.actionText && !COOKIE_RE.test(focused.actionText)) {
    for (const rule of RULES) if (rule.re.test(focused.actionText)) return { reason: rule.reason, label: 'Enter' };
  }
  return null;
}
