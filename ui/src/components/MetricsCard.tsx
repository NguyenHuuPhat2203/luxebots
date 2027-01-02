import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { MetricRow, MetricsBody } from "../../../src/core/wire.ts";
import { Latest, request } from "../api.ts";
import type { Feed } from "../useFeed.ts";
import Icon from "./Icon.tsx";

type MetricsCardProps = {
  subscribe: Feed["subscribe"];
  onRefused: (reason: string) => void;
};

type MetricLineProps = { metric: MetricRow; onDrop: (metric: MetricRow) => void };

function MetricLine({ metric, onDrop }: MetricLineProps): ReactNode {
  return (
    <tr>
      <th scope="row">
        {metric.name}
        {metric.changed && (
          <small title="Its script changed since you endorsed it">
            <Icon name="triangle-alert" /> changed
          </small>
        )}
      </th>
      <td>{metric.means}</td>
      <td>{metric.value}</td>
      <td>
        <button
          type="button"
          className="icon-button"
          aria-label={`Drop ${metric.name}`}
          title={`Drop ${metric.name}`}
          onClick={(): void => onDrop(metric)}
        >
          <Icon name="trash-2" />
        </button>
      </td>
    </tr>
  );
}

export default function MetricsCard({ subscribe, onRefused }: MetricsCardProps): ReactNode {
  const [metrics, setMetrics] = useState<MetricRow[]>([]);
  const latest = useRef(new Latest());
  const refresh = useCallback(async (): Promise<void> => {
    const isLatest = latest.current.start();
    const reply = await request<MetricsBody>("/api/metrics");
    if (reply.ok && isLatest()) setMetrics(reply.body.metrics);
  }, []);
  useEffect(() => {
    void refresh();
    return subscribe((message) => {
      if (message.type === "turn" || message.type === "decision") void refresh();
    });
  }, [subscribe, refresh]);
  const drop = async ({ slug, name }: MetricRow): Promise<void> => {
    if (!confirm(`Drop "${name}"? The analyst is no longer told to use it.`)) return;
    const reply = await request(`/api/metrics/${slug}`, { method: "DELETE" });
    if (!reply.ok) onRefused(reply.error);
    await refresh();
  };
  return (
    <section className="metrics" aria-labelledby="work-metrics">
      <h2 id="work-metrics">Metrics</h2>
      {metrics.length === 0 ? (
        <p className="work-none">
          A metric appears here once an analyst proposes its definition and you keep it.
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Means</th>
              <th scope="col">Last value</th>
              <th scope="col" aria-label="Drop" />
            </tr>
          </thead>
          <tbody>
            {metrics.map(
              (metric): ReactNode => (
                <MetricLine
                  key={metric.slug}
                  metric={metric}
                  onDrop={(row: MetricRow): void => void drop(row)}
                />
              ),
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}
