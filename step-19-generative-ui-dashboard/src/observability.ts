// Custom spans and trace-aware helpers. The Workers runtime provides tracing through
// `cloudflare:workers`; the Node scripts that share these modules (migrations, seeds,
// integration tests) cannot import that module, so the import is lazy and falls back to
// running the callback without a span.
type Tracer = typeof import("cloudflare:workers").tracing;

let tracer: Promise<Tracer | null> | undefined;

function getTracer(): Promise<Tracer | null> {
  tracer ??= import("cloudflare:workers").then((module) => module.tracing).catch(() => null);
  return tracer;
}

export type SpanAttributes = Record<string, string | number | boolean | undefined>;

export async function runSpan<T>(name: string, attributes: SpanAttributes, operation: () => T | Promise<T>): Promise<T> {
  const tracing = await getTracer();
  if (!tracing) return operation();
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await operation();
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({ code: "error", message: error instanceof Error ? error.name : "error" });
      throw error;
    }
  });
}

export async function traceId(): Promise<string | undefined> {
  const tracing = await getTracer();
  return tracing?.getActiveSpan()?.spanContext().traceId;
}
