import { BrandMark } from "./bits";

/**
 * A page at the door, outside the app: sign-in, an emailed link's landing page and the no-access page. The brand bar on
 * top, then one centred panel holding a heading, what happened and the next step. It has no Sidebar and reads nothing.
 */
export function Door({ title, description, children }: { title: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div data-slot="door" className="flex min-h-screen flex-col bg-background">
      <header className="flex h-[52px] items-center gap-2 px-4 font-semibold sm:px-7">
        <BrandMark />
        Podster
      </header>
      <main id="main-content" className="flex flex-1 items-start justify-center px-4 pt-[8vh] pb-12">
        <div className="flex w-full max-w-[420px] flex-col gap-[18px] rounded-[14px] border border-border bg-surface p-6 sm:p-[30px]">
          <div className="space-y-1.5">
            <h1 className="text-2xl leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
            {description ? <p className="text-muted-foreground">{description}</p> : null}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
