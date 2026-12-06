/**
 * The record of the specialists that ran (issue 749, slice 5), on `submit_task` and `release_task`: Runner's report from
 * its own gate. The gateway passes it on; the room checks each entry against the task's assignment and grant.
 */
export const SPECIALISTS = {
  specialists: {
    type: "specialists",
    nullable: true,
    description:
      "Only for a task that runs as a specialist: each specialist that ran, in order, as { catalog_id, mode, seq, outcome, tool_calls, refusals }. mode is explicit or auto; seq counts from 1; outcome is completed, blocked, refused, revoked, cap_reached or failed; the counts are the tool calls your gate let run and refused. Leave it out for a plain run. One that doesn't match the task's specialist answers specialist_record_invalid.",
  },
} as const;
