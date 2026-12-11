import type { Template } from "../template";

// Months are calendar months of the order date. Without a group column every month is one row and
// the segment is NULL.
export const revenueByMonth: Template = {
  id: "revenue-by-month",
  title: "Revenue by month",
  description:
    "Orders, revenue and average order value for each calendar month, optionally split by a column such as region or channel.",
  tables: [
    {
      key: "orders",
      label: "Orders",
      sample: "orders",
      columns: [
        {
          key: "ordered_at",
          label: "Order date",
          type: "temporal",
          aliases: [
            "order_date",
            "ordered_on",
            "date",
            "created_at",
            "purchase_date",
            "purchased_at",
            "invoice_date",
            "sale_date",
            "transaction_date",
          ],
        },
        {
          key: "total",
          label: "Order total",
          type: "number",
          aliases: [
            "order_total",
            "total_amount",
            "amount",
            "revenue",
            "sales",
            "net_sales",
            "grand_total",
            "order_value",
          ],
        },
        {
          key: "segment",
          label: "Group by",
          type: "text",
          optional: true,
          aliases: ["region", "channel", "country", "market", "store", "category"],
        },
      ],
    },
  ],
  sql: (t) => `SELECT
  CAST(date_trunc('month', ${t.col("orders", "ordered_at")}) AS DATE) AS month,
  ${t.col("orders", "segment")} AS segment,
  count(*) AS orders,
  CAST(round(sum(${t.col("orders", "total")}), 2) AS DOUBLE) AS revenue,
  round(avg(${t.col("orders", "total")}), 2) AS avg_order
FROM ${t.table("orders")}
GROUP BY 1, 2
ORDER BY month, revenue DESC`,
  chart: { type: "line", x: "month", y: "revenue", aggregate: "sum" },
};
