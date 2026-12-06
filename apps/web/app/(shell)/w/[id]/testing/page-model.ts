/** The Testing page's Show filter: everything, the failing ones, or those whose newest report isn't on the current build. */
export type TestingShow = "all" | "fail" | "stale";

export const TESTING_SHOWS: { value: TestingShow; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "fail", label: "Failing" },
  { value: "stale", label: "Not tested on the current build" },
];

/** The filter from the query, anything else being everything. */
export const showOf = (value: string | string[] | undefined): TestingShow => (value === "fail" || value === "stale" ? value : "all");

/** The server's `status` for a filter, or none for everything. */
export const statusFor = (show: TestingShow) => (show === "fail" ? "failed" : show === "stale" ? "stale" : null);

export const testingHref = (roomId: string, show: TestingShow = "all", before?: number) => {
  const query = new URLSearchParams();
  if (show !== "all") query.set("show", show);
  if (before !== undefined) query.set("before", String(before));
  const text = query.toString();
  return `/w/${encodeURIComponent(roomId)}/testing${text ? `?${text}` : ""}`;
};
