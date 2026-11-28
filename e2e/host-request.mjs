// One request to an app's host, sent with exactly the headers given. Node's fetch can't: it sets Sec-Fetch-Mode to the
// request's own mode ("cors") whatever the caller set, so a top-level navigation's `Sec-Fetch-Mode: navigate` never
// arrives, and a preview host's gate, which sends only a navigation round the flow, answers 401 instead of 303. This
// goes out through node:https, which sends the headers as given, and answers a fetch Response. It follows no redirect,
// asks for no compression and adds only fetch's own `accept` and `user-agent` defaults, where the caller gave none.
import http from "node:http";
import https from "node:https";

/** Answers a Response with the status, every header as sent (each Set-Cookie on its own) and the body's bytes. */
export function hostRequest(url, { method = "GET", headers = {}, body, signal } = {}) {
  const sent = { accept: "*/*", "user-agent": "node" };
  for (const [name, value] of Object.entries(headers)) sent[name.toLowerCase()] = value;
  return new Promise((resolve, reject) => {
    // http: only for the self-test's local server; every real host is https.
    const client = new URL(url).protocol === "http:" ? http : https;
    const request = client.request(url, { method, headers: sent, signal }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        const answer = new Headers();
        for (let at = 0; at + 1 < res.rawHeaders.length; at += 2) answer.append(res.rawHeaders[at], res.rawHeaders[at + 1]);
        const empty = method === "HEAD" || res.statusCode === 204 || res.statusCode === 304;
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status: res.statusCode, headers: answer }));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
    request.end(body);
  });
}
