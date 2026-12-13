/**
 * A test run's request log (e2e/run-a11y.mjs, which alone sets REQUEST_LOG to "1"): a line as a request starts and one as
 * its answer's headers come back, so a request that never gets an answer shows which layer still held it. Unset, as in
 * every deployment, nothing is logged. A line carries the layer, its own number for the request, the method, the path's
 * route words and IDs, the status and the time: never a query, body, header or token.
 */
const WORD = /^[a-z][a-z0-9-]{0,63}$/;
const ID = /^[a-z]{2,8}_[A-Za-z0-9_-]{1,128}$/;

/** A path with its route words and IDs, and `:x` for any other segment. The gateway and e2e/request-log.mjs keep the same rule. */
export function pathTemplate(pathname: string) {
  return pathname
    .split("/")
    .map((segment) => (segment === "" || WORD.test(segment) || ID.test(segment) ? segment : ":x"))
    .join("/");
}

let sequence = 0;

/** `work`'s answer, with a start and an end line around it when REQUEST_LOG is "1". */
export async function logged(env: { REQUEST_LOG?: string }, layer: "web" | "render", method: string, url: string, work: () => Promise<Response>): Promise<Response> {
  if (env.REQUEST_LOG !== "1") return work();
  const id = `${layer}#${++sequence}`;
  const started = Date.now();
  let path: string;
  try {
    path = pathTemplate(new URL(url).pathname);
  } catch {
    path = "/:x";
  }
  console.log(`podster-request ${id} start ${/^[A-Z]{1,10}$/.test(method) ? method : "OTHER"} ${path}`);
  try {
    const response = await work();
    console.log(`podster-request ${id} end ${response.status} ${Date.now() - started}ms`);
    return response;
  } catch (error) {
    const name = (error as Error)?.name;
    console.log(`podster-request ${id} threw ${typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "Error"} ${Date.now() - started}ms`);
    throw error;
  }
}
