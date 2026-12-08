import { RESUME_REMINDER } from '../../src/core/conversation';
import { pageStrings, requireText } from '../mock-llm/script';
import { beginRun, expect, restartServiceWorker, test, waitForIdle, waitUntilBusy, watchForBusy } from './fixtures';

test('a running task becomes interrupted and Continue sends the resume reminder', async ({ mock, panel }, testInfo) => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const task = 'Hold this task until the worker stops.';
  try {
    mock.setScript([
      async () => {
        await gate;
        return { text: 'late reply' };
      },
      (req) => {
        requireText(req.body, RESUME_REMINDER);
        return { text: 'Continued after the restart.' };
      },
    ]);
    await beginRun(panel, task);
    await expect.poll(() => mock.requests.length, { timeout: 20_000 }).toBeGreaterThan(0);
    const restarted = await restartServiceWorker(panel.context(), panel);
    testInfo.annotations.push({ type: 'worker-stop', description: restarted.via });
    console.log(`worker-stop: ${restarted.via}`);
    release();
    await expect(panel.getByText('This task was interrupted when the extension restarted.')).toBeVisible({
      timeout: 20_000,
    });
    await expect(panel.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
    await expect(panel.getByText(task, { exact: true })).toBeVisible();
    await watchForBusy(panel);
    await panel.getByRole('button', { name: 'Continue', exact: true }).click();
    await waitUntilBusy(panel);
    await waitForIdle(panel);
    await expect(panel.getByText(task, { exact: true })).toBeVisible();
    await expect(panel.getByText('Continued after the restart.')).toBeVisible();
    await expect(panel.getByText('late reply')).toHaveCount(0);
    expect(pageStrings(mock.requests.at(-1)?.body).join('\n')).toContain(RESUME_REMINDER);
  } finally {
    release();
  }
});
