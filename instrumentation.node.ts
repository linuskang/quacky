//   ______                                 __
//  /      \                               /  |
// /$$$$$$  | __    __   ______    _______ $$ |   __  __    __
// $$ |  $$ |/  |  /  | /      \  /       |$$ |  /  |/  |  /  |
// $$ |  $$ |$$ |  $$ | $$$$$$  |/$$$$$$$/ $$ |_/$$/ $$ |  $$ |
// $$ |_ $$ |$$ |  $$ | /    $$ |$$ |      $$   $$<  $$ |  $$ |
// $$ / \$$ |$$ \__$$ |/$$$$$$$ |$$ \_____ $$$$$$  \ $$ \__$$ |
// $$ $$ $$< $$    $$/ $$    $$ |$$       |$$ | $$  |$$    $$ |
//  $$$$$$  | $$$$$$/   $$$$$$$/  $$$$$$$/ $$/   $$/  $$$$$$$ |
//      $$$/                                         /  \__$$ |
//                                                   $$    $$/
//                                                    $$$$$$/
//
// Linus Kang, 2026
// Work is licensed under the CC BY-NC 4.0 license.

import type { Context } from "@opentelemetry/api"
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import {
    defaultResource,
    resourceFromAttributes,
} from "@opentelemetry/resources"
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs"
import { NodeSDK } from "@opentelemetry/sdk-node"
import {
    BatchSpanProcessor,
    type ReadableSpan,
    type Span,
    type SpanProcessor,
} from "@opentelemetry/sdk-trace-node"
import {
    ATTR_SERVICE_NAME,
    ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions"

const DEFAULT_SEQ_INGEST_URL = "https://ingest.linus.id.au"
const SERVICE_NAME = "quacky"
const SERVICE_NAMESPACE = "quacky"

// Noisy Next.js internal spans that clutter traces without actionable signal
const IGNORED_NEXT_SPAN_TYPES = new Set([
    "NextNodeServer.getLayoutOrPageModule",
    "NextNodeServer.findPageComponents",
    "NextNodeServer.startResponse",
    "NextNodeServer.loadRouteModule",
    "NextNodeServer.loadComponents",
    "ResolveMetadata.generateMetadata",
])

const IGNORED_SPAN_NAME_PATTERN =
    /^(load route module|resolve segment modules|resolve page components|start response|load components|generateMetadata\b)/i

function shouldDropSpan(span: ReadableSpan): boolean {
    const nextSpanType = span.attributes["next.span_type"]
    if (
        typeof nextSpanType === "string" &&
        IGNORED_NEXT_SPAN_TYPES.has(nextSpanType)
    ) {
        return true
    }

    return IGNORED_SPAN_NAME_PATTERN.test(span.name)
}

class FilteringSpanProcessor implements SpanProcessor {
    constructor(private readonly delegate: SpanProcessor) {}

    onStart(span: Span, parentContext: Context): void {
        this.delegate.onStart(span, parentContext)
    }

    onEnd(span: ReadableSpan): void {
        if (shouldDropSpan(span)) return
        this.delegate.onEnd(span)
    }

    forceFlush(): Promise<void> {
        return this.delegate.forceFlush()
    }

    shutdown(): Promise<void> {
        return this.delegate.shutdown()
    }
}

export interface TelemetryRuntime {
    sdk: NodeSDK
    flush: () => Promise<void>
}

const globalForTelemetry = globalThis as unknown as {
    quackyTelemetry?: TelemetryRuntime
}

function normalizeSeqBaseUrl(rawUrl?: string): string {
    const trimmed = rawUrl?.trim() || DEFAULT_SEQ_INGEST_URL
    const withProtocol = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://${trimmed}`

    return withProtocol
        .replace(/\/+$/, "")
        .replace(/\/api\/events\/raw$/i, "")
        .replace(/\/ingest\/otlp(?:\/v1\/(?:logs|traces))?$/i, "")
}

function startTelemetry(): TelemetryRuntime | undefined {
    // Skip starting exporters during static build phase
    if (process.env.NEXT_PHASE === "phase-production-build") {
        return undefined
    }

    if (globalForTelemetry.quackyTelemetry) {
        return globalForTelemetry.quackyTelemetry
    }

    const apiKey = process.env.SEQ_API_KEY?.trim()
    if (!apiKey) {
        if (!process.env.CI) {
            console.warn(
                "[otel] SEQ_API_KEY is not set; OpenTelemetry export to Seq is disabled."
            )
        }
        return undefined
    }

    const baseUrl = normalizeSeqBaseUrl(process.env.SEQ_INGEST_URL)
    const headers: Record<string, string> = {
        "X-Seq-ApiKey": apiKey,
    }

    const resource = defaultResource().merge(
        resourceFromAttributes({
            [ATTR_SERVICE_NAME]: SERVICE_NAME,
            [ATTR_SERVICE_VERSION]: process.env.VERSION || "0.0.3",
            "service.namespace": SERVICE_NAMESPACE,
            "deployment.environment.name":
                process.env.NODE_ENV ?? "development",
            app: SERVICE_NAME,
            category: SERVICE_NAME,
        })
    )

    const traceProcessor = new FilteringSpanProcessor(
        new BatchSpanProcessor(
            new OTLPTraceExporter({
                url: `${baseUrl}/ingest/otlp/v1/traces`,
                headers,
            })
        )
    )

    const logProcessor = new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
            url: `${baseUrl}/ingest/otlp/v1/logs`,
            headers,
        }),
    })

    const sdk = new NodeSDK({
        resource,
        spanProcessors: [traceProcessor],
        logRecordProcessors: [logProcessor],
        // Seq ingests OTLP traces and logs, not metrics.
        metricReaders: [],
    })

    sdk.start()

    const runtime: TelemetryRuntime = {
        sdk,
        flush: async () => {
            await Promise.allSettled([
                logProcessor.forceFlush(),
                traceProcessor.forceFlush(),
            ])
        },
    }

    globalForTelemetry.quackyTelemetry = runtime

    const shutdown = () => {
        void sdk.shutdown().catch((error: unknown) => {
            console.error("[otel] error shutting down OpenTelemetry SDK:", error)
        })
    }

    process.once("SIGTERM", shutdown)
    process.once("SIGINT", shutdown)

    return runtime
}

startTelemetry()
