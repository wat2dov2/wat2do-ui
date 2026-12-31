import type { ReactNode } from "react";

/** One part of a career page: what it is on the left, the thing itself beside it. */
export function CareerSection({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-16">
      <div>
        <h2 className="text-2xl font-bold text-foreground sm:text-3xl">{title}</h2>
        {text ? <p className="mt-2 leading-relaxed text-pretty text-muted-foreground">{text}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
