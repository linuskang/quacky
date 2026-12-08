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

import { context } from "@opentelemetry/api"
import { logs, SeverityNumber } from "@opentelemetry/api-logs"
import { PrismaPg } from "@prisma/adapter-pg"

import { env } from "@/env"
import { PrismaClient } from "../generated/prisma/client"

const SERVICE_NAME = "quacky"
const SLOW_QUERY_THRESHOLD_MS = 500
const MAX_SQL_LENGTH = 2_000
const MAX_PARAMS_LENGTH = 500
const SENSITIVE_SQL_PATTERN =
    /\b("?(?:account|session|verification|apikey)"?|password|token|secret)\b/i

function truncate(value: string, maxLength: number): string {
    return value.length > maxLength
        ? `${value.slice(0, maxLength)}… (${value.length} chars)`
        : value
}

function createPrismaClient() {
    const adapter = new PrismaPg({
        connectionString: env.DATABASE_URL,
    })

    const client = new PrismaClient({
        adapter,
        log: [
            { emit: "event", level: "query" },
            { emit: "event", level: "warn" },
            { emit: "event", level: "error" },
        ],
    })

    client.$on("query", (event) => {
        const otelLogger = logs.getLogger(`${SERVICE_NAME}.prisma`)
        const isSlow = event.duration >= SLOW_QUERY_THRESHOLD_MS
        const isSensitive = SENSITIVE_SQL_PATTERN.test(event.query)
        const statement = truncate(event.query, MAX_SQL_LENGTH)

        otelLogger.emit({
            timestamp: event.timestamp.getTime(),
            severityNumber: isSlow ? SeverityNumber.WARN : SeverityNumber.INFO,
            severityText: isSlow ? "WARN" : "INFO",
            body: isSlow
                ? `Slow Prisma query (${event.duration}ms): ${statement}`
                : `Prisma query (${event.duration}ms): ${statement}`,
            attributes: {
                service: SERVICE_NAME,
                app: SERVICE_NAME,
                category: SERVICE_NAME,
                eventType: "prisma_query",
                "db.system": "postgresql",
                "db.statement": statement,
                "db.params": isSensitive
                    ? "[REDACTED]"
                    : truncate(event.params, MAX_PARAMS_LENGTH),
                "db.duration_ms": event.duration,
                "db.target": event.target,
                ...(isSlow ? { "db.slow_query": true } : {}),
            },
            context: context.active(),
        })
    })

    client.$on("warn", (event) => {
        logs.getLogger(`${SERVICE_NAME}.prisma`).emit({
            timestamp: event.timestamp.getTime(),
            severityNumber: SeverityNumber.WARN,
            severityText: "WARN",
            body: `Prisma warning: ${event.message}`,
            attributes: {
                service: SERVICE_NAME,
                app: SERVICE_NAME,
                category: SERVICE_NAME,
                eventType: "prisma_warn",
                "db.system": "postgresql",
                "db.target": event.target,
            },
            context: context.active(),
        })
    })

    client.$on("error", (event) => {
        logs.getLogger(`${SERVICE_NAME}.prisma`).emit({
            timestamp: event.timestamp.getTime(),
            severityNumber: SeverityNumber.ERROR,
            severityText: "ERROR",
            body: `Prisma error: ${event.message}`,
            attributes: {
                service: SERVICE_NAME,
                app: SERVICE_NAME,
                category: SERVICE_NAME,
                eventType: "prisma_error",
                "db.system": "postgresql",
                "db.target": event.target,
            },
            context: context.active(),
        })
    })

    return client
}

const globalForPrisma = globalThis as unknown as {
    quackyPrisma?: ReturnType<typeof createPrismaClient>
}

const prisma = globalForPrisma.quackyPrisma ?? createPrismaClient()
if (process.env.NODE_ENV !== "production") {
    globalForPrisma.quackyPrisma = prisma
}

export { prisma }
