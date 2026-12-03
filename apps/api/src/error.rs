//! Stable error codes. Internal details are logged, never returned.
use podster_core::field_rules::FieldRule;
use podster_core::CoreError;
use podster_policy::Verdict;
use worker::{console_error, Response, Result};

#[derive(Debug)]
pub enum ApiError {
    Api {
        status: u16,
        code: &'static str,
    },
    /// A refusal whose message says more than its code: a fixed sentence the contract names, never anything a caller sent.
    Explained {
        status: u16,
        code: &'static str,
        message: &'static str,
    },
    /// A refusal that may be asked again after a wait: it carries `Retry-After`, in whole seconds.
    Later {
        status: u16,
        code: &'static str,
        retry_after_secs: i64,
    },
    /// A refusal with facts the contract names beside its code, under `error.details`: IDs, dates, field names, rule codes
    /// and limits, never anything a caller wrote. `cycle_overlap` carries the cycle it clashes with, and `invalid_argument`
    /// on a submission the field and rule it broke (issue 870), with that rule's fixed sentence as its message.
    Detailed {
        status: u16,
        code: &'static str,
        message: Option<&'static str>,
        details: serde_json::Value,
    },
    Internal(String),
}

impl ApiError {
    pub const fn api(status: u16, code: &'static str) -> ApiError {
        ApiError::Api { status, code }
    }
    pub const fn explained(status: u16, code: &'static str, message: &'static str) -> ApiError {
        ApiError::Explained {
            status,
            code,
            message,
        }
    }
    /// The same refusal, to be asked again no sooner than `seconds` from now (`Retry-After`). Only a refusal with a code
    /// carries it.
    pub fn retry_after(self, seconds: i64) -> ApiError {
        match self {
            ApiError::Api { status, code } | ApiError::Explained { status, code, .. } => {
                ApiError::Later {
                    status,
                    code,
                    retry_after_secs: seconds.max(1),
                }
            }
            other => other,
        }
    }
    /// The same refusal, with `details` beside its code. Only a refusal with a code carries them.
    pub fn with_details(self, details: serde_json::Value) -> ApiError {
        match self {
            ApiError::Api { status, code } => ApiError::Detailed {
                status,
                code,
                message: None,
                details,
            },
            ApiError::Explained {
                status,
                code,
                message,
            } => ApiError::Detailed {
                status,
                code,
                message: Some(message),
                details,
            },
            other => other,
        }
    }
    /// `invalid_argument` naming the field and the rule it broke (issue 870): `details` holds `field`, `rule` and, when the
    /// rule has one, `max`, and the message is the rule's fixed sentence. Nothing a caller sent is in it.
    pub fn invalid_field(field: &'static str, rule: FieldRule) -> ApiError {
        let mut details = serde_json::json!({ "field": field, "rule": rule.name() });
        if let Some(max) = rule.max() {
            details["max"] = max.into();
        }
        ApiError::explained(400, "invalid_argument", rule.sentence()).with_details(details)
    }
    pub fn invalid_assertion() -> ApiError {
        ApiError::api(401, "invalid_assertion")
    }
    pub fn workspace_not_found() -> ApiError {
        ApiError::api(404, "workspace_not_found")
    }
    pub fn access_revoked() -> ApiError {
        ApiError::api(403, "access_revoked")
    }
    pub fn not_allowed() -> ApiError {
        ApiError::api(403, "not_allowed")
    }
    /// An agent naming itself as a task's assignee (decision 248).
    pub fn self_assignment() -> ApiError {
        ApiError::api(403, "self_assignment")
    }
    pub fn task_not_found() -> ApiError {
        ApiError::api(404, "task_not_found")
    }
    pub fn role_not_found() -> ApiError {
        ApiError::api(404, "role_not_found")
    }
    pub fn role_full() -> ApiError {
        ApiError::api(409, "role_full")
    }
    pub fn already_claimed() -> ApiError {
        ApiError::api(409, "already_claimed")
    }
    pub fn lead_exists() -> ApiError {
        ApiError::api(409, "lead_exists")
    }
    pub fn plan_conflict() -> ApiError {
        ApiError::api(409, "plan_conflict")
    }
    pub fn dependency_cycle() -> ApiError {
        ApiError::api(409, "dependency_cycle")
    }
    pub fn relationship_exists() -> ApiError {
        ApiError::api(409, "relationship_exists")
    }
    pub fn relationship_not_found() -> ApiError {
        ApiError::api(404, "relationship_not_found")
    }
    pub fn not_found() -> ApiError {
        ApiError::api(404, "not_found")
    }
    pub fn invalid_wake_url() -> ApiError {
        ApiError::api(400, "invalid_wake_url")
    }
    pub fn jwt_replay() -> ApiError {
        ApiError::api(401, "jwt_replay")
    }
    pub fn ack_beyond_inbox() -> ApiError {
        ApiError::api(409, "ack_beyond_inbox")
    }
    pub fn invalid_argument() -> ApiError {
        ApiError::api(400, "invalid_argument")
    }
    pub fn agent_disconnected() -> ApiError {
        ApiError::api(403, "agent_disconnected")
    }
    pub fn agent_not_found() -> ApiError {
        ApiError::api(404, "agent_not_found")
    }
    pub fn invitation_not_found() -> ApiError {
        ApiError::api(404, "invitation_not_found")
    }
    pub fn invitation_required() -> ApiError {
        ApiError::api(403, "invitation_required")
    }
    pub fn not_in_organization() -> ApiError {
        ApiError::api(400, "not_in_organization")
    }
    pub fn workspace_archived() -> ApiError {
        ApiError::api(409, "workspace_archived")
    }
    pub fn already_member() -> ApiError {
        ApiError::api(409, "already_member")
    }
    pub fn limit_exceeded() -> ApiError {
        ApiError::api(409, "limit_exceeded")
    }
    pub fn idempotency_required() -> ApiError {
        ApiError::api(400, "idempotency_key_required")
    }
    pub fn idempotency_mismatch() -> ApiError {
        ApiError::api(422, "idempotency_mismatch")
    }
    pub fn internal(detail: &str) -> ApiError {
        ApiError::Internal(detail.to_string())
    }

