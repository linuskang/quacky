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

import "server-only"

import { context } from "@opentelemetry/api"
import {
    logs,
    SeverityNumber,
    type AnyValue,
    type LogAttributes,
} from "@opentelemetry/api-logs"
import { pino, type Logger } from "pino"

const SERVICE_NAME = "quacky"

const OTEL_SEVERITY: Record<
    number,
    { severityNumber: SeverityNumber; severityText: string }
> = {
    10: { severityNumber: SeverityNumber.TRACE, severityText: "TRACE" },
    20: { severityNumber: SeverityNumber.DEBUG, severityText: "DEBUG" },
    30: { severityNumber: SeverityNumber.INFO, severityText: "INFO" },
    40: { severityNumber: SeverityNumber.WARN, severityText: "WARN" },
    50: { severityNumber: SeverityNumber.ERROR, severityText: "ERROR" },
    60: { severityNumber: SeverityNumber.FATAL, severityText: "FATAL" },
}

interface PinoLine {
    level?: number
    time?: number
    msg?: string
    err?: {
        type?: string
        message?: string
        stack?: string
    }
    [key: string]: unknown
}

interface TelemetryRuntime {
    flush: () => Promise<void>
}

function toAnyValue(value: unknown): AnyValue | undefined {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
    ) {
        return value
    }

    if (Array.isArray(value)) {
        return value.map((item) => toAnyValue(item) ?? null)
    }

    if (typeof value === "object") {
        const record: Record<string, AnyValue> = {}
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            const converted = toAnyValue(v)
            if (converted !== undefined) {
                record[k] = converted
            }
        }
        return record
    }

    return String(value)
}

function emitOtelLog(line: string): void {
    const otelLogger = logs.getLogger(SERVICE_NAME)

    try {
        const { level, time, msg, err, ...props } = JSON.parse(line) as PinoLine
        const severity = OTEL_SEVERITY[level ?? 30] ?? {
            severityNumber: SeverityNumber.INFO,
            severityText: "INFO",
        }

        const attributes: LogAttributes = {
            service: SERVICE_NAME,
            app: SERVICE_NAME,
            category: SERVICE_NAME,
        }

        for (const [key, value] of Object.entries(props)) {
            const converted = toAnyValue(value)
            if (converted !== undefined) {
                attributes[key] = converted
            }
        }

        if (err) {
            if (err.type) attributes["exception.type"] = err.type
            if (err.message) attributes["exception.message"] = err.message
            if (err.stack) attributes["exception.stacktrace"] = err.stack
        }

        otelLogger.emit({
            timestamp: time ?? Date.now(),
            severityNumber: severity.severityNumber,
            severityText: severity.severityText,
            body: msg ?? "log entry",
            attributes,
            context: context.active(),
        })
    } catch {
        otelLogger.emit({
            timestamp: Date.now(),
            severityNumber: SeverityNumber.INFO,
            severityText: "INFO",
            body: line,
            attributes: {
                service: SERVICE_NAME,
                app: SERVICE_NAME,
                category: SERVICE_NAME,
            },
            context: context.active(),
        })
    }
}

interface LoggerInstance {
    logger: Logger
    flush: () => Promise<void>
}

function createLogger(): LoggerInstance {
    const echoToStdout = process.env.NODE_ENV !== "production"

    const logger = pino(
        {
            base: {
                service: SERVICE_NAME,
                app: SERVICE_NAME,
                category: SERVICE_NAME,
            },
        },
        {
            write(line: string) {
                emitOtelLog(line)
                if (echoToStdout) {
                    process.stdout.write(line)
                }
            },
        }
    )

    const flush = async (): Promise<void> => {
        const runtime = (
            globalThis as unknown as { quackyTelemetry?: TelemetryRuntime }
        ).quackyTelemetry
        if (runtime) {
            await runtime.flush()
        }
    }

    return { logger, flush }
}

// Guard against duplicate instances during dev HMR
const globalForLogger = globalThis as unknown as {
    quackyLogger?: LoggerInstance
}

const instance = globalForLogger.quackyLogger ?? createLogger()
globalForLogger.quackyLogger = instance

export const logger = instance.logger
export const flushLogs = instance.flush
