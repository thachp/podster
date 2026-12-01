//! Spent Agent Auth host tokens (issue 724). The plugin's own replay guard is a per-request map here, because an auth
//! instance lasts one request, so a captured host token could be used again within its 60 seconds. The gateway spends
//! each host token that reaches a route with an effect through `POST /v1/host-tokens/spend`, before the plugin acts on
//! it, and this records it in one object, whose single thread means two copies sent at once can't both pass.
//!
//! The route takes the gateway's `host_token_spend` assertion and nothing else. It names no one, so it grants nothing:
//! it can only refuse. A record is a SHA-256 key and an expiry the assertion bounds to two minutes, and records past
//! their expiry go on every spend, so what's kept is bounded by how many host tokens arrive in two minutes.

use super::*;

/// The one object that holds every spent host token. A host is a plugin row with no object of its own, and the issuer a
/// token names isn't checked until the plugin reads it, so naming an object after it would let anyone make objects.
/// Registration is limited per client by the gateway's exact count, so one object's thread is enough.
pub(super) const OBJECT: &str = "host-tokens";
pub(super) const SPEND: &str = "/internal/host-token-spend";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS seen_host_jti (key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS seen_host_jti_expiry ON seen_host_jti (expires_at);
";

/// `POST /v1/host-tokens/spend`, if this is it. It takes the gateway's `host_token_spend` assertion and nothing else, so
/// it's matched before any identity is asked for.
pub fn is_route(method: &Method, path: &str) -> bool {
    *method == Method::Post && path == "/v1/host-tokens/spend"
}

/// Records the host token the assertion names, or refuses it with `jwt_replay` if it was spent before.
pub async fn spend(req: Request, env: Env) -> R<Response> {
    let token = req
        .headers()
        .get("x-podster-assertion")?
        .ok_or(ApiError::invalid_assertion())?;
    let keys = podster_assertion::KeySet::from_json(&env.secret("ASSERTION_KEYS")?.to_string())
        .map_err(|_| ApiError::internal("bad ASSERTION_KEYS"))?;
    let now_s = (Date::now().as_millis() / 1000) as i64;
    let spend = podster_assertion::verify_host_token_spend(&token, &keys, now_s)
        .map_err(|_| ApiError::invalid_assertion())?;
    let body = json!({ "key": spend.token_key, "expires_at": spend.token_exp });
    let mut response = internal(&env, OBJECT, SPEND, &body).await?;
    let status = response.status_code();
    let value: Value = response.json().await?;
    Ok(Response::from_json(&value)?.with_status(status))
}

/// In the object: clears records past their expiry, then records this key unless it's already there. Nothing awaits in
/// between, so the check and the record are one step of the object's thread.
pub(super) fn record(sql: &SqlStorage, body: &Value, now_s: i64) -> R<Value> {
    let key = body["key"]
        .as_str()
        .filter(|k| k.len() == 64)
        .ok_or_else(ApiError::invalid_argument)?;
    let expires_at = body["expires_at"]
        .as_i64()
        .ok_or_else(ApiError::invalid_argument)?;
    exec(sql, SCHEMA, vec![])?;
    exec(
        sql,
        "DELETE FROM seen_host_jti WHERE expires_at < ?",
        vec![now_s.into()],
    )?;
    if !rows(
        sql,
        "SELECT 1 FROM seen_host_jti WHERE key = ?",
        vec![key.into()],
    )?
    .is_empty()
    {
        return Err(ApiError::jwt_replay());
    }
    exec(
        sql,
        "INSERT INTO seen_host_jti (key, expires_at) VALUES (?, ?)",
        vec![key.into(), expires_at.into()],
    )?;
    Ok(json!({ "spent": true }))
}
