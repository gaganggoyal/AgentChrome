import { describe, expect, it } from 'vitest';
import { consequentialClick, consequentialEnter } from '../../../src/safety/consequential';
import type { ElementSummary } from '../../../src/core/types';

function button(name: string, over: Partial<ElementSummary> = {}): ElementSummary {
  return { tag: 'button', role: 'button', name, actionText: name, sensitive: null, ...over };
}

describe('consequentialClick bare words', () => {
  it.each([
    ['Order', 'makes a purchase or payment'],
    ['order', 'makes a purchase or payment'],
    ['Remove', 'deletes data or closes an account'],
    ['Unsubscribe', 'cancels a subscription'],
    ['unsubscribe', 'cancels a subscription'],
    ['Accept', 'accepts terms or signs an agreement'],
    ['Agree', 'accepts terms or signs an agreement'],
    ['Sign', 'accepts terms or signs an agreement'],
    ['SIGN', 'accepts terms or signs an agreement'],
  ])('%s asks because it %s', (label, reason) => {
    expect(consequentialClick(button(label))).toEqual({ reason, label });
  });

  it('treats a hyphenated re-order as another purchase', () => {
    expect(consequentialClick(button('Re-order'))).toEqual({
      reason: 'makes a purchase or payment',
      label: 'Re-order',
    });
  });

  it.each([
    'Sign in',
    'sign-in',
    'Sign up',
    'sign-up',
    'Sign on',
    'Sign out',
    'sign-out',
    'Order history',
    'order status',
    'Order details',
    'order tracking',
    'track order',
    'Track my order',
    'track your order',
    'Track an order',
    'track the order',
    'Sort order',
    'order by',
    'Remove filter',
    'remove filters',
    'Remove all filters',
    'Accept all',
    'accept and close',
    'Accept & close',
  ])('%s does not ask', (label) => {
    expect(consequentialClick(button(label))).toBeNull();
  });

  it('still asks when a navigation phrase shares the label with a purchase phrase', () => {
    expect(consequentialClick(button('Sign in and place order'))).toEqual({
      reason: 'makes a purchase or payment',
      label: 'Sign in and place order',
    });
    // "order history" is stripped only for the bare-word pass. "place order" is a phrase rule.
    expect(consequentialClick(button('Place order history'))).toEqual({
      reason: 'makes a purchase or payment',
      label: 'Place order history',
    });
  });

  it.each(['Orders', 'Border', 'Signature', 'signin', 'Reorder', 'Permanently'])('%s does not ask', (label) => {
    expect(consequentialClick(button(label))).toBeNull();
  });

  it('still treats delete permanently as a deletion', () => {
    expect(consequentialClick(button('Delete permanently'))).toEqual({
      reason: 'deletes data or closes an account',
      label: 'Delete permanently',
    });
    expect(consequentialClick(button('Close account'))?.reason).toBe('deletes data or closes an account');
  });

  it('does not ask for a cookie banner', () => {
    expect(consequentialClick(button('Accept cookies'))).toBeNull();
  });
});

describe('consequentialClick phrase rules', () => {
  it.each([
    ['Buy now', 'makes a purchase or payment'],
    ['Publish', 'sends a message or publishes content'],
    ['Delete', 'deletes data or closes an account'],
    ['Change password', 'changes account or security settings'],
    ['Transfer', 'moves money'],
    ['I agree', 'accepts terms or signs an agreement'],
    ['Book now', 'makes a booking or reservation'],
  ])('%s asks because it %s', (label, reason) => {
    expect(consequentialClick(button(label))).toEqual({ reason, label });
  });

  it.each([
    ['Kaufen', 'makes a purchase or payment'],
    ['Zahlungspflichtig bestellen', 'makes a purchase or payment'],
    ['Acheter', 'makes a purchase or payment'],
    ['Envoyer', 'sends a message or publishes content'],
    ['Senden', 'sends a message or publishes content'],
    ['Löschen', 'deletes data or closes an account'],
    ['Supprimer', 'deletes data or closes an account'],
    ['Virement', 'moves money'],
    ['Commander', 'makes a purchase or payment'],
    ['Transferir', 'moves money'],
  ])('%s asks because it %s', (label, reason) => {
    expect(consequentialClick(button(label))).toEqual({ reason, label });
  });

  it.each(['Überweisen', 'Jetzt überweisen'])('%s asks because it moves money', (label) => {
    expect(consequentialClick(button(label))).toEqual({ reason: 'moves money', label });
  });

  it('does not match a listed word glued to an accented letter', () => {
    expect(consequentialClick(button('kaufen'))).toEqual({
      reason: 'makes a purchase or payment',
      label: 'kaufen',
    });
    expect(consequentialClick(button('äkaufen'))).toBeNull();
    expect(consequentialClick(button('kaufenä'))).toBeNull();
  });
});

describe('consequentialClick form submit', () => {
  const save = (form: NonNullable<ElementSummary['form']>) => button('Save', { inputType: 'submit', form });

  it('asks for a password form, a payment form, and a form with more than 3 fields', () => {
    expect(consequentialClick(save({ fieldCount: 2, hasPassword: true, hasPayment: false }))).toEqual({
      reason: 'submits a form with a password',
      label: 'Save',
    });
    expect(consequentialClick(save({ fieldCount: 2, hasPassword: false, hasPayment: true }))).toEqual({
      reason: 'submits a form with payment details',
      label: 'Save',
    });
    expect(consequentialClick(save({ fieldCount: 4, hasPassword: false, hasPayment: false }))).toEqual({
      reason: 'submits a form with 4 fields',
      label: 'Save',
    });
  });

  it('does not ask for a submit with 3 or fewer ordinary fields', () => {
    expect(consequentialClick(save({ fieldCount: 3, hasPassword: false, hasPayment: false }))).toBeNull();
    expect(consequentialClick(save({ fieldCount: 1, hasPassword: false, hasPayment: false }))).toBeNull();
  });
});

function focusedField(over: Partial<ElementSummary> = {}): ElementSummary {
  return { tag: 'input', role: 'textbox', name: 'Email', actionText: '', sensitive: null, ...over };
}

describe('consequentialEnter', () => {
  it('asks for Enter in a password, payment, or long form', () => {
    expect(consequentialEnter(null)).toBeNull();
    expect(consequentialEnter(focusedField())).toBeNull();
    expect(
      consequentialEnter(focusedField({ form: { fieldCount: 2, hasPassword: true, hasPayment: false }, actionText: 'Save' })),
    ).toEqual({ reason: 'submits a form with a password', label: 'Enter' });
    expect(consequentialEnter(focusedField({ form: { fieldCount: 2, hasPassword: false, hasPayment: true } }))).toEqual({
      reason: 'submits a form with payment details',
      label: 'Enter',
    });
    expect(consequentialEnter(focusedField({ form: { fieldCount: 4, hasPassword: false, hasPayment: false } }))).toEqual({
      reason: 'submits a form with 4 fields',
      label: 'Enter',
    });
  });

  it('does not ask for Enter in a short ordinary form unless the submit label is consequential', () => {
    const small = { fieldCount: 3, hasPassword: false, hasPayment: false };
    expect(consequentialEnter(focusedField({ form: small, actionText: 'Save' }))).toBeNull();
    expect(consequentialEnter(focusedField({ form: { fieldCount: 1, hasPassword: false, hasPayment: false }, actionText: 'Place order' }))).toEqual({
      reason: 'makes a purchase or payment',
      label: 'Enter',
    });
  });
});
