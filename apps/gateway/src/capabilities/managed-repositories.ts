/** Capabilities that exist only while managed repositories are switched on. */
export const MANAGED_REPOSITORY_CAPABILITIES = new Set(["get_repo_access", "merge_task", "get_task_release_status"]);
/** Fields of other capabilities that exist only then: a task's pull request (M5 step 7a). No capability is added. */
export const MANAGED_REPOSITORY_FIELDS: Record<string, string[]> = { submit_task: ["pr_number"] };
