// Cards for the agent's questions (spec 17.1): site permission, action confirmation, plan
// approval, ask_user and "continue after N steps". Nothing is focused by default, so a stray
// Enter cannot approve anything.

import { useState, type ReactNode } from 'react';
import type { PendingPrompt } from '../../host/messages';
import { promptTitle, type PromptResponse, type PromptSpec } from '../../shared/prompts';
import { AlertIcon } from '../shared/icons';
import { Button, inputClass } from '../shared/ui';
import { send, usePanel } from './store';

function respond(id: string, response: PromptResponse): void {
  send({ type: 'prompt.respond', promptId: id, response });
}

export function PromptCard() {
  const prompt = usePanel((s) => s.prompt);
  if (!prompt) return null;
  const danger = prompt.spec.kind === 'action' || (prompt.spec.kind === 'site' && prompt.spec.sensitive);
  return (
    <div
      className={`max-h-[60%] overflow-y-auto border-t px-3 py-3 ${
        danger
          ? 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/40'
          : 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40'
      }`}
      role="dialog"
      aria-label={promptTitle(prompt.spec)}
    >
      <div className="mb-2 flex items-start gap-2 font-medium">
        <AlertIcon className={`mt-0.5 h-4 w-4 shrink-0 ${danger ? 'text-red-600' : 'text-amber-600'}`} />
        <span>{promptTitle(prompt.spec)}</span>
      </div>
      <Body key={prompt.id} prompt={prompt} />
    </div>
  );
}

function Body({ prompt }: { prompt: PendingPrompt }) {
  const { spec, id } = prompt;
  switch (spec.kind) {
    case 'site':
      return <SiteBody id={id} spec={spec} />;
    case 'action':
      return <ActionBody id={id} spec={spec} />;
    case 'plan':
      return <PlanBody id={id} spec={spec} />;
    case 'question':
      return <QuestionBody id={id} spec={spec} />;
    case 'continue':
      return (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => respond(id, { kind: 'continue', proceed: true })}>
            Continue for {spec.steps} more steps
          </Button>
          <Button onClick={() => respond(id, { kind: 'continue', proceed: false })}>Stop here</Button>
        </div>
      );
  }
}

const ACCESS_TEXT = {
  read: 'Read the page',
  act: 'Click, type or fill in forms',
  navigate: 'Open the site',
} as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-14 shrink-0 text-zinc-500">{label}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

function Url({ url }: { url: string }) {
  if (!url) return null;
  return (
    <Row label="Address">
      <span className="font-mono break-all">{url}</span>
    </Row>
  );
}

function SiteBody({ id, spec }: { id: string; spec: Extract<PromptSpec, { kind: 'site' }> }) {
  const [subdomains, setSubdomains] = useState(false);
  const decide = (decision: 'once' | 'run' | 'always' | 'deny'): void =>
    respond(id, {
      kind: 'site',
      decision,
      ...(decision === 'run' || decision === 'always' ? { subdomains } : {}),
    });
  return (
    <div className="space-y-1.5">
      <Row label="Site">
        <span className="font-medium">{spec.host}</span>
      </Row>
      <Row label="To">{ACCESS_TEXT[spec.access]}</Row>
      <Url url={spec.url} />
      {spec.sensitive ? (
        <p className="pt-1 text-xs text-zinc-600 dark:text-zinc-400">
          Sensitive sites (banking, health, government, email…) need your approval for every action.
        </p>
      ) : (
        <label className="flex items-center gap-2 pt-1 text-xs">
          <input
            type="checkbox"
            className="accent-violet-600"
            checked={subdomains}
            onChange={(e) => setSubdomains(e.target.checked)}
          />
          Also allow subdomains of {spec.host}
        </label>
      )}
      <div className="flex flex-wrap gap-2 pt-2">
        <Button variant="primary" onClick={() => decide('once')}>
          Allow once
        </Button>
        {spec.allowLasting ? <Button onClick={() => decide('run')}>Allow for this task</Button> : null}
        {spec.allowLasting ? <Button onClick={() => decide('always')}>Always allow</Button> : null}
        <Button variant="danger" onClick={() => decide('deny')}>
          Deny
        </Button>
      </div>
    </div>
  );
}

function ActionBody({ id, spec }: { id: string; spec: Extract<PromptSpec, { kind: 'action' }> }) {
  return (
    <div className="space-y-1.5">
      <Row label="Action">
        <span className="font-medium">{spec.summary}</span>
      </Row>
      {spec.host ? <Row label="Site">{spec.host}</Row> : null}
      <Url url={spec.url} />
      {spec.detail ? (
        <pre className="max-h-40 overflow-auto rounded border border-zinc-300 bg-white p-2 font-mono text-xs whitespace-pre-wrap dark:border-zinc-700 dark:bg-zinc-900">
          {spec.detail}
        </pre>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-2">
        <Button variant="primary" onClick={() => respond(id, { kind: 'action', allowed: true })}>
          Allow
        </Button>
        <Button variant="danger" onClick={() => respond(id, { kind: 'action', allowed: false })}>
          Deny
        </Button>
      </div>
    </div>
  );
}

function PlanBody({ id, spec }: { id: string; spec: Extract<PromptSpec, { kind: 'plan' }> }) {
  const [feedback, setFeedback] = useState('');
  return (
    <div className="space-y-2 text-xs">
      <div>
        <div className="mb-1 text-zinc-500">Sites the agent will use without asking again</div>
        <div className="flex flex-wrap gap-1">
          {spec.domains.map((d) => (
            <span key={d} className="rounded bg-white px-1.5 py-0.5 font-mono dark:bg-zinc-800">
              {d}
            </span>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1 text-zinc-500">Plan</div>
        <ol className="list-decimal space-y-0.5 pl-5">
          {spec.approach.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </div>
      <textarea
        className={`${inputClass} text-xs`}
        rows={2}
        placeholder="Changes you want (optional, sent if you ask for changes)"
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => respond(id, { kind: 'plan', approved: true })}>
          Approve plan
        </Button>
        <Button
          onClick={() =>
            respond(id, { kind: 'plan', approved: false, ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })
          }
        >
          {feedback.trim() ? 'Ask for changes' : 'Reject'}
        </Button>
      </div>
    </div>
  );
}

function QuestionBody({ id, spec }: { id: string; spec: Extract<PromptSpec, { kind: 'question' }> }) {
  const [answer, setAnswer] = useState('');
  const submit = (): void => {
    if (answer.trim()) respond(id, { kind: 'question', answer: answer.trim() });
  };
  return (
    <div className="space-y-2">
      <p className="text-sm whitespace-pre-wrap">{spec.question}</p>
      {spec.options?.length ? (
        <div className="flex flex-wrap gap-2">
          {spec.options.map((o) => (
            <Button key={o} onClick={() => respond(id, { kind: 'question', answer: o })}>
              {o}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex gap-2">
        <input
          className={`${inputClass} text-xs`}
          placeholder={spec.options?.length ? 'Or type an answer' : 'Your answer'}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit();
          }}
        />
        <Button variant="primary" disabled={!answer.trim()} onClick={submit}>
          Send
        </Button>
      </div>
    </div>
  );
}
