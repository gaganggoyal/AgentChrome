import type { RecordedRequest, ScriptStep } from '../mock-llm/script';
import { pageStrings, pointInScreenshot, refNamed, requireScrolled, requireText, tabIdForUrl } from '../mock-llm/script';
import { E2E_API_KEY, expect, fixturePage, test } from './fixtures';

const CLICK_DONE = 'Done: the Save button was clicked.';
const FORM_DONE = 'The form was saved.';
const FORM_VALUES = 'fullName=Ada Lovelace\nemail=ada@example.com\ncountry=ca\nnewsletter=yes';
const MARK_DONE = 'Marked the coordinate button.';
const HARBOR = 'Harbor report: pier 4 is open.';
const SCROLL_DONE = 'The page scrolled down.';
const REPORT = 'The quarterly report is ready.';

test('mock lists one model and reports a clear error when the script runs out', async ({ mock }) => {
  const listed = await fetch(`${mock.baseURL}/v1/models`);
  expect(listed.status).toBe(200);
  await expect(listed.json()).resolves.toEqual({ data: [{ id: 'mock-model', display_name: 'Mock model' }] });
  expect((await fetch(`${mock.baseURL}/models`)).status).toBe(200);

  const unknown = await fetch(`${mock.baseURL}/v1/other`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(unknown.status).toBe(400);
  expect(await unknown.text()).toContain('no handler');

  mock.setScript([{ text: 'hello', toolCalls: [{ name: 'read_page', input: { filter: 'interactive' } }] }]);
  const anthropic = await post(mock.baseURL, '/v1/messages', { 'x-api-key': 'secret-anthropic-key' });
  expect(anthropic.status).toBe(200);
  expect(await anthropic.text()).toContain('message_stop');

  mock.setScript([{ toolCalls: [{ name: 'read_page', input: {} }] }]);
  const chat = await post(mock.baseURL, '/v1/chat/completions', { authorization: 'Bearer secret-openai-key' });
  expect(chat.status).toBe(200);
  const chatBody = await chat.text();
  expect(chatBody).toContain('data: [DONE]');
  expect(chatBody).toContain('"name":"read_page"');
  expect(mock.requests.at(-1)?.headers.authorization).toBe('[redacted]');
  expect(headerBlob(mock.requests)).not.toContain('secret-openai-key');

  const again = await post(mock.baseURL, '/v1/chat/completions', {});
  expect(again.status).toBe(400);
  expect(await again.text()).toContain('no step');
});

test.describe('anthropic', () => {
  test.use({ providerName: 'anthropic' });

  test('reads the buttons page and clicks Save by ref', async ({ site, mock, panel, runTask, context }) => {
    mock.setScript([
      open(`${site.baseURL}/buttons.html`),
      { toolCalls: [{ name: 'read_page', input: { filter: 'interactive' } }] },
      (req) => ({ toolCalls: [{ name: 'left_click', input: { ref: refNamed(req.body, 'Save') } }] }),
      { text: CLICK_DONE },
    ]);
    await runTask('Click Save.');
    const page = await fixturePage(context, 'buttons.html');
    await expect(page.locator('#result')).toHaveText('Clicked: Save');
    await expect(panel.getByText('Open a new tab')).toBeVisible();
    await expect(panel.getByText('Read the page structure')).toBeVisible();
    await expect(panel.getByText(/Click ref_\d+/)).toBeVisible();
    await expect(panel.getByText(CLICK_DONE)).toBeVisible();
    const messages = mock.requests.filter((r) => r.path === '/v1/messages');
    expect(messages.length).toBeGreaterThan(1);
    expect(JSON.stringify(messages)).toContain('"type":"tool_result"');
    expect(pageStrings(messages.at(-1)?.body).join('\n')).toContain('Clicked.');
    expect(messages.every((r) => r.headers['x-api-key'] === '[redacted]')).toBe(true);
    expect(headerBlob(messages)).not.toContain(E2E_API_KEY);
  });

  test('types into the form, sets the select and checkbox, and submits', async ({ site, mock, panel, runTask, context }) => {
    mock.setScript([
      open(`${site.baseURL}/forms.html`),
      { toolCalls: [{ name: 'read_page', input: { filter: 'interactive' } }] },
      (req) => ({
        toolCalls: [
          { name: 'left_click', input: { ref: refNamed(req.body, 'Full name') } },
          { name: 'type', input: { text: 'Ada Lovelace' } },
          { name: 'left_click', input: { ref: refNamed(req.body, 'Email') } },
          { name: 'type', input: { text: 'ada@example.com' } },
          { name: 'form_input', input: { ref: refNamed(req.body, 'Country'), value: 'Canada' } },
          { name: 'form_input', input: { ref: refNamed(req.body, 'Newsletter'), value: true } },
          { name: 'left_click', input: { ref: refNamed(req.body, 'Save form') } },
        ],
      }),
      { text: FORM_DONE },
    ]);
    await runTask('Fill in the task form and save it.');
    const page = await fixturePage(context, 'forms.html');
    await expect.poll(() => page.locator('#task-result').textContent()).toBe(FORM_VALUES);
    await expect(panel.getByText('Type "Ada Lovelace"')).toBeVisible();
    await expect(panel.getByText('Type "ada@example.com"')).toBeVisible();
    await expect(panel.getByText(/Fill ref_\d+/).first()).toBeVisible();
    await expect(panel.getByText(FORM_DONE)).toBeVisible();
  });

  test('clicks the Mark button using screenshot coordinates', async ({ site, mock, panel, runTask, context }) => {
    mock.setScript([
      open(`${site.baseURL}/coords.html`),
      { toolCalls: [{ name: 'screenshot', input: {} }] },
      (req) => {
        const point = pointInScreenshot(req.body, 0.3, 0.3, 'pixels');
        return { toolCalls: [{ name: 'left_click', input: point }] };
      },
      { text: MARK_DONE },
    ]);
    await runTask('Mark the page.');
    const page = await fixturePage(context, 'coords.html');
    await expect(page.locator('#result')).toHaveText('Clicked: Mark');
    await expect(panel.getByText('Take a screenshot')).toBeVisible();
    await expect(panel.getByText(/Click \(\d+, \d+\)/)).toBeVisible();
    await expect(panel.getByText(MARK_DONE)).toBeVisible();
  });

  test('opens a target=_blank link, switches to the new tab, and reads it', async ({ site, mock, panel, runTask, context }) => {
    // One script step is one model request. Finding the new tab can take list_tabs, then
    // switch, then read, then the final sentence, so the same closure is several steps.
    const harbor = harborSteps();
    mock.setScript([
      open(`${site.baseURL}/blank-target.html`),
      { toolCalls: [{ name: 'read_page', input: { filter: 'interactive' } }] },
      (req) => ({ toolCalls: [{ name: 'left_click', input: { ref: refNamed(req.body, 'Open the harbor report') } }] }),
      harbor,
      harbor,
      harbor,
      harbor,
    ]);
    await runTask('Open the harbor link.');
    const page = await fixturePage(context, 'opened.html');
    await expect(page.getByRole('heading', { name: HARBOR })).toBeVisible();
    await expect(panel.getByText(/Switch to tab \d+/)).toBeVisible();
    await expect(panel.getByText('Read the page text')).toBeVisible();
    await expect(panel.getByText(HARBOR)).toBeVisible();
    expect(pageStrings(mock.requests.at(-1)?.body).join('\n')).toContain(HARBOR);
  });

  test('scrolls the long page', async ({ site, mock, panel, runTask, context }) => {
    mock.setScript([
      open(`${site.baseURL}/scroll.html`),
      { toolCalls: [{ name: 'screenshot', input: {} }] },
      { toolCalls: [{ name: 'scroll', input: { direction: 'down', amount: 5 } }] },
      (req) => {
        requireScrolled(req.body, 'down');
        return { text: SCROLL_DONE };
      },
    ]);
    await runTask('Scroll the long page.');
    const page = await fixturePage(context, 'scroll.html');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(40);
    await expect(panel.getByText('Scroll down')).toBeVisible();
    await expect(panel.getByText(SCROLL_DONE)).toBeVisible();
    const blob = mock.requests.map((r) => pageStrings(r.body).join('\n')).join('\n');
    expect(blob).toContain('Scrolled down.');
    expect(blob).not.toContain('The page did not move.');
  });
});

test.describe('openai chat', () => {
  test.use({ providerName: 'openai-compat' });

  test('follows a button that navigates and reads the new page', async ({ site, mock, panel, runTask, context }) => {
    mock.setScript([
      open(`${site.baseURL}/navigate.html`),
      { toolCalls: [{ name: 'read_page', input: { filter: 'interactive' } }] },
      (req) => ({ toolCalls: [{ name: 'left_click', input: { ref: refNamed(req.body, 'Go to the report') } }] }),
      { toolCalls: [{ name: 'get_page_text', input: {} }] },
      (req) => {
        requireText(req.body, REPORT);
        return { text: REPORT };
      },
    ]);
    await runTask('Open the report.');
    const page = await fixturePage(context, 'report.html');
    await expect(page.getByRole('heading', { name: REPORT })).toBeVisible();
    await expect(panel.getByText('Read the page text')).toBeVisible();
    await expect(panel.getByText(REPORT)).toBeVisible();
    const chats = mock.requests.filter((r) => r.path === '/v1/chat/completions');
    expect(chats.length).toBeGreaterThan(1);
    expect(JSON.stringify(chats)).toContain('"role":"tool"');
    expect(pageStrings(chats.at(-1)?.body).join('\n')).toContain(REPORT);
    expect(chats.every((r) => r.headers.authorization === '[redacted]')).toBe(true);
    expect(headerBlob(chats)).not.toContain(E2E_API_KEY);
  });
});

function open(url: string): ScriptStep {
  return { toolCalls: [{ name: 'new_tab', input: { url } }] };
}

/** Switch to the tab opened.html landed in (list tabs once if the id is not in the click result yet), then read it. */
function harborSteps(): ScriptStep {
  let phase: 'switch' | 'read' | 'finish' = 'switch';
  let lists = 0;
  return (req) => {
    if (phase === 'switch') {
      let tabId: string | undefined;
      try {
        tabId = tabIdForUrl(req.body, 'opened.html');
      } catch (err) {
        lists += 1;
        if (lists > 2) throw err;
        return { toolCalls: [{ name: 'list_tabs', input: {} }] };
      }
      phase = 'read';
      return { toolCalls: [{ name: 'switch_tab', input: { tab_id: tabId } }] };
    }
    if (phase === 'read') {
      phase = 'finish';
      return { toolCalls: [{ name: 'get_page_text', input: {} }] };
    }
    requireText(req.body, HARBOR);
    return { text: HARBOR };
  };
}

function headerBlob(requests: RecordedRequest[]): string {
  return JSON.stringify(requests.map((r) => r.headers));
}

function post(base: string, path: string, headers: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: '{}',
  });
}
