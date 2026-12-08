import { describe, expect, it } from 'vitest';
import { consequentialClick } from '../../../src/safety/consequential';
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
