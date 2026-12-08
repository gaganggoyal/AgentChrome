// A titled part of the Options page. `id` is the anchor the page's navigation links to.

import type { ReactNode } from 'react';

export function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const headingId = `${id}-heading`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="scroll-mt-4 border-t border-zinc-200 py-8 first:border-t-0 dark:border-zinc-800"
    >
      <h2 id={headingId} className="text-base font-semibold">
        {title}
      </h2>
      {description ? <p className="mt-1 max-w-3xl text-sm text-zinc-500">{description}</p> : null}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A group of related settings inside a Section. */
export function Subsection({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mt-8 first:mt-0">
      <h3 className="text-sm font-semibold">{title}</h3>
      {description ? <p className="mt-0.5 max-w-3xl text-xs text-zinc-500">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </div>
  );
}
