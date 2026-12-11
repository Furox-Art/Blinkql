import type { Template } from "../template";

// A session reaches a step when it has that step's event and every earlier step's, in any order. A
// step left empty is skipped, so the funnel can have fewer than four steps.
export const conversionFunnel: Template = {
  id: "conversion-funnel",
  title: "Conversion funnel",
  description:
    "How many sessions reach each step of a funnel, such as page view, add to cart, checkout and purchase, with the share kept from the step before and from the first step.",
  tables: [
    {
      key: "events",
      label: "Events",
      sample: "web_events",
      columns: [
        {
          key: "session",
          label: "Session",
          type: "text",
          aliases: ["session_id", "sessionid", "visit", "visit_id", "ga_session_id"],
        },
        {
          key: "event",
          label: "Event",
          type: "text",
          aliases: ["event_name", "event_type", "action", "step", "stage"],
        },
      ],
    },
  ],
  params: [
    { key: "step_1", label: "Step 1", type: "text", default: "page_view" },
    { key: "step_2", label: "Step 2", type: "text", default: "add_to_cart" },
    { key: "step_3", label: "Step 3", type: "text", default: "checkout" },
    {
      key: "step_4",
      label: "Step 4",
      type: "text",
      default: "purchase",
      description: "Leave a step empty to leave it out.",
    },
  ],
  sql: (t) => `WITH steps AS (
  SELECT row_number() OVER (ORDER BY n) AS step_no, step
  FROM (VALUES
    (1, ${t.param("step_1")}),
    (2, ${t.param("step_2")}),
    (3, ${t.param("step_3")}),
    (4, ${t.param("step_4")})
  ) AS t(n, step)
  WHERE step <> ''
),
hits AS (
  SELECT DISTINCT ${t.col("events", "session")} AS session, step_no
  FROM ${t.table("events")}
  JOIN steps ON CAST(${t.col("events", "event")} AS VARCHAR) = step
),
-- Counting a session's steps up to this one gives the step's number only when none is missing.
reached AS (
  SELECT step_no, count(*) AS sessions
  FROM (
    SELECT step_no, row_number() OVER (PARTITION BY session ORDER BY step_no) AS seen
    FROM hits
  )
  WHERE seen = step_no
  GROUP BY 1
)
SELECT
  step_no,
  step,
  coalesce(sessions, 0) AS sessions,
  round(100 * coalesce(sessions, 0) / nullif(lag(coalesce(sessions, 0)) OVER (ORDER BY step_no), 0), 1)
    AS step_conversion_pct,
  round(100 * coalesce(sessions, 0) / nullif(first_value(coalesce(sessions, 0)) OVER (ORDER BY step_no), 0), 1)
    AS overall_conversion_pct
FROM steps LEFT JOIN reached USING (step_no)
ORDER BY step_no`,
  chart: { type: "bar", x: "step", y: "sessions", aggregate: "sum" },
};