    pub fn from_core(error: &CoreError) -> ApiError {
        let status = match error {
            CoreError::InvalidTransition
            | CoreError::VersionConflict
            | CoreError::CommitChanged
            | CoreError::SubmissionMismatch => 409,
            CoreError::SelfSignOff => 422,
            CoreError::NotAllowed => 403,
            CoreError::InvalidArgument(_) => 400,
            CoreError::InvalidField { field, rule } => {
                return ApiError::invalid_field(field, *rule)
            }
            // The room skipped a check it must run. Nothing a client sent causes it.
            CoreError::FilesNotChecked => 500,
        };
        ApiError::api(status, error.code())
    }

    pub fn from_verdict(verdict: Verdict) -> std::result::Result<(), ApiError> {
        match verdict {
            Verdict::Allow => Ok(()),
            Verdict::Forbidden => Err(ApiError::not_allowed()),
            Verdict::Hidden => Err(ApiError::task_not_found()),
            // Kernel rooms are private, so a non-participant learns nothing about them.
            Verdict::NotParticipant => Err(ApiError::workspace_not_found()),
        }
    }

    pub fn status_and_code(&self) -> (u16, &'static str) {
        match self {
            ApiError::Api { status, code }
            | ApiError::Explained { status, code, .. }
            | ApiError::Later { status, code, .. }
            | ApiError::Detailed { status, code, .. } => (*status, code),
            ApiError::Internal(_) => (500, "internal_error"),
        }
    }

    /// The stable code, for a refusal. An internal error has none.
    // codes: errors
    pub fn code(&self) -> Option<&'static str> {
        match self {
            ApiError::Api { code, .. }
            | ApiError::Explained { code, .. }
            | ApiError::Later { code, .. }
            | ApiError::Detailed { code, .. } => Some(code),
            ApiError::Internal(_) => None,
        }
    }

    pub fn into_response(self) -> Result<Response> {
        if let ApiError::Internal(detail) = &self {
            console_error!("internal error: {detail}");
        }
        let (status, code) = self.status_and_code();
        let message = match &self {
            ApiError::Explained { message, .. }
            | ApiError::Detailed {
                message: Some(message),
                ..
            } => message,
            _ => code,
        };
        let mut body = serde_json::json!({ "error": { "code": code, "message": message } });
        if let ApiError::Detailed { details, .. } = &self {
            body["error"]["details"] = details.clone();
        }
        let mut response = Response::from_json(&body)?.with_status(status);
        if let ApiError::Later {
            retry_after_secs, ..
        } = &self
        {
            response
                .headers_mut()
                .set("retry-after", &retry_after_secs.to_string())?;
        }
        Ok(response)
    }
}

impl From<worker::Error> for ApiError {
    fn from(error: worker::Error) -> ApiError {
        ApiError::Internal(error.to_string())
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(error: serde_json::Error) -> ApiError {
        ApiError::Internal(error.to_string())
    }
}
