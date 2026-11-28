/**
 * The wide Sheet's body: content on the left, properties in a 260 px column on the right. Below 900 px it's one column, with
 * the properties first, as the demo's `.sheet-wide` does. The properties are a named complementary region.
 */
export function SheetColumns({ children, properties, propertiesLabel = "Properties" }: { children: React.ReactNode; properties: React.ReactNode; propertiesLabel?: string }) {
  return (
    <div data-slot="sheet-columns" className="grid grid-cols-1 gap-8 min-[900px]:grid-cols-[minmax(0,1fr)_260px]">
      <div className="flex min-w-0 flex-col gap-6">{children}</div>
      <aside aria-label={propertiesLabel} className="order-first flex min-w-0 flex-col gap-4 min-[900px]:order-none min-[900px]:self-start">
        {properties}
      </aside>
    </div>
  );
}
