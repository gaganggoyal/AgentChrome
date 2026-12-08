import { pageStrings, requireText } from '../mock-llm/script';
import { expect, test } from './fixtures';

/** Distinct from the seeded e2e key. Assertions never interpolate it into a message. */
const OPTIONS_KEY = 'sk-e2e-options-not-a-real-key';
const BLANK_ERROR = 'Error: This page (about:) cannot be controlled by the agent. Navigate to a website first.';

test.describe('no provider configured', () => {
  test.use({ configured: false });

  test('the side panel shows setup and a way to open Options', async ({ panel }) => {
    await expect(panel.getByRole('heading', { name: 'Set up a model' })).toBeVisible();
    await expect(panel.getByLabel('Provider')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Save and start' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'More options' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Options', exact: true })).toBeVisible();
  });

  test('options saves the custom provider and a task runs with a redacted key', async ({ mock, panel, context, runTask }) => {
    const opened = context.waitForEvent('page');
    await panel.getByRole('button', { name: 'Options', exact: true }).click();
    const options = await opened;
    await expect(options.getByRole('heading', { name: 'BrowserAgent options' })).toBeVisible({ timeout: 20_000 });
    await expect(options.getByText('No providers yet. Add one below.')).toBeVisible();

    await options.locator('select').first().selectOption({ label: 'Custom (OpenAI-compatible)' });
    await options.getByRole('button', { name: 'Add provider', exact: true }).click();
    await expect(options.getByText('No providers yet. Add one below.')).toBeHidden();

    const base = options.getByRole('textbox', { name: 'Base URL' });
    await base.fill(`${mock.baseURL}/v1`);
    await base.press('Tab');
    await expect
      .poll(() =>
        options.evaluate(async (needle) => {
          const got = await chrome.storage.local.get('settings');
          const providers =
            (got.settings as { providers?: Record<string, { baseUrl?: string }> } | undefined)?.providers ?? {};
          return Object.values(providers).some((entry) => (entry.baseUrl ?? '').includes(needle));
        }, `${mock.baseURL}/v1`),
      )
      .toBe(true);

    const keyField = options.locator('label', { hasText: 'API key (optional)' });
    await keyField.locator('input').fill(OPTIONS_KEY);
    await keyField.locator('button', { hasText: /^Save$/ }).click();
    await expect(keyField.locator('button', { hasText: /^Replace$/ })).toBeVisible();

    await options.getByRole('button', { name: 'Test connection and fetch models' }).click();
    await expect(options.getByText('Connected. 1 model available.')).toBeVisible({ timeout: 20_000 });
    await expect(options.locator('datalist[id^="models-"] option')).toHaveAttribute('value', 'mock-model');

    const modelField = options.locator('label', { hasText: 'Add a model' });
    await modelField.locator('input').fill('mock-model');
    await modelField.locator('button', { hasText: /^Add$/ }).click();
    await expect(options.locator('label', { hasText: 'Default model' }).locator('select')).toHaveValue('mock-model');

    const picker = panel.getByRole('combobox', { name: 'Model' });
    await expect(picker).toBeVisible();
    await expect(picker).toHaveAttribute('title', 'Custom (OpenAI-compatible) · mock-model');
    await expect(picker.locator('option:checked')).toHaveText('mock-model');
    await expect(picker.locator('optgroup')).toHaveAttribute('label', 'Custom (OpenAI-compatible)');
    await expect(panel.getByRole('heading', { name: 'Set up a model' })).toBeHidden();

    mock.setScript([{ text: 'Options path works.' }]);
    await runTask('Say hello through the saved provider.');
    await expect(panel.getByText('Options path works.')).toBeVisible();

    const chats = mock.requests.filter((r) => r.path.includes('/chat/completions'));
    expect(chats.length).toBeGreaterThan(0);
    expect(chats.every((r) => r.headers.authorization === '[redacted]')).toBe(true);
    expect(JSON.stringify(chats.map((r) => r.headers)).includes(OPTIONS_KEY)).toBe(false);
  });
});

test('new chat clears the conversation and history reopens it', async ({ mock, panel, runTask }) => {
  const task = 'Remember the harbor code 5142.';
  const done = 'Remembered 5142.';
  mock.setScript([{ text: done }]);
  await runTask(task);

  await panel.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(panel.getByText('What should I do?')).toBeVisible();
  await expect(panel.getByText(task, { exact: true })).toHaveCount(0);

  await panel.getByRole('button', { name: 'History', exact: true }).click();
  await expect(panel.getByText('History', { exact: true }).last()).toBeVisible();
  await panel.getByRole('button', { name: task }).click();
  await expect(panel.getByText(task, { exact: true })).toBeVisible();
  await expect(panel.getByText(done)).toBeVisible();
});

test('a page tool on a new blank tab returns the cannot-be-controlled error', async ({ mock, panel, runTask }) => {
  mock.setScript([
    { toolCalls: [{ name: 'new_tab', input: {} }] },
    { toolCalls: [{ name: 'read_page', input: {} }] },
    (req) => {
      requireText(req.body, BLANK_ERROR);
      return { text: 'The blank tab cannot be controlled.' };
    },
  ]);
  await runTask('Read the blank tab.');
  await expect(panel.getByText('The blank tab cannot be controlled.')).toBeVisible();
  expect(pageStrings(mock.requests.at(-1)?.body).join('\n')).toContain(BLANK_ERROR);
});
