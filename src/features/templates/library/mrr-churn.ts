import type { Template } from "../template";

// Dates are compared as calendar days, and a subscription is active from its start date until the
// day before it was cancelled. The churn rate is the share of subscriptions active at the start of
// a month that were cancelled during it, so one started and cancelled in the same month counts as
// new and churned but stays out of the rate.
export const mrrChurn: Template = {
  id: "mrr-churn",
  title: "Monthly recurring revenue and churn",
  description:
    "For each month: active subscriptions and their monthly recurring revenue at the month's end, new and cancelled subscriptions, and the churn rate.",
  tables: [
    {
      key: "subscriptions",
      label: "Subscriptions",
      sample: "subscriptions",
      columns: [
        {
          key: "started_on",
          label: "Started",
          type: "temporal",
          aliases: [
            "started_at",
            "start_date",
            "subscription_start",
            "subscribed_on",
            "subscribed_at",
            "activated_at",
            "activation_date",
          ],
        },
        {
          key: "cancelled_on",
          label: "Cancelled",
          type: "temporal",
          aliases: [
            "cancelled_at",
            "canceled_on",
            "canceled_at",
            "cancel_date",
            "cancellation_date",
            "churned_at",
            "churn_date",
            "ended_on",
            "ended_at",
            "end_date",
          ],
        },
        {
          key: "monthly_price",
          label: "Monthly price",
          type: "number",
          aliases: ["mrr", "monthly_amount", "monthly_fee", "monthly_revenue", "price_per_month"],
        },
      ],
    },
  ],
  sql: (t) => {
    const active = (at: string) =>
      `started_on < ${at} AND (cancelled_on IS NULL OR cancelled_on >= ${at})`;
    const during = (column: string) =>
      `${column} >= month AND ${column} < month + INTERVAL 1 MONTH`;
    return `WITH subscriptions AS (
  SELECT
    CAST(${t.col("subscriptions", "started_on")} AS DATE) AS started_on,
    CAST(${t.col("subscriptions", "cancelled_on")} AS DATE) AS cancelled_on,
    ${t.col("subscriptions", "monthly_price")} AS monthly_price
  FROM ${t.table("subscriptions")}
),
months AS (
  SELECT CAST(unnest(generate_series(
    date_trunc('month', min(started_on)),
    date_trunc('month', greatest(max(started_on), max(cancelled_on))),
    INTERVAL 1 MONTH
  )) AS DATE) AS month
  FROM subscriptions
)
SELECT
  month,
  count(*) FILTER (WHERE ${active("month + INTERVAL 1 MONTH")}) AS active,
  CAST(coalesce(sum(monthly_price) FILTER (WHERE ${active("month + INTERVAL 1 MONTH")}), 0) AS DOUBLE)
    AS mrr,
  count(*) FILTER (WHERE ${during("started_on")}) AS new,
  count(*) FILTER (WHERE ${during("cancelled_on")}) AS churned,
  round(
    100 * count(*) FILTER (WHERE ${active("month")} AND ${during("cancelled_on")})
      / nullif(count(*) FILTER (WHERE ${active("month")}), 0),
    1
  ) AS churn_rate_pct
FROM months, subscriptions
GROUP BY month
ORDER BY month`;
  },
  chart: { type: "line", x: "month", y: "mrr", aggregate: "sum" },
};
