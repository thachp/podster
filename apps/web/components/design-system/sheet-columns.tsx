import { cn } from "cn";

/**
 * How the properties column stays in view while the content scrolls, from 900 px up. In a Sheet the Sheet itself scrolls, and
 * on a page the window does, under the shell's 52 px top bar. Each keeps the column within the screen, scrolling on its own
 * when it's taller.
 */
const STICKY = {
  sheet: "min-[900px]:sticky min-[900px]:top-0 min-[900px]:max-h-[calc(100dvh-2rem)] min-[900px]:overflow-y-auto",
  page: "min-[900px]:sticky min-[900px]:top-[68px] min-[900px]:max-h-[calc(100dvh-84px)] min-[900px]:overflow-y-auto",
} as const;

/**
 * The wide Sheet's body: content on the left, properties in a 260 px column on the right. Below 900 px it's one column, with
 * the properties first, as the demo's `.sheet-wide` does. The properties are a named complementary region. With `sticky` the
 * column stays in view while the content scrolls, as the demo's `.side-col` does.
 */
export function SheetColumns({ children, properties, propertiesLabel = "Properties", sticky }: { children: React.ReactNode; properties: React.ReactNode; propertiesLabel?: string; sticky?: keyof typeof STICKY }) {
  return (
    <div data-slot="sheet-columns" className="grid grid-cols-1 gap-8 min-[900px]:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-w-0 flex-col gap-6">{children}</div>
      <aside aria-label={propertiesLabel} data-sticky={sticky} className={cn("order-first flex min-w-0 flex-col gap-4 min-[900px]:order-none min-[900px]:self-start", sticky && STICKY[sticky])}>
        {properties}
      </aside>
    </div>
  );
}
